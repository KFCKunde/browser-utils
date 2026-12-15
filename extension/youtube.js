// Browser Utils – YouTube-Extras: Sponsoren überspringen (SponsorBlock), Dislikes anzeigen, Shorts ausblenden.
(() => {
  if (window.top !== window || window.__buYouTube) return;
  window.__buYouTube = true;

  let settings = BU.DEFAULTS;
  let videoId = null, segments = [], skipped = new Set(), votes = null;

  const CAT = {
    sponsor: ['Sponsor', '#00d400'], selfpromo: ['Eigenwerbung', '#ffff00'], interaction: ['Abo-Aufruf', '#cc00ff'],
    intro: ['Intro', '#00ffff'], outro: ['Abspann', '#0202ed'], preview: ['Vorschau', '#008fd6'], music_offtopic: ['Nicht-Musik', '#ff9900']
  };
  // Intro/Abspann/Vorschau nur markieren, nicht automatisch überspringen
  const AUTO = new Set(['sponsor', 'selfpromo', 'interaction', 'music_offtopic']);

  const currentId = () => {
    const u = new URL(location.href);
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/);
    return m ? m[1] : null;
  };
  const video = () => document.querySelector('#movie_player video, ytd-player video, video.html5-main-video') || document.querySelector('video');
  const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',') + ' Mio.' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace('.', ',') + ' K' : String(n);
  const tsec = s => { s = Math.floor(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  /* ---------------- Hinweis ---------------- */
  let toastEl = null, toastTimer = null;
  function toast(text, undo) {
    const player = document.querySelector('#movie_player') || document.body;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'position:absolute;z-index:70;left:16px;bottom:72px;display:flex;gap:10px;align-items:center;padding:8px 12px;border-radius:10px;' +
        'background:rgba(20,20,24,.88);color:#fff;font:600 13px/1.2 "Segoe UI",Roboto,sans-serif;transition:opacity .2s;opacity:0';
    }
    if (toastEl.parentElement !== player) player.appendChild(toastEl);
    toastEl.textContent = text;
    if (undo) {
      const b = document.createElement('button');
      b.textContent = 'Zurück';
      b.style.cssText = 'background:#3f3f46;color:#fff;border:0;border-radius:6px;padding:4px 8px;font:inherit;cursor:pointer';
      b.onclick = () => { undo(); toastEl.style.opacity = '0'; };
      toastEl.appendChild(b);
    }
    toastEl.style.opacity = '1';
    toastEl.style.pointerEvents = undo ? 'auto' : 'none';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; toastEl.style.pointerEvents = 'none'; }, undo ? 4000 : 1800);
  }

  /* ---------------- Sponsoren überspringen ---------------- */
  async function loadSegments(id) {
    segments = []; skipped = new Set(); drawMarks();
    if (!settings.sponsorSkip) return;
    const r = await chrome.runtime.sendMessage({ cmd: 'yt:segments', videoId: id }).catch(() => null);
    if (id !== videoId || !r || !r.ok) return;
    segments = r.segments.sort((a, b) => a.start - b.start);
    drawMarks();
  }

  function onTime(e) {
    const v = e.target;
    if (!settings.sponsorSkip || !segments.length || !(v instanceof HTMLVideoElement) || v !== video()) return;
    const t = v.currentTime;
    for (const s of segments) {
      if (!AUTO.has(s.cat) || skipped.has(s.uuid)) continue;
      if (t >= s.start && t < s.end - 0.4) {
        skipped.add(s.uuid);
        const back = t;
        v.currentTime = Math.min(s.end, v.duration || s.end);
        const name = (CAT[s.cat] || [s.cat])[0];
        toast(`⏭ ${name} übersprungen (${tsec(s.end - s.start)})`, () => { v.currentTime = back; });
        chrome.runtime.sendMessage({ cmd: 'stat:add', key: 'skippedSec', n: Math.round(s.end - back) }).catch(() => {});
        break;
      }
    }
  }
  document.addEventListener('timeupdate', onTime, true);

  // Farbige Markierungen in der Zeitleiste
  function drawMarks() {
    const bar = document.querySelector('.ytp-progress-bar');
    let layer = document.getElementById('bu-sb-marks');
    if (!bar) return;
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'bu-sb-marks';
      layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:40';
    }
    if (layer.parentElement !== bar) bar.appendChild(layer);
    const v = video();
    const d = v && isFinite(v.duration) ? v.duration : 0;
    layer.replaceChildren();
    if (!d || !settings.sponsorSkip) return;
    for (const s of segments) {
      const m = document.createElement('div');
      const col = (CAT[s.cat] || ['', '#00d400'])[1];
      m.style.cssText = `position:absolute;top:0;bottom:0;left:${s.start / d * 100}%;width:${Math.max(0.3, (s.end - s.start) / d * 100)}%;background:${col};opacity:.75`;
      m.title = (CAT[s.cat] || [s.cat])[0];
      layer.appendChild(m);
    }
  }
  document.addEventListener('loadedmetadata', () => drawMarks(), true);

  /* ---------------- Dislikes ---------------- */
  async function loadVotes(id) {
    votes = null; showVotes();
    if (!settings.dislikes) return;
    const r = await chrome.runtime.sendMessage({ cmd: 'yt:dislikes', videoId: id }).catch(() => null);
    if (id !== videoId || !r || !r.ok) return;
    votes = r;
    showVotes();
  }

  function showVotes() {
    const btn = document.querySelector('dislike-button-view-model button, #segmented-dislike-button button, ytd-toggle-button-renderer#dislike-button button, like-button-view-model ~ dislike-button-view-model button');
    let el = document.getElementById('bu-dislikes');
    if (!votes || !settings.dislikes || !btn) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('span');
      el.id = 'bu-dislikes';
      el.style.cssText = 'margin-left:6px;font:500 14px Roboto,Arial,sans-serif;white-space:nowrap';
    }
    if (el.parentElement !== btn) btn.appendChild(el);
    el.textContent = fmt(votes.dislikes);
    const total = (votes.likes || 0) + (votes.dislikes || 0);
    btn.title = total ? `${Math.round(votes.likes / total * 100)} % positiv · ${votes.dislikes.toLocaleString('de-DE')} Dislikes (Schätzung: Return YouTube Dislike)` : '';
    // Breite für Zahl freigeben
    btn.style.width = 'auto';
    btn.style.paddingRight = '12px';
  }

  /* ---------------- Shorts ausblenden ---------------- */
  const SHORTS_CSS = `
    ytd-reel-shelf-renderer, ytd-rich-shelf-renderer[is-shorts], grid-shelf-view-model,
    ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]),
    ytd-rich-item-renderer:has(a[href^="/shorts/"]), ytd-video-renderer:has(a[href^="/shorts/"]),
    ytd-grid-video-renderer:has(a[href^="/shorts/"]), ytd-compact-video-renderer:has(a[href^="/shorts/"]),
    ytd-guide-entry-renderer:has(a[title="Shorts"]), ytd-mini-guide-entry-renderer[aria-label="Shorts"],
    yt-tab-shape[tab-title="Shorts"], ytm-shorts-lockup-view-model, ytd-reel-video-renderer { display: none !important; }`;
  function applyShorts() {
    let st = document.getElementById('bu-hide-shorts');
    if (settings.hideShorts) {
      if (!st) { st = document.createElement('style'); st.id = 'bu-hide-shorts'; st.textContent = SHORTS_CSS; (document.head || document.documentElement).appendChild(st); }
    } else if (st) st.remove();
  }

  /* ---------------- Seitenwechsel (YouTube lädt Seiten ohne Neuladen) ---------------- */
  function check() {
    const id = currentId();
    if (id !== videoId) {
      videoId = id;
      if (id) { loadSegments(id); loadVotes(id); } else { segments = []; votes = null; drawMarks(); showVotes(); }
    } else if (id) {
      if (votes && !document.getElementById('bu-dislikes')) showVotes();
      if (segments.length && !document.getElementById('bu-sb-marks')) drawMarks();
    }
  }
  document.addEventListener('yt-navigate-finish', () => setTimeout(check, 300));

  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync') return;
    for (const k of ['sponsorSkip', 'dislikes', 'hideShorts']) if (c[k]) settings = Object.assign({}, settings, { [k]: c[k].newValue });
    applyShorts();
    if (c.sponsorSkip || c.dislikes) { videoId = null; check(); }
  });

  BU.getSettings().then(s => { settings = s; applyShorts(); check(); setInterval(check, 1500); });
})();
