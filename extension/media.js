// Browser Utils – Wiedergabegeschwindigkeit, Bild-in-Bild und Tastenkürzel (läuft in allen Frames).
(() => {
  if (window.__buMediaLoaded) return;
  window.__buMediaLoaded = true;

  let rate = 1;
  let shortcuts = true;
  const STEP = 0.25, MIN = 0.25, MAX = 4;

  const videos = () => [...document.querySelectorAll('video')];
  const media = () => [...document.querySelectorAll('video, audio')];

  function mainVideo() {
    let best = null, bestScore = 0;
    for (const v of videos()) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (!area || v.readyState === 0) continue;
      const score = area * (v.paused ? 1 : 4); // laufende Videos bevorzugen
      if (score > bestScore) { best = v; bestScore = score; }
    }
    return best || (document.pictureInPictureElement ? null : videos().find(v => v.readyState > 0)) || null;
  }

  /* ---------------- Geschwindigkeit ---------------- */

  function applyRate(r) {
    rate = Math.round(Math.max(MIN, Math.min(MAX, r)) * 100) / 100;
    for (const m of media()) {
      if (Math.abs(m.playbackRate - rate) > 0.001) {
        try { m.playbackRate = rate; } catch (e) { /* manche Player sperren das */ }
      }
    }
  }

  // Seiten setzen die Geschwindigkeit bei neuem Video oft zurück -> wieder anwenden
  for (const ev of ['loadedmetadata', 'play']) {
    document.addEventListener(ev, e => {
      if (rate !== 1 && e.target instanceof HTMLMediaElement && Math.abs(e.target.playbackRate - rate) > 0.001) {
        try { e.target.playbackRate = rate; } catch (err) { /* egal */ }
      }
    }, true);
  }

  /* ---------------- Hinweis-Einblendung ---------------- */

  let toastEl = null, toastTimer = null;
  function toast(text) {
    const v = mainVideo();
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;padding:8px 14px;border-radius:10px;' +
        'background:rgba(20,20,24,.82);color:#fff;font:600 15px/1.2 "Segoe UI",system-ui,sans-serif;' +
        'backdrop-filter:blur(8px);box-shadow:0 4px 16px rgba(0,0,0,.3);transition:opacity .2s;opacity:0';
      (document.body || document.documentElement).appendChild(toastEl);
    }
    const fsEl = document.fullscreenElement;
    if (fsEl && toastEl.parentElement !== fsEl) fsEl.appendChild(toastEl);
    else if (!fsEl && toastEl.parentElement !== document.body) document.body.appendChild(toastEl);
    const r = v ? v.getBoundingClientRect() : { left: 20, top: 20 };
    toastEl.style.left = Math.max(8, r.left + 16) + 'px';
    toastEl.style.top = Math.max(8, r.top + 16) + 'px';
    toastEl.textContent = text;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 900);
  }

  const fmtRate = r => (Math.round(r * 100) / 100).toString().replace('.', ',') + '×';

  /* ---------------- Bild-in-Bild ---------------- */

  async function togglePip() {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return { ok: true, state: 'off' };
      }
      const v = mainVideo();
      if (!v) return { ok: false, error: 'novideo' };
      // Seiten, die Bild-in-Bild verbieten, austricksen
      v.disablePictureInPicture = false;
      v.removeAttribute('disablepictureinpicture');
      await v.requestPictureInPicture();
      return { ok: true, state: 'on' };
    } catch (e) {
      return { ok: false, error: e.name === 'NotAllowedError' ? 'gesture' : (e.message || String(e)) };
    }
  }
  // Wird vom Popup per scripting.executeScript direkt im Klick aufgerufen (Nutzergeste bleibt erhalten)
  window.__buTogglePip = togglePip;

  /* ---------------- Standbild in voller Auflösung ---------------- */

  const safeName = t => String(t || 'Video').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Video';
  const stamp = sec => BU_fmt(sec).replace(/:/g, '-');
  function BU_fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), x = sec % 60, p = n => String(n).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(x)}` : `${m}:${p(x)}`;
  }

  async function screenshot() {
    const v = mainVideo();
    if (!v || !v.videoWidth) return { ok: false, error: 'novideo' };
    const name = `${safeName(document.title.replace(/ - YouTube$| - Twitch$/, ''))} ${stamp(v.currentTime)}.png`;
    try {
      const c = document.createElement('canvas');
      c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext('2d').drawImage(v, 0, 0);
      const dataUrl = c.toDataURL('image/png'); // wirft bei geschützten Videos
      if (dataUrl.length < 2000) throw new Error('leer');
      const r = await chrome.runtime.sendMessage({ cmd: 'shot:save', dataUrl, name });
      if (r && r.ok) toast(`📷 Standbild gespeichert (${v.videoWidth}×${v.videoHeight})`);
      return Object.assign({ w: v.videoWidth, h: v.videoHeight }, r);
    } catch (e) {
      // Geschütztes Video (fremder Server) -> sichtbaren Bereich abfotografieren
      if (window !== window.top) return { ok: false, error: 'protected' };
      const r = v.getBoundingClientRect();
      const res = await chrome.runtime.sendMessage({ cmd: 'shot:visible', name, rect: { x: r.left, y: r.top, w: r.width, h: r.height }, dpr: devicePixelRatio || 1 });
      if (res && res.ok) toast('📷 Standbild gespeichert (Bildschirmgröße)');
      return res || { ok: false };
    }
  }
  window.__buScreenshot = screenshot;

  /* ---------------- A–B-Schleife ---------------- */

  let loopA = null, loopB = null, loopVideo = null;
  function loopState() { return { ok: true, a: loopA, b: loopB, af: loopA != null ? BU_fmt(loopA) : null, bf: loopB != null ? BU_fmt(loopB) : null }; }
  function loop(cmd) {
    const v = loopVideo && loopVideo.isConnected ? loopVideo : mainVideo();
    if (cmd === 'state') return loopA == null && loopB == null && !v ? { ok: false, error: 'novideo' } : loopState();
    if (cmd === 'off') { loopA = loopB = null; loopVideo = null; toast('Schleife aus'); return loopState(); }
    if (!v) return { ok: false, error: 'novideo' };
    if (!isFinite(v.duration)) return { ok: false, error: 'live' };
    if (cmd === 'cycle') cmd = loopA == null ? 'a' : loopB == null ? 'b' : 'off';
    if (cmd === 'off') return loop('off');
    loopVideo = v;
    if (cmd === 'a') { loopA = v.currentTime; if (loopB != null && loopB <= loopA) loopB = null; toast('A ' + BU_fmt(loopA)); }
    if (cmd === 'b') {
      if (loopA == null) loopA = 0;
      if (v.currentTime <= loopA + 0.3) return { ok: false, error: 'order' };
      loopB = v.currentTime; v.currentTime = loopA; toast(`Schleife ${BU_fmt(loopA)} – ${BU_fmt(loopB)}`);
    }
    return loopState();
  }
  window.__buLoop = loop;
  document.addEventListener('timeupdate', e => {
    if (loopB == null || e.target !== loopVideo) return;
    if (loopVideo.currentTime >= loopB || loopVideo.currentTime < loopA - 1) loopVideo.currentTime = loopA;
  }, true);

  /* ---------------- Tastenkürzel ---------------- */

  function isTyping(e) {
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    if (!t || !t.tagName) return false;
    return t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
  }

  window.addEventListener('keydown', e => {
    if (!shortcuts || isTyping(e) || e.ctrlKey || e.metaKey) return;
    // Alt+P: Bild-in-Bild
    if (e.altKey && (e.code === 'KeyP')) {
      if (!videos().length) return;
      e.preventDefault(); e.stopImmediatePropagation();
      togglePip().then(r => { if (!r.ok && r.error === 'novideo') toast('Kein Video gefunden'); });
      return;
    }
    // Alt+S: Standbild · Alt+L: Schleife (A, B, aus)
    if (e.altKey && (e.code === 'KeyS' || e.code === 'KeyL')) {
      if (!videos().some(v => v.readyState > 0)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.code === 'KeyS') screenshot().then(r => { if (!r.ok) toast(r.error === 'protected' ? 'Video ist geschützt' : 'Standbild nicht möglich'); });
      else { const r = loop('cycle'); if (!r.ok) toast(r.error === 'live' ? 'Bei Livestreams nicht möglich' : r.error === 'order' ? 'B muss nach A liegen' : 'Kein Video'); }
      return;
    }
    if (e.altKey) return;
    const faster = e.key === '+' || e.code === 'NumpadAdd';
    const slower = e.key === '-' || e.code === 'NumpadSubtract';
    if (!faster && !slower) return;
    if (!media().some(m => m.readyState > 0)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const next = Math.max(MIN, Math.min(MAX, (faster ? rate + STEP : rate - STEP)));
    applyRate(next);
    toast(fmtRate(rate));
    chrome.runtime.sendMessage({ cmd: 'speed:set', rate, fromPage: true }).catch(() => {});
  }, true);

  /* ---------------- Nachrichten ---------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.cmd === 'speed:apply') {
      applyRate(msg.rate);
      if (msg.toast && window === window.top && media().length) toast(fmtRate(rate));
    }
  });

  chrome.storage.sync.get({ shortcuts: true }).then(s => { shortcuts = s.shortcuts; }).catch(() => {});
  chrome.storage.onChanged.addListener(c => { if (c.shortcuts) shortcuts = c.shortcuts.newValue; });

  chrome.runtime.sendMessage({ cmd: 'speed:get' }).then(r => {
    if (r && r.rate && r.rate !== 1) applyRate(r.rate);
  }).catch(() => {});
})();
