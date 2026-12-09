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
