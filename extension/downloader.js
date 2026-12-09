// Browser Utils – Download-Leiste unter Videos (Shadow DOM, damit Seiten-CSS nicht stört).
(() => {
  if (window.top !== window || window.__buDownloaderLoaded) return;
  window.__buDownloaderLoaded = true;

  const host = location.hostname.replace(/^www\./, '');
  let settings = Object.assign({}, BU.DEFAULTS);
  let bar = null;          // Host-Element der Leiste
  let ui = null;           // Referenzen in die Shadow-Root
  let current = null;      // aktuelle Platzierung {anchor, mode, url, title}
  let currentJobId = null;
  let shownUrl = '';

  const isYouTube = () => /(^|\.)youtube\.com$/.test(host);
  const isTwitch = () => /(^|\.)twitch\.tv$/.test(host);
  const isTikTok = () => /(^|\.)tiktok\.com$/.test(host);

  /* ---------------- Platzierung je Seite ---------------- */

  function youtube() {
    const p = location.pathname;
    if (p === '/watch') {
      const live = !!document.querySelector('.html5-video-player.ytp-live');
      const below = document.querySelector('ytd-watch-flexy #below');
      const v = new URL(location.href).searchParams.get('v');
      if (below && v) {
        const t = document.querySelector('ytd-watch-metadata h1 yt-formatted-string, h1.ytd-watch-metadata');
        return { anchor: below, mode: 'prepend', url: `https://www.youtube.com/watch?v=${v}`, title: t && t.textContent.trim(), live };
      }
    }
    if (p.startsWith('/shorts/')) {
      const player = document.querySelector('ytd-reel-video-renderer[is-active] #player-container, ytd-shorts #shorts-player');
      if (player) return { anchor: player, mode: 'overlay', url: location.href.split('?')[0] };
    }
    return null;
  }

  function twitch() {
    // VODs und Clips -> Download; Kanalseite mit laufendem Stream -> Aufnahme
    const p = location.pathname;
    const isVod = /^\/videos\/\d+/.test(p);
    const isClip = /\/clip\//.test(p) || host.startsWith('clips.');
    const isChannel = /^\/[A-Za-z0-9_]{2,}\/?$/.test(p) && !/^\/(directory|settings|downloads|search|subscriptions|wallet|inventory|drops|videos)\/?$/i.test(p);
    if (!isVod && !isClip && !isChannel) return null;
    const live = !isVod && !isClip;
    if (live && !document.querySelector('[data-a-target="video-player"] video')) return null;
    const info = document.querySelector('.channel-info-content');
    const url = location.href.split('?')[0];
    if (info && document.querySelector('video')) return { anchor: info, mode: 'prepend', url, live };
    const player = document.querySelector('[data-a-target="video-player"]');
    if (player) return { anchor: player, mode: 'overlay', url, live };
    return null;
  }

  function tiktok() {
    if (/\/live(\/|$)/.test(location.pathname)) {
      const g = generic(true);
      return g && Object.assign(g, { mode: 'overlay', live: true, url: location.href.split('?')[0] });
    }
    // Feed / Videoseite: die Medienkarte, die gerade am meisten sichtbar ist
    const cards = document.querySelectorAll('section[data-e2e="feed-video"], [data-e2e="browse-video"], [class*="DivVideoContainer"]');
    let best = null, bestVis = 0;
    for (const c of cards) {
      if (!c.querySelector('video')) continue;
      const r = c.getBoundingClientRect();
      const vis = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      if (vis > bestVis) { best = c; bestVis = vis; }
    }
    if (!best) return null;
    const wrapper = best.querySelector('[id^="xgwrapper-"]');
    const idMatch = (wrapper && wrapper.id.match(/(\d{8,})$/)) || location.pathname.match(/\/video\/(\d+)/);
    if (!idMatch) return null;
    const article = best.closest('article');
    const authorLink = (article || document).querySelector('a[href^="/@"]');
    const author = authorLink ? authorLink.getAttribute('href').split('/')[1] : '@';
    const url = `https://www.tiktok.com/${author}/video/${idMatch[1]}`;
    // Unter dem Video ist nur Platz, wenn der Feed-Eintrag höher ist als die Karte
    const container = article || best.parentElement;
    const space = container.getBoundingClientRect().bottom - best.getBoundingClientRect().bottom;
    return { anchor: best, mode: space >= 60 ? 'below' : 'overlay', url };
  }

  function generic(force) {
    if (!force && !BU.isKnownHost(host) && !settings.allSites) return null;
    let best = null, bestArea = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (r.width >= 300 && r.height >= 150 && area > bestArea) { best = v; bestArea = area; }
    }
    if (!best) return null;
    const live = best.duration === Infinity;
    // Player-Wrapper suchen, der etwa so groß ist wie das Video
    let el = best;
    const vr = best.getBoundingClientRect();
    while (el.parentElement && el.parentElement !== document.body) {
      const pr = el.parentElement.getBoundingClientRect();
      if (pr.height > vr.height * 1.3 || pr.width > vr.width * 1.3) break;
      el = el.parentElement;
    }
    // In Flex-/Grid-Layouts würde Einfügen das Layout verschieben -> als Overlay
    const parentDisplay = el.parentElement ? getComputedStyle(el.parentElement).display : 'block';
    const mode = /flex|grid/.test(parentDisplay) ? 'overlay' : 'after';
    return { anchor: el, mode, url: location.href, live };
  }

  // Video für Zeitangaben (Ausschnitt "jetzt")
  function pageVideo() {
    let best = null, bestArea = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width * r.height > bestArea && v.readyState > 0) { best = v; bestArea = r.width * r.height; }
    }
    return best;
  }

  // Erkennung je Seite (unabhängig davon, ob die Leiste eingeblendet ist)
  function detect() {
    if (isYouTube()) return youtube();
    if (isTwitch()) return twitch();
    if (isTikTok()) return tiktok();
    return generic();
  }

  function findPlacement() {
    return settings.showBar ? detect() : null;
  }

  /* ---------------- UI ---------------- */

  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 20h14"/></svg>';
  const SCISSORS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12"/></svg>';

  const CSS = `
    :host { all: initial; display: block; font-family: "Segoe UI", Roboto, system-ui, sans-serif; container-type: inline-size; }
    :host([data-mode="prepend"]) { margin: 12px 0 4px; }
    :host([data-mode="after"]) { margin: 10px 0; }
    .wrap {
      --bg: #1b1b1f; --fg: #f4f4f5; --muted: #a1a1aa; --border: #2c2c33; --field: #26262c;
      --accent: #6d6df2; --accent-fg: #fff; --track: #33333b; --rec: #ef4444;
      background: var(--bg); color: var(--fg); border: 1px solid var(--border);
      border-radius: 14px; padding: 8px 8px 8px 12px; font-size: 13px; box-sizing: border-box;
      box-shadow: 0 2px 10px rgba(0,0,0,.18);
    }
    .wrap.glass { --bg: rgba(18,18,22,.78); --border: rgba(255,255,255,.12); --field: rgba(255,255,255,.12);
      backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); padding: 6px 6px 6px 10px; border-radius: 12px; }
    .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .row + .row { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border); }
    .brand { display: flex; align-items: center; gap: 6px; font-weight: 600; }
    .brand svg { width: 16px; height: 16px; color: var(--accent); }
    .live-badge { display: none; align-items: center; gap: 5px; font-size: 11px; font-weight: 700; letter-spacing: .04em;
      color: #fff; background: var(--rec); border-radius: 6px; padding: 2px 7px; }
    .live-badge::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: #fff; }
    .wrap.live .live-badge { display: inline-flex; }
    .wrap.live .clipbtn { display: none; }
    select, input {
      font: inherit; font-size: 12.5px; font-weight: 500; color: var(--fg); background-color: var(--field);
      border: 1px solid var(--border); border-radius: 9px; padding: 6px 10px; outline: none;
    }
    select { appearance: none; -webkit-appearance: none; padding-right: 24px; cursor: pointer;
      background: var(--field) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%23999' stroke-width='1.5' fill='none'/%3E%3C/svg%3E") no-repeat right 8px center; }
    select option { color: #f4f4f5; background: #1b1b1f; }
    input { width: 64px; text-align: center; font-variant-numeric: tabular-nums; }
    input::placeholder { color: #71717a; }
    select:focus-visible, input:focus, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    button {
      font: inherit; font-size: 12.5px; font-weight: 600; border: none; border-radius: 9px; cursor: pointer;
      background: var(--accent); color: var(--accent-fg); padding: 7px 14px; display: inline-flex; align-items: center; gap: 6px;
    }
    button:hover { filter: brightness(1.12); }
    button:disabled { opacity: .5; cursor: default; filter: none; }
    button svg { width: 14px; height: 14px; }
    .wrap.live .go { background: var(--rec); }
    .icon { background: var(--field); color: var(--muted); padding: 7px 8px; border: 1px solid var(--border); }
    .icon.on { color: var(--accent); border-color: var(--accent); }
    .ghost { background: none; color: var(--muted); padding: 4px 6px; font-weight: 600; }
    .ghost:hover { color: var(--fg); }
    .lbl { color: var(--muted); font-size: 12px; }
    .status { flex: 1 1 160px; min-width: 0; display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
    .track { flex: 0 0 70px; height: 4px; background: var(--track); border-radius: 2px; overflow: hidden; }
    .fill { height: 100%; width: 0; background: var(--accent); transition: width .3s; }
    .text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; font-variant-numeric: tabular-nums; }
    .text.err { color: #f87171; white-space: normal; }
    .text.rec { color: #fca5a5; font-weight: 600; }
    .link { background: none; color: #a5a5ff; padding: 2px; font-weight: 600; }
    .link.stop { background: var(--rec); color: #fff; padding: 5px 10px; }
    .hidden { display: none !important; }
    @container (max-width: 400px) {
      .brand span, .go span { display: none; }
      .go { padding: 7px 10px; }
    }
  `;

  function buildBar() {
    const el = document.createElement('div');
    el.id = 'bu-download-bar';
    // Klicks/Tasten nicht an die Seite durchreichen (sonst pausiert z. B. TikTok, YouTube-Shortcuts beim Tippen)
    for (const t of ['click', 'dblclick', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'keydown', 'keyup', 'keypress', 'wheel']) {
      el.addEventListener(t, e => e.stopPropagation());
    }
    const root = el.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>${CSS}</style>
      <div class="wrap">
        <div class="row">
          <span class="brand">${ICON}<span>Download</span></span>
          <span class="live-badge">LIVE</span>
          <select class="format" aria-label="Format"></select>
          <select class="quality" aria-label="Qualität"></select>
          <button class="icon clipbtn" title="Nur einen Ausschnitt herunterladen">${SCISSORS}</button>
          <button class="go" title="Herunterladen">${ICON}<span>Herunterladen</span></button>
          <div class="status hidden"><div class="track hidden"><div class="fill"></div></div><span class="text"></span>
            <button class="link cancel hidden">Abbrechen</button><button class="link reveal hidden">Im Ordner zeigen</button></div>
        </div>
        <div class="row cliprow hidden">
          <span class="lbl">Ausschnitt von</span><input class="from" placeholder="0:00"><button class="ghost nowFrom" title="Aktuelle Videozeit">jetzt</button>
          <span class="lbl">bis</span><input class="to" placeholder="Ende"><button class="ghost nowTo" title="Aktuelle Videozeit">jetzt</button>
        </div>
      </div>`;
    const q = s => root.querySelector(s);
    ui = {
      wrap: q('.wrap'), format: q('.format'), quality: q('.quality'), go: q('.go'), goLabel: q('.go span'),
      status: q('.status'), track: q('.track'), fill: q('.fill'), text: q('.text'), cancel: q('.cancel'), reveal: q('.reveal'),
      clipbtn: q('.clipbtn'), cliprow: q('.cliprow'), from: q('.from'), to: q('.to')
    };
    BU.fillSelect(ui.format, BU.FORMATS, settings.format);
    fillQuality(settings.quality);

    ui.format.addEventListener('change', () => {
      fillQuality(ui.quality.value);
      BU.saveSettings({ format: ui.format.value, quality: ui.quality.value });
    });
    ui.quality.addEventListener('change', () => BU.saveSettings({ quality: ui.quality.value }));
    ui.go.addEventListener('click', startDownload);
    ui.cancel.addEventListener('click', () => {
      if (!currentJobId) return;
      chrome.runtime.sendMessage({ cmd: ui.cancel.dataset.stop ? 'stop' : 'cancel', jobId: currentJobId });
    });
    ui.reveal.addEventListener('click', () => {
      if (ui.reveal.dataset.file) chrome.runtime.sendMessage({ cmd: 'reveal', file: ui.reveal.dataset.file });
    });
    ui.clipbtn.addEventListener('click', () => {
      const on = ui.cliprow.classList.toggle('hidden') === false;
      ui.clipbtn.classList.toggle('on', on);
      if (on && !ui.from.value) ui.from.focus();
    });
    const now = input => { const v = pageVideo(); if (v) input.value = BU.fmtTime(v.currentTime); };
    q('.nowFrom').addEventListener('click', () => now(ui.from));
    q('.nowTo').addEventListener('click', () => now(ui.to));
    return el;
  }

  function fillQuality(selected) {
    BU.fillSelect(ui.quality, BU.QUALITIES[BU.kindOf(ui.format.value)], selected, true);
  }

  function applyMode(p) {
    ui.wrap.classList.toggle('glass', p.mode === 'overlay');
    ui.wrap.classList.toggle('live', !!p.live);
    ui.goLabel.textContent = p.live ? 'Aufnehmen' : 'Herunterladen';
    ui.go.title = p.live ? 'Livestream ab jetzt aufnehmen' : 'Herunterladen';
    if (p.live) { ui.cliprow.classList.add('hidden'); ui.clipbtn.classList.remove('on'); }
  }

  function setStatus({ text = '', error = false, rec = false, percent = null, running = false, stop = false, file = null }) {
    ui.text.textContent = text;
    ui.text.title = text;
    ui.text.classList.toggle('err', error);
    ui.text.classList.toggle('rec', rec);
    ui.track.classList.toggle('hidden', percent === null);
    if (percent !== null) ui.fill.style.width = Math.max(0, Math.min(100, percent)) + '%';
    ui.cancel.classList.toggle('hidden', !running);
    ui.cancel.textContent = stop ? '■ Stopp & Speichern' : 'Abbrechen';
    ui.cancel.classList.toggle('stop', stop);
    if (stop) ui.cancel.dataset.stop = '1'; else delete ui.cancel.dataset.stop;
    ui.go.classList.toggle('hidden', running);
    ui.reveal.classList.toggle('hidden', !file);
    ui.reveal.dataset.file = file || '';
    ui.status.classList.toggle('hidden', !text && percent === null && !running);
    if (bar) bar.toggleAttribute('data-busy', running || !!text);
  }

  async function startDownload() {
    if (!current) return;
    let section = null;
    if (!current.live && !ui.cliprow.classList.contains('hidden')) {
      section = BU.parseSection(ui.from.value, ui.to.value);
      if (section && section.error) return setStatus({ text: section.error, error: true });
    }
    setStatus({ text: current.live ? 'Verbinde…' : 'Starte…', percent: current.live ? null : 0, running: true });
    const res = await chrome.runtime.sendMessage({
      cmd: 'download', url: current.url, live: !!current.live, section,
      title: current.title || document.title.replace(/\s*[-|]\s*(YouTube|Twitch|TikTok)\s*$/i, '').trim(),
      format: ui.format.value, quality: ui.quality.value
    }).catch(() => null);
    if (res && res.job) { currentJobId = res.job.id; renderJob(res.job); }
    else setStatus({ text: 'Fehler beim Starten.', error: true });
  }

  function renderJob(job) {
    if (!ui || job.id !== currentJobId) return;
    switch (job.state) {
      case 'starting':
      case 'running':
        if (job.live && job.phase === 'Aufnahme') {
          setStatus({ text: `● REC ${BU.fmtTime(job.recTime || 0)} · ${BU.fmtSize(job.size || 0)}`, rec: true, running: true, stop: true });
        } else if (job.live) {
          setStatus({ text: job.phase || 'Verbinde…', running: true, stop: job.phase !== 'Speichere Aufnahme…' });
        } else {
          const parts = [job.phase, (job.percent || 0).toFixed(0) + ' %', job.speed, job.eta ? 'noch ' + job.eta : ''].filter(Boolean);
          setStatus({ text: parts.join(' · '), percent: job.percent || 0, running: true });
        }
        break;
      case 'done':
        setStatus({ text: 'Gespeichert ✓', file: job.file });
        break;
      case 'cancelled':
        setStatus({ text: 'Abgebrochen' });
        break;
      case 'error':
        setStatus({ text: job.message || 'Fehler', error: true });
        break;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.evt === 'job') renderJob(msg.job);
    if (msg.cmd === 'page:info') {
      const p = detect();
      const v = pageVideo();
      sendResponse({
        live: p ? !!p.live : !!(v && v.duration === Infinity),
        url: p ? p.url : null,
        title: p && p.title,
        currentTime: v ? v.currentTime : null,
        duration: v && isFinite(v.duration) ? v.duration : null
      });
    }
  });

  /* ---------------- Einfügen / SPA-Navigation ---------------- */

  function injectGlobalStyle() {
    if (document.getElementById('bu-global-style')) return;
    const s = document.createElement('style');
    s.id = 'bu-global-style';
    s.textContent = `
      #bu-download-bar[data-mode="overlay"] { position: absolute !important; top: 12px; left: 56px; right: 56px; z-index: 30;
        opacity: 0; pointer-events: none; transition: opacity .18s ease; }
      [data-bu-anchor]:hover > #bu-download-bar[data-mode="overlay"],
      #bu-download-bar[data-mode="overlay"][data-busy],
      #bu-download-bar[data-mode="overlay"]:focus-within { opacity: 1; pointer-events: auto; }
      #bu-download-bar[data-mode="below"] { position: absolute !important; top: calc(100% + 10px); left: 0; right: 0; z-index: 30; }
    `;
    (document.head || document.documentElement).appendChild(s);
  }

  function removeBar() {
    if (bar && bar.isConnected) bar.remove();
    if (current && current.anchor) current.anchor.removeAttribute('data-bu-anchor');
    current = null;
  }

  function ensureBar() {
    const p = findPlacement();
    if (!p) { removeBar(); return; }
    if (!bar) bar = buildBar();
    injectGlobalStyle();

    if (current && current.anchor !== p.anchor) current.anchor.removeAttribute('data-bu-anchor');
    current = p;
    bar.dataset.mode = p.mode;

    const { anchor, mode } = p;
    if (mode === 'overlay' || mode === 'below') {
      anchor.setAttribute('data-bu-anchor', '');
      if (getComputedStyle(anchor).position === 'static') anchor.style.position = 'relative';
      if (bar.parentElement !== anchor) anchor.appendChild(bar);
    } else if (mode === 'prepend') {
      if (anchor.firstElementChild !== bar) anchor.prepend(bar);
    } else if (anchor.nextElementSibling !== bar) {
      anchor.after(bar);
    }

    if (p.url !== shownUrl) {
      shownUrl = p.url;
      currentJobId = null;
      setStatus({});
      ui.from.value = ui.to.value = '';
      restoreJob(p.url);
    }
    applyMode(p);
  }

  // Läuft für dieses Video schon ein Download / eine Aufnahme (z. B. nach Neuladen)? Dann anzeigen.
  async function restoreJob(url) {
    try {
      const res = await chrome.runtime.sendMessage({ cmd: 'jobs' });
      const job = ((res && res.jobs) || []).find(j => j.url === url && (j.state === 'running' || j.state === 'starting'));
      if (job && url === shownUrl) { currentJobId = job.id; renderJob(job); }
    } catch (e) { /* ignorieren */ }
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; ensureBar(); }, 350);
  }

  BU.getSettings().then(s => {
    settings = s;
    ensureBar();
    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('yt-navigate-finish', schedule);
    window.addEventListener('popstate', schedule);
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
  });

  chrome.storage.onChanged.addListener((changes) => {
    for (const k of ['showBar', 'allSites']) if (changes[k]) settings[k] = changes[k].newValue;
    if (changes.showBar || changes.allSites) schedule();
  });
})();
