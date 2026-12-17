const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg).catch(e => ({ ok: false, error: String(e) })).then(r => {
  // Hintergrund kennt den Befehl nicht -> veraltete Version im Speicher, Erweiterung neu laden
  if (r && r.error === 'Unbekannter Befehl') reloadStale();
  return r;
});

function reloadStale() {
  document.body.innerHTML = '<p style="padding:28px 16px;margin:0;text-align:center;color:#a1a1ab">Browser Utils wird aktualisiert…<br>Menü gleich nochmal öffnen und die Seite neu laden (F5).</p>';
  setTimeout(() => chrome.runtime.reload(), 1200);
}

let tab = null;
let settings = null;
let isWeb = false;
let hostOk = null;   // Hilfsprogramm verfügbar?

/* ---------------- Grundgerüst ---------------- */

async function init() {
  // Läuft im Hintergrund noch eine ältere Version (Erweiterung nicht neu geladen)? Dann selbst neu laden.
  const v = await send({ cmd: 'version' });
  if (v && v.error === 'Unbekannter Befehl') return; // send() lädt bereits neu
  if (v && v.version && v.version !== chrome.runtime.getManifest().version) { reloadStale(); return; }

  settings = await BU.getSettings();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  isWeb = !!tab && /^https?:/.test(tab.url || '');
  try { $('site').textContent = isWeb ? new URL(tab.url).hostname.replace(/^www\./, '') : ''; } catch (e) {}

  for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));
  const start = ['audio', 'video', 'download', 'tools'].includes(settings.popupTab) ? settings.popupTab : 'audio';
  showTab(start);

  initVolume();
  initMute();
  initSpeed();
  initPip();
  initShotLoop();
  initDownload();
  initTools();
  initImages();
  initUpdates();
}

function showTab(name) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'panel-' + name;
  BU.saveSettings({ popupTab: name });
}

function disableIn(panelId, note) {
  for (const el of document.querySelectorAll(`#${panelId} button, #${panelId} input`)) el.disabled = true;
  if (note) note();
}

/* ---------------- Volume Booster ---------------- */

// Regler nicht linear: 0–100 % auf dem ersten Viertel, 100–1000 % auf dem Rest
const posToGain = p => p <= 250 ? p / 250 : 1 + (p - 250) / 750 * 9;
const gainToPos = g => g <= 1 ? g * 250 : 250 + (g - 1) / 9 * 750;
let volBusy = false, volQueued = null;

function renderVolume(gain) {
  const pct = Math.round(gain * 100);
  $('volNum').textContent = pct;
  const big = $('volNum').parentElement;
  big.classList.toggle('boost', pct > 100 && pct <= 300);
  big.classList.toggle('loud', pct > 300);
  const pos = gainToPos(gain);
  $('volSlider').value = pos;
  $('volSlider').style.setProperty('--p', (pos / 10) + '%');
  for (const c of document.querySelectorAll('#volPresets button')) {
    c.classList.toggle('on', Math.abs(parseFloat(c.dataset.gain) - gain) < 0.005);
  }
}

function volNote(text, cls = '') {
  $('volNote').textContent = text;
  $('volNote').className = 'note' + (cls ? ' ' + cls : '');
}

function noteFor(res) {
  if (!res) return volNote('Gilt nur für diesen Tab.');
  if (res.ok === false && res.error) return volNote(res.error, 'err');
  const pct = Math.round(res.gain * 100);
  if (res.mode === 'capture') return volNote('Tab-Audio-Modus aktiv · Vollbild ggf. zusätzlich mit F11.', pct > 300 ? 'warn' : '');
  if (pct > 300) return volNote('Hohe Verstärkung – kann übersteuern.', 'warn');
  volNote('Gilt nur für diesen Tab.');
}

async function sendVolume(gain) {
  if (volBusy) { volQueued = gain; return; }
  volBusy = true;
  const res = await send({ cmd: 'vol:set', tabId: tab.id, gain });
  volBusy = false;
  noteFor(res);
  if (volQueued !== null) { const g = volQueued; volQueued = null; sendVolume(g); }
}

async function initVolume() {
  if (!isWeb) { renderVolume(1); $('volSlider').disabled = true; disableIn('panel-audio', () => volNote('Auf dieser Seite nicht verfügbar.', 'err')); return; }
  const st = await send({ cmd: 'vol:get', tabId: tab.id });
  renderVolume(st && st.gain != null ? st.gain : 1);
  if (st && st.mode === 'capture') noteFor(st);

  $('volSlider').addEventListener('input', () => {
    let g = posToGain(+$('volSlider').value);
    if (Math.abs(g - 1) < 0.04) g = 1; // auf 100 % einrasten
    g = Math.round(g * 100) / 100;
    renderVolume(g);
    sendVolume(g);
  });
  for (const c of document.querySelectorAll('#volPresets button')) {
    c.addEventListener('click', () => { const g = parseFloat(c.dataset.gain); renderVolume(g); sendVolume(g); });
  }
  $('volReset').addEventListener('click', async () => { renderVolume(1); noteFor(await send({ cmd: 'vol:reset', tabId: tab.id })); });
}

/* ---------------- Andere Tabs stumm ---------------- */

function renderMute(st) {
  if (!st || !st.ok) return;
  const btn = $('muteBtn');
  if (st.mutedByUs > 0) {
    btn.textContent = 'Ton an';
    btn.classList.add('active');
    $('muteInfo').textContent = `${st.mutedByUs} Tab${st.mutedByUs === 1 ? '' : 's'} stummgeschaltet`;
  } else {
    btn.textContent = 'Stumm';
    btn.classList.remove('active');
    $('muteInfo').textContent = st.audibleOthers
      ? `${st.audibleOthers} ${st.audibleOthers === 1 ? 'anderer Tab spielt' : 'andere Tabs spielen'} gerade Ton`
      : 'Kein anderer Tab spielt gerade Ton';
  }
}

async function initMute() {
  const tabId = tab ? tab.id : -1;
  renderMute(await send({ cmd: 'mute:status', tabId }));
  $('muteBtn').addEventListener('click', async () => {
    const on = $('muteBtn').classList.contains('active');
    renderMute(await send({ cmd: on ? 'mute:restore' : 'mute:others', tabId }));
  });
}

/* ---------------- Geschwindigkeit ---------------- */

const fmtRate = r => (Math.round(r * 100) / 100).toString().replace('.', ',');

function renderSpeed(rate) {
  $('speedNum').textContent = fmtRate(rate);
  $('speedNum').parentElement.classList.toggle('boost', rate !== 1);
  $('speedSlider').value = rate;
  $('speedSlider').style.setProperty('--p', ((rate - 0.25) / 3.75 * 100) + '%');
  for (const c of document.querySelectorAll('#speedPresets button')) {
    c.classList.toggle('on', Math.abs(parseFloat(c.dataset.rate) - rate) < 0.001);
  }
}

function setSpeed(rate) {
  rate = Math.round(rate * 100) / 100;
  renderSpeed(rate);
  send({ cmd: 'speed:set', tabId: tab.id, rate });
}

async function initSpeed() {
  if (!isWeb) { renderSpeed(1); disableIn('panel-video'); return; }
  const r = await send({ cmd: 'speed:get', tabId: tab.id });
  renderSpeed((r && r.rate) || 1);
  $('speedSlider').addEventListener('input', () => {
    let r2 = +$('speedSlider').value;
    if (Math.abs(r2 - 1) < 0.06) r2 = 1;
    setSpeed(r2);
  });
  for (const c of document.querySelectorAll('#speedPresets button')) c.addEventListener('click', () => setSpeed(parseFloat(c.dataset.rate)));
  $('speedReset').addEventListener('click', () => setSpeed(1));
}

/* ---------------- Bild-in-Bild ---------------- */

async function runPip(allFrames) {
  const results = await chrome.scripting.executeScript({
    target: allFrames ? { tabId: tab.id, allFrames: true } : { tabId: tab.id, frameIds: [0] },
    func: () => (window.__buTogglePip ? window.__buTogglePip() : { ok: false, error: 'noscript' })
  });
  return results.map(r => r.result).filter(Boolean);
}

function initPip() {
  if (!isWeb) return;
  $('pipBtn').addEventListener('click', async () => {
    const info = $('pipInfo');
    try {
      let res = await runPip(false);
      if (!res.some(r => r.ok)) res = await runPip(true); // Video evtl. in einem iFrame
      const okRes = res.find(r => r.ok);
      if (okRes) { window.close(); return; }
      const err = (res.find(r => r.error && r.error !== 'novideo') || res[0] || {}).error;
      info.classList.add('err');
      info.textContent = err === 'gesture' ? 'Vom Browser blockiert – Alt+P direkt auf der Seite drücken'
        : err === 'noscript' ? 'Seite einmal neu laden (F5)'
        : err === 'novideo' || !err ? 'Kein Video auf dieser Seite gefunden' : err;
    } catch (e) {
      info.classList.add('err');
      info.textContent = 'Auf dieser Seite nicht möglich';
    }
  });
}

/* ---------------- Standbild & A–B-Schleife ---------------- */

async function runInVideoFrames(func, arg) {
  let res = [];
  for (const allFrames of [false, true]) {
    const r = await chrome.scripting.executeScript({
      target: allFrames ? { tabId: tab.id, allFrames: true } : { tabId: tab.id, frameIds: [0] },
      func, args: [arg === undefined ? null : arg]
    }).catch(() => []);
    res = r.map(x => x.result).filter(Boolean);
    if (res.some(x => x.ok)) break;
  }
  return res;
}

function renderLoop(st) {
  const note = $('loopNote');
  note.classList.remove('err');
  if (!st || !st.ok) return;
  if (st.af && st.bf) note.textContent = `Schleife läuft: ${st.af} – ${st.bf}`;
  else if (st.af) note.textContent = `A bei ${st.af} – jetzt an der Endstelle „B setzen“`;
  else note.textContent = 'Wiederholt einen Abschnitt endlos – z. B. zum Lernen.';
  for (const b of document.querySelectorAll('#loopBtns button')) b.classList.toggle('on', (b.dataset.loop === 'a' && !!st.af) || (b.dataset.loop === 'b' && !!st.bf));
}

function initShotLoop() {
  if (!isWeb) { $('shotBtn').disabled = true; for (const b of document.querySelectorAll('#loopBtns button')) b.disabled = true; return; }
  $('shotBtn').addEventListener('click', async () => {
    const info = $('shotInfo');
    const res = await runInVideoFrames(() => window.__buScreenshot ? window.__buScreenshot() : { ok: false, error: 'noscript' });
    const ok = res.find(r => r.ok);
    info.classList.toggle('err', !ok);
    if (ok) info.textContent = ok.w ? `Gespeichert (${ok.w}×${ok.h}) in Downloads/Browser Utils/Standbilder` : 'Gespeichert in Downloads/Browser Utils/Standbilder';
    else {
      const e = (res.find(r => r.error && r.error !== 'novideo') || res[0] || {}).error;
      info.textContent = e === 'noscript' ? 'Seite einmal neu laden (F5)' : e === 'protected' ? 'Video ist geschützt' : e && e !== 'novideo' ? e : 'Kein Video gefunden';
    }
  });
  runInVideoFrames(() => window.__buLoop ? window.__buLoop('state') : null).then(r => renderLoop(r.find(x => x.ok)));
  for (const b of document.querySelectorAll('#loopBtns button')) {
    b.addEventListener('click', async () => {
      const res = await runInVideoFrames(cmd => window.__buLoop ? window.__buLoop(cmd) : { ok: false, error: 'noscript' }, b.dataset.loop);
      const ok = res.find(r => r.ok);
      if (ok) return renderLoop(ok);
      const e = (res.find(r => r.error && r.error !== 'novideo') || res[0] || {}).error;
      $('loopNote').classList.add('err');
      $('loopNote').textContent = e === 'live' ? 'Bei Livestreams nicht möglich' : e === 'order' ? 'B muss nach A liegen' : e === 'noscript' ? 'Seite einmal neu laden (F5)' : 'Kein Video gefunden';
    });
  }
}

/* ---------------- Video Downloader ---------------- */

const jobEls = new Map();
let pageInfo = null;

function segButtons(container, items, selected, onPick) {
  container.textContent = '';
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(it.value === selected));
    b.textContent = it.label;
    if (it.hint) { const s = document.createElement('small'); s.textContent = it.hint; b.appendChild(s); }
    b.addEventListener('click', () => {
      for (const x of container.children) x.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-pressed', 'true');
      onPick(it.value);
    });
    container.appendChild(b);
  }
}

function renderFormat() {
  const formats = pageInfo && pageInfo.live ? BU.FORMATS.filter(f => f.value !== 'webm') : BU.FORMATS;
  if (!formats.some(f => f.value === settings.format)) settings.format = 'mp4';
  segButtons($('formatSeg'), formats, settings.format, v => {
    settings.format = v;
    BU.saveSettings({ format: v });
    renderQuality();
  });
  renderQuality();
}

function renderQuality() {
  segButtons($('qualitySeg'), BU.QUALITIES[BU.kindOf(settings.format)], settings.quality, v => {
    settings.quality = v;
    BU.saveSettings({ quality: v });
  });
}

function downloadUrl() {
  if (pageInfo && pageInfo.url) return pageInfo.url;
  try {
    const u = new URL(tab.url);
    if (/youtube\.com$/.test(u.hostname) && u.pathname === '/watch' && u.searchParams.get('v')) {
      return 'https://www.youtube.com/watch?v=' + u.searchParams.get('v');
    }
  } catch (e) {}
  return tab.url;
}

async function initDownload() {
  const t = $('pageTitle');
  const cleanTitle = (tab && (tab.title || tab.url) || '').replace(/^\(\d+\)\s*/, '').replace(/\s*[-|–]\s*(YouTube|Twitch|TikTok)\s*$/i, '');
  t.textContent = isWeb ? cleanTitle : 'Keine Webseite in diesem Tab';
  if (isWeb) { const s = document.createElement('small'); s.textContent = tab.url; t.appendChild(s); }
  $('go').disabled = !isWeb;

  if (isWeb) pageInfo = await send({ cmd: 'page:info', tabId: tab.id });
  const live = !!(pageInfo && pageInfo.live);
  $('liveBanner').hidden = !live;
  $('clipBox').hidden = live;
  $('goLabel').textContent = live ? 'Aufnahme starten' : 'Herunterladen';
  $('go').classList.toggle('rec', live);
  renderFormat();

  // Ausschnitt
  $('clipOn').addEventListener('change', () => { $('clipFields').hidden = !$('clipOn').checked; $('clipErr').textContent = ''; });
  for (const b of document.querySelectorAll('[data-now]')) {
    b.addEventListener('click', async () => {
      const info = await send({ cmd: 'page:info', tabId: tab.id });
      if (info && info.currentTime != null) $(b.dataset.now).value = BU.fmtTime(info.currentTime);
      else $('clipErr').textContent = 'Kein Video gefunden.';
    });
  }

  $('go').addEventListener('click', async () => {
    let section = null;
    if (!live && $('clipOn').checked) {
      section = BU.parseSection($('clipFrom').value, $('clipTo').value);
      if (section && section.error) { $('clipErr').textContent = section.error; return; }
    }
    $('clipErr').textContent = '';
    $('go').disabled = true;
    await send({ cmd: 'download', url: downloadUrl(), title: (pageInfo && pageInfo.title) || cleanTitle, live, section,
      format: settings.format, quality: settings.quality, tabId: tab.id });
    setTimeout(() => { $('go').disabled = false; }, 800);
  });

  $('openFolder').addEventListener('click', () => send({ cmd: 'openFolder' }));
  $('update').addEventListener('click', async () => {
    const b = $('update');
    b.disabled = true; b.classList.add('spin');
    $('hostText').textContent = 'Aktualisiere yt-dlp…';
    const r = await send({ cmd: 'update' });
    b.disabled = false; b.classList.remove('spin');
    $('hostText').textContent = r && r.ok ? (r.output || 'yt-dlp ist aktuell') : ((r && r.error) || 'Update fehlgeschlagen');
    $('hostText').title = $('hostText').textContent;
  });
  $('clear').addEventListener('click', async () => { await send({ cmd: 'clearJobs' }); loadJobs(); });

  chrome.runtime.onMessage.addListener(msg => { if (msg.evt === 'job') renderJob(msg.job); });
  loadJobs();
  checkHost();
}

async function checkHost() {
  const r = await send({ cmd: 'status' });
  const dot = $('hostDot'), text = $('hostText');
  hostOk = !!(r && r.ok);
  if (r && r.ok && r.ffmpeg) {
    dot.className = 'dot ok';
    text.textContent = `Bereit · yt-dlp ${r.ytdlp || ''}`;
  } else if (r && r.ok) {
    dot.className = 'dot bad';
    text.textContent = 'ffmpeg fehlt – install.bat ausführen';
  } else {
    dot.className = 'dot bad';
    text.textContent = 'Hilfsprogramm fehlt – install.bat ausführen';
    $('openFolder').disabled = $('update').disabled = true;
  }
  text.title = (r && r.error) || text.textContent;
  if (!hostOk) {
    $('ocrInfo').textContent = 'Braucht das Hilfsprogramm – install.bat ausführen';
    $('ocrInfo').classList.add('err');
  }
}

async function loadJobs() {
  const r = await send({ cmd: 'jobs' });
  $('jobs').textContent = '';
  jobEls.clear();
  for (const j of ((r && r.jobs) || []).slice(0, 15)) renderJob(j, true);
  $('jobsSection').hidden = jobEls.size === 0;
}

const YT_LOGIN_PERMS = { permissions: ['cookies'], origins: ['https://*.youtube.com/*'] };

function renderJob(job, append) {
  let li = jobEls.get(job.id);
  if (!li) {
    li = document.createElement('li');
    jobEls.set(job.id, li);
    if (append) $('jobs').appendChild(li); else $('jobs').prepend(li);
    $('jobsSection').hidden = false;
  }
  li.textContent = '';

  const title = document.createElement('div');
  title.className = 'jt';
  title.textContent = (job.live ? '● ' : '') + (job.title || job.url);
  title.title = job.url;
  li.appendChild(title);

  const row = document.createElement('div');
  row.className = 'jrow';
  const info = document.createElement('span');
  info.className = 'grow';
  const clip = job.section ? ` · ✂ ${BU.fmtTime(job.section.start)}–${job.section.end != null ? BU.fmtTime(job.section.end) : 'Ende'}` : '';
  const fmt = `${job.format.toUpperCase()} · ${BU.qualityLabel(job.format, job.quality)}${clip}`;
  let action = null;
  const running = job.state === 'running' || job.state === 'starting';

  if (running && job.live) {
    if (job.phase === 'Aufnahme') { info.textContent = `REC ${BU.fmtTime(job.recTime || 0)} · ${BU.fmtSize(job.size || 0)}`; row.classList.add('rec'); }
    else info.textContent = job.phase || 'Verbinde…';
    if (job.phase !== 'Speichere Aufnahme…') action = ['■ Stopp & Speichern', () => send({ cmd: 'stop', jobId: job.id }), 'stop'];
  } else if (running) {
    info.textContent = [job.phase, (job.percent || 0).toFixed(0) + ' %', job.speed, job.eta && 'noch ' + job.eta].filter(Boolean).join(' · ');
    action = ['Abbrechen', () => send({ cmd: 'cancel', jobId: job.id })];
  } else if (job.state === 'done') {
    info.textContent = fmt + ' · fertig';
    if (job.file) action = ['Zeigen', () => send({ cmd: 'reveal', file: job.file })];
  } else if (job.state === 'cancelled') {
    info.textContent = fmt + ' · abgebrochen';
  } else {
    info.textContent = job.message || 'Fehler';
    row.classList.add('err');
    if (job.needsLogin) {
      action = ['Mit YouTube-Anmeldung', async () => {
        // permissions.request braucht den Klick als Nutzergeste -> direkt hier aufrufen
        // Ist die Erlaubnis neu, startet der Hintergrund den Download selbst neu
        // (Zustand vom Schalter, damit permissions.request direkt im Klick läuft)
        if ($('ytLogin') && $('ytLogin').checked) return send({ cmd: 'retryLogin', jobId: job.id });
        const ok = await chrome.permissions.request(YT_LOGIN_PERMS).catch(() => false);
        if (ok && $('ytLogin')) $('ytLogin').checked = true;
      }];
    }
  }
  row.appendChild(info);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action[0];
    if (action[2]) b.className = action[2];
    b.addEventListener('click', action[1]);
    row.appendChild(b);
  }
  li.appendChild(row);

  if (running && !job.live) {
    const track = document.createElement('div');
    track.className = 'track';
    const fill = document.createElement('div');
    fill.className = 'fill';
    fill.style.width = (job.percent || 0) + '%';
    track.appendChild(fill);
    li.appendChild(track);
  }
}

/* ---------------- Tools & Einstellungen ---------------- */

function initTools() {
  $('ocrBtn').disabled = !isWeb;
  $('ocrBtn').addEventListener('click', async () => {
    if (hostOk === false) return;
    const r = await send({ cmd: 'ocr:start', tabId: tab.id });
    if (r && r.ok) window.close();
    else { $('ocrInfo').textContent = (r && r.error) || 'Auf dieser Seite nicht möglich'; $('ocrInfo').classList.add('err'); }
  });

  $('showBar').checked = settings.showBar;
  $('allSites').checked = settings.allSites;
  $('shortcuts').checked = settings.shortcuts;
  const sync = () => {
    $('allSites').disabled = !$('showBar').checked;
    $('allSitesRow').classList.toggle('disabled', !$('showBar').checked);
  };
  sync();
  $('showBar').addEventListener('change', () => { BU.saveSettings({ showBar: $('showBar').checked }); sync(); });
  $('allSites').addEventListener('change', () => BU.saveSettings({ allSites: $('allSites').checked }));

  // YouTube-Anmeldung = optionale Berechtigung (Cookies von youtube.com), kein eigener Speicherwert
  chrome.permissions.contains(YT_LOGIN_PERMS).then(on => { $('ytLogin').checked = on; }).catch(() => {});
  $('ytLogin').addEventListener('change', async () => {
    const el = $('ytLogin');
    const ok = el.checked
      ? await chrome.permissions.request(YT_LOGIN_PERMS).catch(() => false)
      : await chrome.permissions.remove(YT_LOGIN_PERMS).catch(() => false);
    if (!ok) el.checked = !el.checked;
  });
  $('shortcuts').addEventListener('change', () => BU.saveSettings({ shortcuts: $('shortcuts').checked }));
  for (const k of ['sponsorSkip', 'dislikes', 'hideShorts', 'autoPoints']) {
    $(k).checked = settings[k];
    $(k).addEventListener('change', () => BU.saveSettings({ [k]: $(k).checked }));
  }
  chrome.storage.local.get({ stats: {} }).then(({ stats }) => {
    const parts = [];
    if (stats.skippedSec) parts.push(`${Math.max(1, Math.round(stats.skippedSec / 60))} min übersprungen`);
    if (stats.pointsClaimed) parts.push(`${stats.pointsClaimed} Boni`);
    $('xStats').textContent = parts.join(' · ');
  });
  $('botcheck').checked = settings.botcheck;
  $('botcheck').addEventListener('change', () => { BU.saveSettings({ botcheck: $('botcheck').checked }); setTimeout(initBotCheck, 1700); });

  initBotCheck();
  initAdblock();
}

/* ---------------- Werbeblocker ---------------- */

function renderAdblock(st) {
  if (!st) return;
  $('adblock').checked = st.enabled;
  $('twitchSwapRow').classList.toggle('disabled', !st.enabled);
  const box = $('adSiteBox');
  box.hidden = !st.enabled || !st.site;
  if (!box.hidden) {
    $('adSite').textContent = st.site;
    const info = $('adInfo');
    info.className = st.allowed ? 'warn' : 'ok';
    info.textContent = st.allowed === 'always' ? 'Werbung hier immer erlaubt'
      : st.allowed === 'tab' ? 'Werbung in diesem Tab erlaubt (bis du ihn schließt)'
      : st.blocked ? `Blockiert · ${st.blocked} Werbe-/Tracker-Anfragen auf dieser Seite` : 'Blockiert';
    const btns = $('adBtns');
    btns.textContent = '';
    const add = (label, cmd, mode) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', async () => { renderAdblock(await chrome.runtime.sendMessage({ cmd, mode, tabId: tab.id })); });
      btns.appendChild(b);
    };
    if (!st.allowed) { add('Einmal erlauben', 'ad:allow', 'tab'); add('Immer erlauben', 'ad:allow', 'always'); }
    else if (st.allowed === 'tab') { add('Wieder blockieren', 'ad:block'); add('Immer erlauben', 'ad:allow', 'always'); }
    else add('Wieder blockieren', 'ad:block');
    btns.className = 'chips ' + (btns.children.length > 1 ? 'two' : 'one');
  }
  $('adListBox').hidden = !st.list.length;
  $('adCount').textContent = st.list.length;
  const list = $('adList');
  list.textContent = '';
  for (const d of st.list) {
    const row = document.createElement('div');
    const name = document.createElement('span');
    name.textContent = d;
    const x = document.createElement('button');
    x.type = 'button';
    x.title = 'Wieder blockieren';
    x.textContent = '×';
    x.addEventListener('click', async () => {
      const here = st.site && (st.site === d || st.site.endsWith('.' + d));
      renderAdblock(await chrome.runtime.sendMessage({ cmd: 'ad:unlist', site: d, tabId: tab && tab.id, reload: here }));
    });
    row.append(name, x);
    list.appendChild(row);
  }
}

async function initAdblock() {
  const load = async () => renderAdblock(await chrome.runtime.sendMessage({ cmd: 'ad:state', tabId: tab && isWeb ? tab.id : undefined }).catch(() => null));
  chrome.storage.sync.get({ twitchSwap: true }).then(s => { $('twitchSwap').checked = s.twitchSwap !== false; });
  $('twitchSwap').addEventListener('change', () => {
    chrome.storage.sync.set({ twitchSwap: $('twitchSwap').checked });
    if (tab && isWeb && /(^|\.)twitch\.tv$/.test(new URL(tab.url).hostname)) chrome.tabs.reload(tab.id).catch(() => {});
  });
  $('adblock').addEventListener('change', async () => {
    await chrome.storage.sync.set({ adblock: $('adblock').checked });
    if (tab && isWeb) chrome.tabs.reload(tab.id).catch(() => {});
    setTimeout(load, 300);
  });
  chrome.storage.local.get({ stats: {} }).then(({ stats }) => {
    const p = [];
    if (stats.adsSkipped) p.push(`${stats.adsSkipped}× YouTube`);
    if (stats.twitchAds || stats.twitchSwaps) p.push(`${(stats.twitchAds || 0) + (stats.twitchSwaps || 0)}× Twitch`);
    if (p.length) $('adStats').textContent = 'Werbung weg: ' + p.join(' · ');
  });
  load();
}

/* ---------------- Bot-Check (Twitch + Kick) ---------------- */

const BOT_COLORS = ['#34d399', '#fbbf24', '#fb923c', '#f87171'];

async function initBotCheck() {
  const info = $('botInfo'), btn = $('botBtn'), dot = $('botDot');
  btn.disabled = true; dot.hidden = true;
  if (!isWeb || !/(^|\.)(twitch\.tv|kick\.com)$/.test(new URL(tab.url).hostname)) { info.textContent = 'Öffne einen Twitch- oder Kick-Livestream'; return; }
  if (!$('botcheck').checked) { info.textContent = 'Ausgeschaltet – unten in den Einstellungen aktivieren'; return; }
  const st = await chrome.tabs.sendMessage(tab.id, { cmd: 'bot:status' }, { frameId: 0 }).catch(() => null);
  if (!st) { info.textContent = 'Seite einmal neu laden (F5)'; return; }
  if (!st.channel) { info.textContent = 'Öffne einen Kanal, der gerade live ist'; return; }
  if (!st.live) { info.textContent = `${st.channel} ist gerade nicht live`; return; }
  btn.disabled = false;
  if (st.score == null || st.confidence < 0.35) {
    info.textContent = `${st.channel}: sammelt Daten… (${Math.round(st.minutes)} min)`;
  } else {
    dot.hidden = false;
    dot.style.background = BOT_COLORS[st.level];
    info.textContent = `${st.channel}: ${st.score}/100 · ${st.label}`;
  }
  btn.onclick = async () => {
    await chrome.tabs.sendMessage(tab.id, { cmd: 'bot:open' }, { frameId: 0 }).catch(() => null);
    window.close();
  };
}

init();

/* ---------------- Bilder: Thumbnail / Profilbild / Banner in Originalgröße ---------------- */

const TW_CID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

async function twGql(query, variables) {
  const r = await fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-Id': TW_CID }, body: JSON.stringify({ query, variables }) });
  return (await r.json()).data || {};
}

// Läuft in der Seite: sammelt Bild-Adressen aus dem DOM
function scanPageImages() {
  const meta = n => { const m = document.querySelector(`meta[property="${n}"],meta[name="${n}"]`); return m && m.content || null; };
  const src = sels => {
    for (const s of sels) {
      for (const el of document.querySelectorAll(s)) {
        const u = el.currentSrc || el.src;
        if (u && /^https?:/.test(u) && el.offsetParent !== null) return u;
      }
    }
    return null;
  };
  const txt = s => { const el = document.querySelector(s); return el ? el.textContent.trim() : null; };
  return {
    og: meta('og:image') || meta('twitter:image'),
    ytAvatar: src(['#owner #avatar img', 'ytd-video-owner-renderer #avatar img', 'yt-page-header-renderer yt-avatar-shape img',
      '#channel-header #avatar img', 'ytd-reel-video-renderer[is-active] yt-avatar-shape img', 'reel-player-header-renderer img', 'yt-decorated-avatar-view-model img']),
    ytBanner: src(['yt-page-header-renderer yt-image-banner-view-model img', 'yt-image-banner-view-model img', '#page-header-banner img']),
    ytChannel: txt('#owner ytd-channel-name a') || txt('yt-page-header-renderer h1') || null,
    ttAvatar: src(['[data-e2e="user-avatar"] img', '[data-e2e="browse-user-avatar"] img', '[data-e2e="video-avatar"] img']),
    ttUser: txt('[data-e2e="user-title"]') || txt('[data-e2e="browse-username"]'),
    poster: (() => { const v = [...document.querySelectorAll('video')].find(x => x.poster); return v ? v.poster : null; })()
  };
}

function loadImage(url) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => res({ url, w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => res(null);
    img.src = url;
    setTimeout(() => res(null), 8000);
  });
}

// Erste Adresse, die ein echtes Bild liefert (YouTube schickt für fehlende Größen ein 120×90-Platzhalterbild)
async function firstWorking(urls, minW) {
  for (const u of urls.filter(Boolean)) {
    const r = await loadImage(u);
    if (r && r.w > (minW || 0)) return r;
  }
  return null;
}

const safeName = s => String(s || 'bild').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'bild';

async function collectImages() {
  const u = new URL(tab.url);
  const host = u.hostname.replace(/^www\.|^m\./, '');
  const items = [];
  let page = {};
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: scanPageImages });
    page = (res && res.result) || {};
  } catch (e) { /* z. B. Browser-Seiten */ }

  // ---------- YouTube ----------
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(host)) {
    const id = host === 'youtu.be' ? u.pathname.slice(1, 12)
      : u.searchParams.get('v') || (u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/) || [])[1];
    if (id) {
      items.push({ kind: 'thumb', label: 'Thumbnail', name: `${safeName(tab.title.replace(/\s*-\s*YouTube$/, ''))} - Thumbnail`,
        urls: ['maxresdefault', 'sddefault', 'hqdefault'].map(q => `https://i.ytimg.com/vi/${id}/${q}.jpg`), minW: 120 });
    }
    if (page.ytAvatar) {
      items.push({ kind: 'avatar', label: 'Profilbild', name: `${safeName(page.ytChannel || 'Kanal')} - Profilbild`,
        urls: [page.ytAvatar.replace(/=s\d+/, '=s0'), page.ytAvatar.replace(/=s\d+/, '=s900'), page.ytAvatar] });
    }
    if (page.ytBanner) {
      items.push({ kind: 'banner', label: 'Kanal-Banner', name: `${safeName(page.ytChannel || 'Kanal')} - Banner`,
        urls: [page.ytBanner.replace(/=w\d+.*$/, '=s0'), page.ytBanner.replace(/=w\d+/, '=w2560'), page.ytBanner] });
    }
  }

  // ---------- Twitch ----------
  else if (/(^|\.)twitch\.tv$/.test(host)) {
    const parts = u.pathname.split('/').filter(Boolean);
    let login = null;
    const clipSlug = host === 'clips.twitch.tv' ? parts[0] : (parts[1] === 'clip' ? parts[2] : null);
    if (clipSlug) {
      const d = await twGql('query($s:ID!){clip(slug:$s){title thumbnailURL broadcaster{login}}}', { s: clipSlug }).catch(() => ({}));
      if (d.clip) {
        login = d.clip.broadcaster && d.clip.broadcaster.login;
        items.push({ kind: 'thumb', label: 'Clip-Thumbnail', name: `${safeName(d.clip.title)} - Thumbnail`, urls: [d.clip.thumbnailURL] });
      }
    } else if (parts[0] === 'videos' && parts[1]) {
      const d = await twGql('query($i:ID!){video(id:$i){title previewThumbnailURL(width:1920,height:1080) owner{login}}}', { i: parts[1] }).catch(() => ({}));
      if (d.video) {
        login = d.video.owner && d.video.owner.login;
        if (!/404_processing/.test(d.video.previewThumbnailURL)) items.push({ kind: 'thumb', label: 'Video-Thumbnail', name: `${safeName(d.video.title)} - Thumbnail`, urls: [d.video.previewThumbnailURL] });
      }
    } else if (parts[0] && /^[\w]{3,25}$/.test(parts[0])) {
      login = parts[0].toLowerCase();
    }
    if (login) {
      const d = await twGql('query($l:String!){user(login:$l){displayName profileImageURL(width:600) bannerImageURL offlineImageURL stream{previewImageURL(width:1920,height:1080)}}}', { l: login }).catch(() => ({}));
      const usr = d.user;
      if (usr) {
        const n = safeName(usr.displayName || login);
        if (usr.stream && !items.length) items.push({ kind: 'thumb', label: 'Stream-Vorschau (jetzt)', name: `${n} - Stream ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')}`, urls: [usr.stream.previewImageURL + '?t=' + Date.now()] });
        if (usr.profileImageURL) items.push({ kind: 'avatar', label: 'Profilbild', name: `${n} - Profilbild`, urls: [usr.profileImageURL, usr.profileImageURL.replace('600x600', '300x300')] });
        if (usr.bannerImageURL) items.push({ kind: 'banner', label: 'Banner', name: `${n} - Banner`, urls: [usr.bannerImageURL] });
        if (usr.offlineImageURL) items.push({ kind: 'thumb', label: 'Offline-Bild', name: `${n} - Offline-Bild`, urls: [usr.offlineImageURL] });
      }
    }
  }

  // ---------- TikTok ----------
  else if (/(^|\.)tiktok\.com$/.test(host)) {
    if (page.poster) items.push({ kind: 'thumb', label: 'Video-Cover', name: `${safeName(page.ttUser || 'TikTok')} - Cover`, urls: [page.poster] });
    if (page.ttAvatar) items.push({ kind: 'avatar', label: 'Profilbild', name: `${safeName(page.ttUser || 'TikTok')} - Profilbild`, urls: [page.ttAvatar] });
  }

  // ---------- Andere Seiten ----------
  if (!items.length) {
    if (page.og) items.push({ kind: 'thumb', label: 'Vorschaubild der Seite', name: `${safeName(tab.title)} - Vorschaubild`, urls: [page.og] });
    if (page.poster && page.poster !== page.og) items.push({ kind: 'thumb', label: 'Video-Vorschaubild', name: `${safeName(tab.title)} - Video`, urls: [page.poster] });
  }
  return items;
}

async function initImages() {
  if (!isWeb) return;
  let items = [];
  try { items = await collectImages(); } catch (e) { return; }
  if (!items.length) return;
  const list = $('imgList');
  $('imgSection').hidden = false;
  for (const it of items) {
    const li = document.createElement('li');
    li.innerHTML = `<img class="prev${it.kind === 'avatar' ? ' round' : it.kind === 'banner' ? ' wide' : ''}" alt="">
      <div class="grow"><b></b><small>Prüfe Größe…</small></div><button class="btn" disabled>Speichern</button>`;
    li.querySelector('b').textContent = it.label;
    list.appendChild(li);
    const small = li.querySelector('small'), btn = li.querySelector('button');
    firstWorking(it.urls, it.minW).then(best => {
      if (!best) { small.textContent = 'Nicht verfügbar'; return; }
      li.querySelector('img').src = best.url;
      small.textContent = `${best.w} × ${best.h} px`;
      btn.disabled = false;
      btn.onclick = async () => {
        const ext = (new URL(best.url).pathname.match(/\.(jpe?g|png|webp|gif)$/i) || [, 'jpg'])[1].toLowerCase().replace('jpeg', 'jpg');
        try {
          await chrome.downloads.download({ url: best.url, filename: `Browser Utils/${safeName(it.name)}.${ext}`, conflictAction: 'uniquify' });
          small.textContent = 'Gespeichert in Downloads › Browser Utils';
          small.classList.add('ok');
        } catch (e) {
          small.textContent = 'Fehler: ' + (e.message || e);
        }
      };
    });
  }
}

/* ---------------- Updates ---------------- */

function renderUpd(s) {
  const title = $('updTitle'), info = $('updInfo'), btn = $('updBtn'), notes = $('updNotes');
  $('updVer').textContent = 'Version ' + chrome.runtime.getManifest().version;
  title.classList.remove('new'); info.classList.remove('err');
  notes.hidden = true;
  btn.disabled = false;
  const toolsTab = document.querySelector('.tabs button[data-tab="tools"]');
  const dot = toolsTab.querySelector('.new-dot');
  if (dot) dot.remove();
  const ago = s.checked ? new Date(s.checked).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null;

  if (s.busy) {
    title.textContent = 'Update wird installiert…'; info.textContent = 'Signatur und Prüfsumme werden geprüft'; btn.disabled = true; btn.textContent = '…';
    return;
  }
  if (s.installed) {
    title.textContent = `Version ${s.installed} installiert`; title.classList.add('new');
    info.textContent = 'Wird aktiv, sobald nichts mehr läuft – oder jetzt neu starten';
    btn.textContent = 'Neu starten';
    btn.onclick = async () => {
      const r = await send({ cmd: 'upd:reload' });
      if (r && r.ok) { document.body.innerHTML = '<p style="padding:28px 16px;margin:0;text-align:center;color:#a1a1ab">Browser Utils startet neu…<br>Offene Seiten danach mit F5 neu laden.</p>'; }
      else { info.textContent = (r && r.error) || 'Fehler'; info.classList.add('err'); }
    };
    toolsTab.insertAdjacentHTML('beforeend', '<span class="new-dot"></span>');
    return;
  }
  if (s.available) {
    title.textContent = `Version ${s.latest} verfügbar`; title.classList.add('new');
    if (s.notes) { notes.textContent = s.notes; notes.hidden = false; }
    toolsTab.insertAdjacentHTML('beforeend', '<span class="new-dot"></span>');
    if (!s.canInstall) {
      info.textContent = s.dev ? 'Entwickler-Ordner – per Git aktualisieren' : (s.hostError || 'Braucht das Hilfsprogramm (install.bat)');
      info.classList.add('err');
      btn.textContent = 'Erneut prüfen';
      btn.onclick = () => updAction('upd:check');
      return;
    }
    info.textContent = 'Signiert · wird vor der Installation geprüft';
    btn.textContent = 'Aktualisieren';
    btn.onclick = () => updAction('upd:install');
    return;
  }
  const lu = s.lastUpdate;
  if (lu && lu.to === chrome.runtime.getManifest().version && Date.now() - lu.at < 2 * 864e5) {
    title.textContent = `Aktualisiert auf ${lu.to}`; title.classList.add('new');
    info.textContent = 'Offene Seiten einmal mit F5 neu laden';
    if (lu.notes) { notes.textContent = lu.notes; notes.hidden = false; }
  } else {
    title.textContent = s.latest ? 'Du hast die neueste Version' : 'Noch nicht geprüft';
    info.textContent = s.error ? s.error : (ago ? 'Zuletzt geprüft: ' + ago : '');
    if (s.error) info.classList.add('err');
  }
  btn.textContent = 'Suchen';
  btn.onclick = () => updAction('upd:check');
}

async function updAction(cmd) {
  $('updBtn').disabled = true;
  $('updBtn').textContent = '…';
  $('updInfo').textContent = cmd === 'upd:install' ? 'Lädt, prüft Signatur, installiert…' : 'Suche nach Updates…';
  $('updInfo').classList.remove('err');
  const s = await send({ cmd });
  if (s && s.updated) {
    document.body.innerHTML = '<p style="padding:28px 16px;margin:0;text-align:center;color:#a1a1ab">Update installiert – Browser Utils startet neu…<br>Offene Seiten danach mit F5 neu laden.</p>';
    return;
  }
  renderUpd(s || {});
  if (s && s.ok === false && s.error) { $('updInfo').textContent = s.error; $('updInfo').classList.add('err'); }
}

async function initUpdates() {
  $('autoUpdate').checked = settings.autoUpdate;
  $('autoUpdate').addEventListener('change', () => BU.saveSettings({ autoUpdate: $('autoUpdate').checked }));
  const s = await send({ cmd: 'upd:status' });
  renderUpd(s || {});
  // Höchstens einmal pro Stunde automatisch nachsehen
  if (s && !s.busy && !s.installed && (!s.checked || Date.now() - s.checked > 3600e3)) updAction('upd:check');
}
