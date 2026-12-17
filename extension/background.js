// Browser Utils – Service Worker
//  * Video Downloader: spricht per Native Messaging mit dem lokalen Hilfsprogramm (yt-dlp)
//  * Volume Booster: Verstärkung pro Tab (Seitenmodus oder Tab-Capture über Offscreen-Dokument)

/* =====================================================================
 * Video Downloader
 * ===================================================================== */

const HOST_NAME = 'com.videodl.host';
const MISSING_HOST_MSG =
  'Hilfsprogramm nicht erreichbar. install.bat ausführen und den Browser neu starten.';

let port = null;
const jobs = new Map();      // jobId -> job
const pending = new Map();   // reqId -> {resolve, timer}
let reqCounter = 0;

const restored = chrome.storage.session.get('jobs').then(({ jobs: saved }) => {
  for (const j of saved || []) {
    if (j.state === 'running' || j.state === 'starting') {
      j.state = 'error';
      j.message = 'Abgebrochen (Erweiterung wurde neu gestartet).';
    }
    jobs.set(j.id, j);
  }
}).catch(() => {});

function persistJobs() {
  const list = [...jobs.values()].sort((a, b) => b.created - a.created).slice(0, 30);
  chrome.storage.session.set({ jobs: list }).catch(() => {});
}

function getPort() {
  if (port) return port;
  port = chrome.runtime.connectNative(HOST_NAME);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError ? chrome.runtime.lastError.message : '';
    port = null;
    const msg = /not found|nicht gefunden|forbidden|Specified native messaging host/i.test(err)
      ? MISSING_HOST_MSG
      : 'Verbindung zum Hilfsprogramm getrennt. ' + (err || '');
    for (const j of jobs.values()) {
      if (j.state === 'running' || j.state === 'starting') updateJob(j.id, { state: 'error', message: msg });
    }
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: msg });
      pending.delete(id);
    }
  });
  return port;
}

function hostRequest(msg, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const reqId = 'r' + (++reqCounter);
    const timer = setTimeout(() => {
      pending.delete(reqId);
      resolve({ ok: false, error: 'Zeitüberschreitung beim Hilfsprogramm.' });
    }, timeoutMs);
    pending.set(reqId, { resolve, timer });
    try {
      getPort().postMessage(Object.assign({ reqId }, msg));
    } catch (e) {
      clearTimeout(timer);
      pending.delete(reqId);
      resolve({ ok: false, error: MISSING_HOST_MSG });
    }
  });
}

function onHostMessage(msg) {
  if (msg.reqId && pending.has(msg.reqId)) {
    const p = pending.get(msg.reqId);
    clearTimeout(p.timer);
    pending.delete(msg.reqId);
    p.resolve(msg);
    return;
  }
  if (!msg.jobId || !jobs.has(msg.jobId)) return;
  switch (msg.type) {
    case 'progress':
      updateJob(msg.jobId, {
        state: 'running', percent: msg.percent, speed: msg.speed || '', eta: msg.eta || '',
        phase: msg.phase || '', title: msg.title || jobs.get(msg.jobId).title,
        recTime: msg.recTime, size: msg.size
      });
      break;
    case 'done':
      updateJob(msg.jobId, { state: 'done', percent: 100, file: msg.file, phase: '' });
      break;
    case 'error':
      onJobError(msg);
      break;
    case 'cancelled':
      updateJob(msg.jobId, { state: 'cancelled' });
      break;
  }
}

function updateJob(id, patch) {
  const job = jobs.get(id);
  if (!job) return;
  Object.assign(job, patch);
  broadcastJob(job);
}

let persistTimer = null;
function broadcastJob(job) {
  if (job.tabId != null) chrome.tabs.sendMessage(job.tabId, { evt: 'job', job }).catch(() => {});
  chrome.runtime.sendMessage({ evt: 'job', job }).catch(() => {});
  if (job.state !== 'running') persistJobs();
  else if (!persistTimer) persistTimer = setTimeout(() => { persistTimer = null; persistJobs(); }, 2000);
}

/* ---------- YouTube-Anmeldung für Bot-Check / Altersgrenze ----------
 * Nur wenn YouTube "Sign in to confirm …" meldet: Cookies von youtube.com
 * (Netscape-Format) einmalig an das lokale Hilfsprogramm geben und neu starten.
 * Die Cookies verlassen den Rechner nicht, werden nicht gespeichert und nicht
 * protokolliert. Dafür muss der Nutzer die optionale Berechtigung erteilen. */
const YT_LOGIN_PERMS = { permissions: ['cookies'], origins: ['https://*.youtube.com/*'] };
const isYouTube = (url) => { try { return /(^|\.)(youtube\.com|youtu\.be)$/i.test(new URL(url).hostname); } catch (e) { return false; } };

async function hasYtLogin() {
  try { return await chrome.permissions.contains(YT_LOGIN_PERMS); } catch (e) { return false; }
}

async function youtubeCookies() {
  if (!chrome.cookies || !(await hasYtLogin())) return null;
  const list = await chrome.cookies.getAll({ domain: 'youtube.com' }).catch(() => []);
  if (!list.length) return null;
  const clean = (v) => String(v).replace(/[\t\r\n]/g, '');
  const lines = list.map(c => [
    c.hostOnly ? c.domain : (c.domain.startsWith('.') ? c.domain : '.' + c.domain),
    c.hostOnly ? 'FALSE' : 'TRUE',
    clean(c.path || '/'),
    c.secure ? 'TRUE' : 'FALSE',
    c.session || !c.expirationDate ? '0' : String(Math.floor(c.expirationDate)),
    clean(c.name),
    clean(c.value)
  ].join('\t'));
  return '# Netscape HTTP Cookie File\n' + lines.join('\n') + '\n';
}

function postJob(job, cookies) {
  getPort().postMessage(job.live
    ? { type: 'record', jobId: job.id, url: job.url, format: job.format, quality: job.quality, cookies: cookies || undefined }
    : { type: 'download', jobId: job.id, url: job.url, format: job.format, quality: job.quality, section: job.section || null, cookies: cookies || undefined });
}

// Neuer Versuch mit Anmeldung (automatisch oder per Knopf im Popup)
async function retryWithLogin(id) {
  const job = jobs.get(id);
  if (!job) return { ok: false, error: 'Download nicht gefunden.' };
  if (job.state === 'starting' || job.state === 'running') return { ok: true };
  const cookies = await youtubeCookies();
  if (!cookies) {
    updateJob(id, { state: 'error', needsLogin: true, message: 'Keine YouTube-Anmeldung gefunden – bitte in diesem Browser bei YouTube anmelden.' });
    return { ok: false };
  }
  job.loginTried = true;
  updateJob(id, { state: 'starting', needsLogin: false, message: '', percent: 0, phase: 'Neuer Versuch mit YouTube-Anmeldung…' });
  try { postJob(job, cookies); } catch (e) { updateJob(id, { state: 'error', message: MISSING_HOST_MSG }); }
  return { ok: true };
}

// Erlaubnis gerade erteilt (Popup kann dabei zugehen) -> wartende Downloads neu starten
chrome.permissions.onAdded.addListener(async () => {
  if (!(await hasYtLogin())) return;
  for (const j of jobs.values()) if (j.needsLogin && j.state === 'error') retryWithLogin(j.id);
});

async function onJobError(msg) {
  const job = jobs.get(msg.jobId);
  const message = msg.message || 'Unbekannter Fehler';
  if (job) job.state = 'error'; // Lauf ist beendet, auch wenn gleich neu gestartet wird
  if (msg.login && job && isYouTube(job.url) && !job.loginTried) {
    if (await hasYtLogin()) {
      const r = await retryWithLogin(job.id);
      if (r.ok) return;
    }
    return updateJob(msg.jobId, {
      state: 'error', needsLogin: true,
      message: message + ' Mit deiner YouTube-Anmeldung aus diesem Browser klappt es meist (im Popup erlauben).'
    });
  }
  updateJob(msg.jobId, { state: 'error', needsLogin: false, message });
}

async function startDownload({ url, title, format, quality, live, section }, tabId) {
  await restored;
  const id = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  if (live && format === 'webm') format = 'mp4'; // Livestreams kommen als H.264 -> MP4
  const job = {
    id, url, title: title || url, format, quality, tabId, live: !!live, section: section || null,
    state: 'starting', percent: 0, phase: live ? 'Verbinde…' : 'Starte…', created: Date.now()
  };
  jobs.set(id, job);
  broadcastJob(job);
  try {
    postJob(job);
  } catch (e) {
    updateJob(id, { state: 'error', message: MISSING_HOST_MSG });
  }
  return job;
}

/* =====================================================================
 * Volume Booster
 * ===================================================================== */

const volReports = new Map(); // reqId -> [reports]
let volCounter = 0;

async function getVolState() {
  const { vol } = await chrome.storage.session.get('vol');
  return vol || {};
}
async function saveVolState(tabId, entry) {
  const vol = await getVolState();
  if (entry) vol[tabId] = entry; else delete vol[tabId];
  await chrome.storage.session.set({ vol });
}

function setBadge(tabId, gain) {
  const text = Math.abs(gain - 1) < 0.001 ? '' : String(Math.round(gain * 100));
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: gain > 1 ? '#5b5bd6' : '#6b7280' }).catch(() => {});
  chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' })?.catch?.(() => {});
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Tab-Ton für den Volume Booster verstärken'
  });
}

function offscreen(msg) {
  return chrome.runtime.sendMessage(Object.assign({ target: 'offscreen' }, msg)).catch(e => ({ ok: false, error: String(e) }));
}

async function startCapture(tabId, gain) {
  await ensureOffscreen();
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const r = await offscreen({ cmd: 'start', tabId, streamId, gain });
  if (!r || !r.ok) throw new Error((r && r.error) || 'Tab-Ton konnte nicht abgegriffen werden.');
}

async function stopCapture(tabId) {
  const r = await offscreen({ cmd: 'stop', tabId });
  if (r && r.ok && r.remaining === 0) chrome.offscreen.closeDocument().catch(() => {});
}

// Seitenmodus in allen Frames anwenden und Rückmeldungen einsammeln
async function applyInPage(tabId, gain) {
  const reqId = 'v' + (++volCounter);
  volReports.set(reqId, []);
  await chrome.tabs.sendMessage(tabId, { cmd: 'vol:apply', gain, reqId }).catch(() => {});
  await new Promise(r => setTimeout(r, 500));
  const reports = volReports.get(reqId) || [];
  volReports.delete(reqId);
  return reports.reduce((a, r) => ({
    hooked: a.hooked + (r.hooked || 0),
    blocked: a.blocked + (r.blocked || 0),
    media: a.media + (r.media || 0),
    frames: a.frames + 1
  }), { hooked: 0, blocked: 0, media: 0, frames: 0 });
}

async function setVolume(tabId, gain) {
  gain = Math.max(0, Math.min(10, gain));
  const vol = await getVolState();
  const st = vol[tabId] || { gain: 1, mode: 'page' };

  if (st.mode === 'capture') {
    const r = await offscreen({ cmd: 'gain', tabId, gain });
    if (!r || !r.ok) {
      try { await startCapture(tabId, gain); } catch (e) {
        await saveVolState(tabId, { gain, mode: 'page' });
        return { ok: false, error: e.message, gain, mode: 'page' };
      }
    }
    await saveVolState(tabId, { gain, mode: 'capture' });
    setBadge(tabId, gain);
    return { ok: true, gain, mode: 'capture' };
  }

  // Schon erfolgreich im Seitenmodus? Dann nur weitergeben, ohne auf Rückmeldungen zu warten (flüssiger Regler).
  if (st.hooked > 0 && gain !== 1) {
    applyInPage(tabId, gain);
    await saveVolState(tabId, { gain, mode: 'page', hooked: st.hooked });
    setBadge(tabId, gain);
    return { ok: true, gain, mode: 'page', hooked: st.hooked };
  }

  const agg = await applyInPage(tabId, gain);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const needCapture = gain !== 1 && agg.hooked === 0 && (agg.blocked > 0 || (tab && tab.audible));
  if (needCapture) {
    try {
      await startCapture(tabId, gain);
      await applyInPage(tabId, 1); // doppelte Verstärkung vermeiden
      await saveVolState(tabId, { gain, mode: 'capture' });
      setBadge(tabId, gain);
      return { ok: true, gain, mode: 'capture' };
    } catch (e) {
      await saveVolState(tabId, { gain, mode: 'page' });
      setBadge(tabId, gain);
      return { ok: false, gain, mode: 'page', error: 'Verstärken auf dieser Seite nicht möglich: ' + e.message };
    }
  }
  await saveVolState(tabId, Math.abs(gain - 1) < 0.001 ? null : { gain, mode: 'page', hooked: agg.hooked });
  setBadge(tabId, gain);
  return { ok: true, gain, mode: 'page', hooked: agg.hooked, media: agg.media };
}

async function resetVolume(tabId) {
  const vol = await getVolState();
  if (vol[tabId] && vol[tabId].mode === 'capture') await stopCapture(tabId);
  await applyInPage(tabId, 1);
  await saveVolState(tabId, null);
  setBadge(tabId, 1);
  return { ok: true, gain: 1, mode: 'page' };
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const vol = await getVolState();
  if (!vol[tabId]) return;
  if (vol[tabId].mode === 'capture') await stopCapture(tabId);
  await saveVolState(tabId, null);
});

/* =====================================================================
 * Geschwindigkeit (pro Tab)
 * ===================================================================== */

async function getMap(key) { return (await chrome.storage.session.get(key))[key] || {}; }
async function setMapEntry(key, id, val) {
  const m = await getMap(key);
  if (val == null) delete m[id]; else m[id] = val;
  await chrome.storage.session.set({ [key]: m });
}

async function setSpeed(tabId, rate, fromPage) {
  rate = Math.round(Math.max(0.25, Math.min(4, rate)) * 100) / 100;
  await setMapEntry('speed', tabId, rate === 1 ? null : rate);
  chrome.tabs.sendMessage(tabId, { cmd: 'speed:apply', rate, toast: !fromPage }).catch(() => {});
  return { ok: true, rate };
}

/* =====================================================================
 * Andere Tabs stummschalten
 * ===================================================================== */

async function muteOthers(tabId) {
  const tabs = await chrome.tabs.query({});
  const muted = [];
  for (const t of tabs) {
    if (t.id === tabId || (t.mutedInfo && t.mutedInfo.muted)) continue;
    await chrome.tabs.update(t.id, { muted: true }).catch(() => {});
    muted.push(t.id);
  }
  const prev = (await chrome.storage.session.get('mutedByUs')).mutedByUs || [];
  await chrome.storage.session.set({ mutedByUs: [...new Set([...prev, ...muted])] });
  return muteStatus(tabId);
}

async function unmuteOthers(tabId) {
  const list = (await chrome.storage.session.get('mutedByUs')).mutedByUs || [];
  for (const id of list) await chrome.tabs.update(id, { muted: false }).catch(() => {});
  await chrome.storage.session.set({ mutedByUs: [] });
  return muteStatus(tabId);
}

async function muteStatus(tabId) {
  const tabs = await chrome.tabs.query({});
  const list = (await chrome.storage.session.get('mutedByUs')).mutedByUs || [];
  const alive = list.filter(id => tabs.some(t => t.id === id && t.mutedInfo && t.mutedInfo.muted));
  return {
    ok: true,
    mutedByUs: alive.length,
    audibleOthers: tabs.filter(t => t.id !== tabId && t.audible && !(t.mutedInfo && t.mutedInfo.muted)).length,
    otherTabs: tabs.length - 1
  };
}

/* =====================================================================
 * Text aus Bild (Screenshot zuschneiden -> Windows-OCR im Hilfsprogramm)
 * ===================================================================== */

async function ocrCapture(tab, rect, dpr) {
  let dataUrl;
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  } catch (e) {
    return { ok: false, error: 'Screenshot nicht erlaubt. Bitte das Browser-Utils-Menü auf dieser Seite öffnen und erneut starten.' };
  }
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const sx = Math.max(0, Math.round(rect.x * dpr)), sy = Math.max(0, Math.round(rect.y * dpr));
  const sw = Math.min(bmp.width - sx, Math.round(rect.w * dpr)), sh = Math.min(bmp.height - sy, Math.round(rect.h * dpr));
  if (sw < 4 || sh < 4) return { ok: false, error: 'Bereich zu klein.' };
  // Kleine Ausschnitte vergrößern – das verbessert die Erkennung deutlich
  const scale = Math.min(3, Math.max(1, 900 / Math.max(sw, sh)));
  const canvas = new OffscreenCanvas(Math.round(sw * scale), Math.round(sh * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return hostRequest({ type: 'ocr', image: btoa(bin) }, 60000);
}

/* ---------------- Standbilder ---------------- */

const shotName = n => 'Browser Utils/Standbilder/' + String(n || 'Standbild.png').replace(/[\\/:*?"<>|]+/g, ' ').trim();

async function saveShot(dataUrl, name) {
  if (!/^data:image\/(png|jpeg);base64,/.test(dataUrl || '')) return { ok: false, error: 'Ungültiges Bild' };
  try {
    const id = await chrome.downloads.download({ url: dataUrl, filename: shotName(name), conflictAction: 'uniquify', saveAs: false });
    return { ok: true, id };
  } catch (e) { return { ok: false, error: e.message || String(e) }; }
}

async function visibleShot(tab, rect, dpr, name) {
  let dataUrl;
  try { dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }); }
  catch (e) { return { ok: false, error: 'Nicht erlaubt – bitte über das Browser-Utils-Menü auslösen.' }; }
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const sx = Math.max(0, Math.round(rect.x * dpr)), sy = Math.max(0, Math.round(rect.y * dpr));
  const sw = Math.min(bmp.width - sx, Math.round(rect.w * dpr)), sh = Math.min(bmp.height - sy, Math.round(rect.h * dpr));
  if (sw < 4 || sh < 4) return { ok: false, error: 'Video ist nicht sichtbar' };
  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return saveShot('data:image/png;base64,' + btoa(bin), name);
}

/* ---------------- YouTube: Sponsoren & Dislikes (öffentliche Community-Datenbanken) ---------------- */

const ytCache = new Map();
async function cached(key, ttl, fn) {
  const c = ytCache.get(key);
  if (c && Date.now() - c.t < ttl) return c.v;
  const v = await fn();
  ytCache.set(key, { t: Date.now(), v });
  if (ytCache.size > 300) ytCache.delete(ytCache.keys().next().value);
  return v;
}

async function sponsorSegments(videoId) {
  if (!/^[\w-]{11}$/.test(videoId || '')) return { ok: false };
  return cached('sb:' + videoId, 30 * 60000, async () => {
    // Datenschutz: nur die ersten 4 Zeichen des SHA-256-Hashes der Video-ID werden gesendet
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(videoId)))].map(b => b.toString(16).padStart(2, '0')).join('');
    const cats = encodeURIComponent(JSON.stringify(['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic']));
    const r = await fetch(`https://sponsor.ajay.app/api/skipSegments/${hash.slice(0, 4)}?categories=${cats}`).catch(() => null);
    if (!r || r.status === 404) return { ok: true, segments: [] };
    if (!r.ok) return { ok: false };
    const list = await r.json();
    const hit = list.find(x => x.videoID === videoId);
    const segments = hit ? hit.segments.filter(x => x.actionType === 'skip' || !x.actionType).map(x => ({ start: x.segment[0], end: x.segment[1], cat: x.category, uuid: x.UUID })) : [];
    return { ok: true, segments };
  });
}

async function dislikes(videoId) {
  if (!/^[\w-]{11}$/.test(videoId || '')) return { ok: false };
  return cached('rd:' + videoId, 10 * 60000, async () => {
    const r = await fetch('https://returnyoutubedislikeapi.com/votes?videoId=' + videoId).catch(() => null);
    if (!r || !r.ok) return { ok: false };
    const j = await r.json();
    return { ok: true, likes: j.likes, dislikes: j.dislikes, rating: j.rating };
  });
}

async function addStat(key, n) {
  const d = await chrome.storage.local.get({ stats: {} });
  d.stats[key] = (d.stats[key] || 0) + (n || 1);
  await chrome.storage.local.set({ stats: d.stats });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await setMapEntry('speed', tabId, null);
});

/* =====================================================================
 * Werbeblocker: Sperrliste (rules/ads.json) + Ausnahmen
 *  - dauerhaft: storage.local adAllow = ['seite.de', …] -> dynamische Regeln
 *  - einmal:    nur in diesem Tab, bis er geschlossen wird -> Sitzungsregel mit tabIds
 * ===================================================================== */

const DNR = chrome.declarativeNetRequest;
const AD_ALLOW_BASE = 1000; // IDs der dynamischen Erlauben-Regeln

function siteOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, '').toLowerCase() : null;
  } catch (e) { return null; }
}
const coversSite = (d, site) => site === d || site.endsWith('.' + d);

async function adEnabled() {
  const s = await chrome.storage.sync.get({ adblock: true }).catch(() => ({ adblock: true }));
  return s.adblock !== false;
}
async function adAllowList() { return (await chrome.storage.local.get({ adAllow: [] })).adAllow; }
async function adTabs() { return (await chrome.storage.session.get({ adTabs: {} })).adTabs; }

async function syncAdRuleset() {
  const on = await adEnabled();
  const ids = ['ads', 'easylist', 'easyprivacy'];
  await DNR.updateEnabledRulesets(on ? { enableRulesetIds: ids } : { disableRulesetIds: ids }).catch(() => {});
}

const allowRule = (id, site, tabId) => ({
  id, priority: 100, action: { type: 'allowAllRequests' },
  condition: Object.assign({ requestDomains: [site], resourceTypes: ['main_frame', 'sub_frame'] }, tabId != null ? { tabIds: [tabId] } : {})
});

async function setAdAllowList(list) {
  list = [...new Set(list)].sort();
  await chrome.storage.local.set({ adAllow: list });
  const old = (await DNR.getDynamicRules()).filter(r => r.id >= AD_ALLOW_BASE).map(r => r.id);
  await DNR.updateDynamicRules({ removeRuleIds: old, addRules: list.map((d, i) => allowRule(AD_ALLOW_BASE + i, d)) });
  return list;
}

async function setAdTab(tabId, site) {
  const t = await adTabs();
  if (site) t[tabId] = site; else delete t[tabId];
  await chrome.storage.session.set({ adTabs: t });
  await DNR.updateSessionRules({ removeRuleIds: [tabId + 1], addRules: site ? [allowRule(tabId + 1, site, tabId)] : [] }).catch(() => {});
}

// Ist Werbung auf dieser Seite in diesem Tab erlaubt? 'always' | 'tab' | null
async function adAllowed(site, tabId) {
  if (!site) return null;
  if ((await adAllowList()).some(d => coversSite(d, site))) return 'always';
  const t = (await adTabs())[tabId];
  return t && coversSite(t, site) ? 'tab' : null;
}

// Element-Verstecken aus EasyList (rules/cosmetic.json): allgemeine + seitenbezogene Selektoren
let cosmeticData = null, genericCss = null;
async function cosmeticDb() {
  if (!cosmeticData) {
    cosmeticData = await (await fetch(chrome.runtime.getURL('rules/cosmetic.json'))).json();
    for (const k of ['generichide', 'elemhide']) cosmeticData[k] = new Set(cosmeticData[k]);
  }
  return cosmeticData;
}
// a.b.example.de -> a.b.example.de, b.example.de, example.de, … + Platzhalter wie example.*
function hostKeys(host) {
  const parts = host.split('.'), keys = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const s = parts.slice(i);
    keys.push(s.join('.'));
    for (let k = 1; k <= 2 && s.length - k >= 1; k++) keys.push(s.slice(0, s.length - k).join('.') + '.*');
  }
  return keys;
}
const ruleOf = sel => sel + '{display:none!important}';
async function cosmeticCss(host, withGeneric) {
  const db = await cosmeticDb();
  if (!host) return '';
  const keys = hostKeys(host);
  if (keys.some(k => db.elemhide.has(k))) return '';
  const unhide = new Set(keys.flatMap(k => db.unhide[k] || []));
  const own = keys.flatMap(k => db.hide[k] || []).filter(x => !unhide.has(x));
  let css = own.map(ruleOf).join('\n');
  if (withGeneric && !keys.some(k => db.generichide.has(k))) {
    if (!unhide.size) css += '\n' + (genericCss = genericCss || db.generic.map(ruleOf).join('\n'));
    else css += '\n' + db.generic.filter(x => !unhide.has(x)).map(ruleOf).join('\n');
  }
  return css;
}

async function adState(tab) {
  const site = siteOf(tab && tab.url);
  const st = { enabled: await adEnabled(), site, allowed: await adAllowed(site, tab && tab.id), list: await adAllowList(), blocked: null };
  try {
    const m = await DNR.getMatchedRules({ tabId: tab.id });
    st.blocked = m.rulesMatchedInfo.filter(r => r.rule.rulesetId !== '_dynamic' && r.rule.rulesetId !== '_session').length;
  } catch (e) { /* nur mit Zugriff auf den aktiven Tab */ }
  return st;
}

chrome.storage.onChanged.addListener((c, area) => { if (area === 'sync' && c.adblock) syncAdRuleset(); });
chrome.runtime.onInstalled.addListener(syncAdRuleset);
chrome.runtime.onStartup.addListener(syncAdRuleset);
chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await adTabs())[tabId]) await setAdTab(tabId, null);
});

async function adCommand(msg, sender) {
  const tab = sender.tab || (msg.tabId != null ? await chrome.tabs.get(msg.tabId).catch(() => null) : null);
  switch (msg.cmd) {
    case 'ad:check': { // Content-Script: welche Werbeflächen ausblenden?
      const on = !!tab && await adEnabled() && !(await adAllowed(siteOf(tab.url), tab.id));
      return { on, css: on ? await cosmeticCss(siteOf(sender.url) || siteOf(tab.url), sender.frameId === 0) : '' };
    }
    case 'ad:state':
      return adState(tab);
    case 'ad:allow': {
      const site = siteOf(tab && tab.url);
      if (!site) return { error: 'nosite' };
      if (msg.mode === 'always') await setAdAllowList([...(await adAllowList()), site]);
      else await setAdTab(tab.id, site);
      break;
    }
    case 'ad:block': { // Ausnahme für die aktuelle Seite aufheben
      const site = siteOf(tab && tab.url);
      if (site) await setAdAllowList((await adAllowList()).filter(d => !coversSite(d, site)));
      if (tab) await setAdTab(tab.id, null);
      break;
    }
    case 'ad:unlist':
      await setAdAllowList((await adAllowList()).filter(d => d !== msg.site));
      if (!msg.reload) return adState(tab);
      break;
  }
  if (tab && msg.reload !== false) chrome.tabs.reload(tab.id).catch(() => {});
  return adState(tab);
}

/* =====================================================================
 * Updates aus GitHub (geprüft und installiert vom Hilfsprogramm – nur signierte Pakete)
 * ===================================================================== */

const UPDATE_JSON = 'https://raw.githubusercontent.com/KFCKunde/browser-utils/main/releases/latest.json';
const UPD_KEY = 'update';
let updBusy = false;

const newerVersion = (a, b) => {
  const pa = String(a || '0').split('.').map(Number), pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

async function updState() { return (await chrome.storage.local.get(UPD_KEY))[UPD_KEY] || {}; }
async function setUpdState(patch) {
  const s = Object.assign(await updState(), patch);
  await chrome.storage.local.set({ [UPD_KEY]: s });
  return s;
}

async function updStatus() {
  const s = await updState();
  const disk = await diskVersion();
  return Object.assign({}, s, {
    current: chrome.runtime.getManifest().version,
    // Neue Dateien liegen schon auf der Platte, Erweiterung läuft aber noch mit der alten Version
    installed: disk && newerVersion(disk, chrome.runtime.getManifest().version) ? disk : null,
    available: s.latest ? newerVersion(s.latest, disk || chrome.runtime.getManifest().version) : false,
    busy: updBusy
  });
}

async function diskVersion() {
  try { return (await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json()).version; } catch (e) { return null; }
}

async function checkUpdate() {
  let r = await hostRequest({ type: 'selfUpdate:check' }, 30000);
  let viaHost = !!(r && r.ok);
  let hostError = viaHost ? null : (r && r.error) || null;
  if (hostError && /Unbekannter Befehl/.test(hostError)) hostError = 'Hilfsprogramm zu alt – neue Version einmal manuell installieren (ZIP).';
  if (!viaHost) {
    // Ohne Hilfsprogramm nur anzeigen, ob es etwas Neues gibt (installiert wird nur über das Hilfsprogramm)
    try {
      const j = await (await fetch(UPDATE_JSON + '?t=' + Date.now(), { cache: 'no-store' })).json();
      r = { latest: j.version, notes: j.notes, date: j.date };
    } catch (e) {
      return setUpdState({ checked: Date.now(), error: 'Update-Server nicht erreichbar.', hostError });
    }
  }
  return setUpdState({ checked: Date.now(), latest: r.latest, notes: r.notes || '', date: r.date || '', error: null,
    canInstall: viaHost && !r.dev, dev: !!(r && r.dev), hostError });
}

const busyJobs = () => [...jobs.values()].some(j => j.state === 'running' || j.state === 'starting');

// Neustart der Erweiterung nur, wenn gerade nichts unterbrochen würde
async function idleForReload() {
  if (busyJobs()) return false;
  const vol = await getVolState();
  if (Object.values(vol).some(s => s && s.gain !== 1)) return false;
  const audible = await chrome.tabs.query({ audible: true });
  return audible.length === 0;
}

async function installUpdate(auto) {
  if (updBusy) return { ok: false, error: 'Update läuft bereits.' };
  updBusy = true;
  try {
    const r = await hostRequest({ type: 'selfUpdate:install' }, 180000);
    if (!r.ok) {
      await setUpdState({ error: /Unbekannter Befehl/.test(r.error || '') ? 'Hilfsprogramm zu alt – neue Version einmal manuell installieren (ZIP).' : r.error });
      return r;
    }
    if (r.updated) await setUpdState({ error: null, lastUpdate: { from: r.previous, to: r.current, at: Date.now(), notes: r.notes || '' } });
    if (r.updated || (await diskVersion()) !== chrome.runtime.getManifest().version) {
      if (!auto) { if (!busyJobs()) setTimeout(() => chrome.runtime.reload(), 600); }
      else if (await idleForReload()) setTimeout(() => chrome.runtime.reload(), 600);
    }
    return r;
  } finally {
    updBusy = false;
  }
}

async function autoUpdateTick() {
  const { autoUpdate } = await chrome.storage.sync.get({ autoUpdate: true });
  // Schon installiert, nur noch nicht aktiv? Dann im ruhigen Moment neu starten.
  const disk = await diskVersion();
  if (disk && newerVersion(disk, chrome.runtime.getManifest().version)) {
    if (await idleForReload()) chrome.runtime.reload();
    return;
  }
  const s = await checkUpdate();
  if (autoUpdate && s.canInstall && newerVersion(s.latest, chrome.runtime.getManifest().version)) await installUpdate(true);
}

function scheduleUpdateChecks() {
  chrome.alarms.create('upd-check', { delayInMinutes: 2, periodInMinutes: 360 });
  chrome.alarms.create('upd-apply', { delayInMinutes: 15, periodInMinutes: 15 });
}
chrome.runtime.onInstalled.addListener(scheduleUpdateChecks);
chrome.runtime.onStartup.addListener(scheduleUpdateChecks);
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'upd-check') autoUpdateTick().catch(() => {});
  if (a.name === 'upd-apply') {
    const disk = await diskVersion();
    if (disk && newerVersion(disk, chrome.runtime.getManifest().version) && await idleForReload()) chrome.runtime.reload();
  }
});

/* =====================================================================
 * Nachrichten
 * ===================================================================== */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return; // für das Offscreen-Dokument
  if (msg.cmd === 'vol:report') {
    const list = volReports.get(msg.reqId);
    if (list) list.push(msg.report);
    return;
  }
  const tabId = sender.tab ? sender.tab.id : msg.tabId;
  (async () => {
    switch (msg.cmd) {
      case 'version': return { version: chrome.runtime.getManifest().version };
      // Downloader
      case 'download': return { job: await startDownload(msg, tabId) };
      case 'retryLogin': return await retryWithLogin(msg.jobId);
      case 'cancel':
      case 'stop':
        try { getPort().postMessage({ type: msg.cmd, jobId: msg.jobId }); } catch (e) {}
        return { ok: true };
      case 'page:info':
        return chrome.tabs.sendMessage(tabId, { cmd: 'page:info' }, { frameId: 0 }).catch(() => null);

      // Geschwindigkeit
      case 'speed:get': return { rate: (await getMap('speed'))[tabId] || 1 };
      case 'speed:set': return setSpeed(tabId, msg.rate, msg.fromPage);

      // Andere Tabs stumm
      case 'mute:status': return muteStatus(tabId);
      case 'mute:others': return muteOthers(tabId);
      case 'mute:restore': return unmuteOthers(tabId);

      // Text aus Bild
      case 'ocr:start':
        return chrome.tabs.sendMessage(tabId, { cmd: 'ocr:start' }, { frameId: 0 })
          .then(() => ({ ok: true }), () => ({ ok: false, error: 'Bitte Seite neu laden (F5) und nochmal versuchen.' }));
      case 'ocr:capture': return ocrCapture(sender.tab, msg.rect, msg.dpr || 1);

      // Standbilder
      case 'shot:save': return saveShot(msg.dataUrl, msg.name);
      case 'shot:visible': return visibleShot(sender.tab, msg.rect, msg.dpr || 1, msg.name);

      // YouTube & Twitch-Extras
      case 'yt:segments': return sponsorSegments(msg.videoId);
      case 'yt:dislikes': return dislikes(msg.videoId);
      case 'stat:add': await addStat(msg.key, msg.n); return { ok: true };
      // Werbeblocker
      case 'ad:check': case 'ad:state': case 'ad:allow': case 'ad:block': case 'ad:unlist':
        return adCommand(msg, sender);
      case 'reveal': return hostRequest({ type: 'reveal', file: msg.file });
      case 'openFolder': return hostRequest({ type: 'openFolder' });
      case 'status': return hostRequest({ type: 'ping' });
      case 'update': return hostRequest({ type: 'update' }, 120000);
      case 'jobs':
        await restored;
        return { jobs: [...jobs.values()].sort((a, b) => b.created - a.created) };
      case 'clearJobs':
        for (const [id, j] of jobs) if (j.state !== 'running' && j.state !== 'starting') jobs.delete(id);
        persistJobs();
        return { ok: true };

      // Volume Booster
      case 'vol:get': {
        const vol = await getVolState();
        const st = vol[tabId] || { gain: 1, mode: 'page' };
        if (sender.tab && sender.frameId === 0) {
          // Seite neu geladen: Badge wiederherstellen, Umleitung muss neu aufgebaut werden
          setBadge(tabId, st.gain);
          if (st.hooked) await saveVolState(tabId, Object.assign({}, st, { hooked: 0 }));
        }
        return st;
      }
      case 'vol:set': return setVolume(tabId, msg.gain);
      case 'vol:reset': return resetVolume(tabId);
      case 'vol:captureEnded':
        await saveVolState(msg.tabId, null);
        setBadge(msg.tabId, 1);
        return { ok: true };

      // Updates
      case 'upd:status': return updStatus();
      case 'upd:check': await checkUpdate(); return updStatus();
      case 'upd:install': {
        if (busyJobs()) return { ok: false, error: 'Erst laufende Downloads/Aufnahmen beenden.' };
        const r = await installUpdate(false);
        return Object.assign(await updStatus(), { ok: r.ok, error: r.ok ? null : r.error, updated: r.updated });
      }
      case 'upd:reload':
        if (busyJobs()) return { ok: false, error: 'Erst laufende Downloads/Aufnahmen beenden.' };
        setTimeout(() => chrome.runtime.reload(), 300);
        return { ok: true };

      default: return { ok: false, error: 'Unbekannter Befehl' };
    }
  })().then(sendResponse, e => sendResponse({ ok: false, error: String(e && e.message || e) }));
  return true;
});
