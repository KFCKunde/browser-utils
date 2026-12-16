// Browser Utils – Werbeblocker auf der Seite: leere Werbeflächen ausblenden, YouTube-Werbung überspringen.
// Die eigentliche Sperre der Werbe-Anfragen macht der Browser über rules/*.json (eigene Liste + EasyList, declarativeNetRequest).
(() => {
  if (window.__buAdblock || !/^https?:/.test(location.protocol)) return;
  window.__buAdblock = true;

  const host = location.hostname;
  const isYT = /(^|\.)youtube\.com$/.test(host);
  const isTwitch = /(^|\.)twitch\.tv$/.test(host);
  const isGoogle = /(^|\.)google\.[a-z.]+$/.test(host);

  // Allgemeine Werbeplätze – bewusst eng gefasst, damit keine Inhalte verschwinden
  const GENERIC = [
    'ins.adsbygoogle', '[id^="google_ads_iframe"]', '[id^="div-gpt-ad"]', 'div[id^="gpt-ad-"]', '[data-google-query-id]',
    'iframe[src*="doubleclick.net"]', 'iframe[src*="googlesyndication.com"]', 'iframe[src*="amazon-adsystem.com"]',
    'amp-ad', 'amp-embed[type="taboola"]', 'amp-embed[type="outbrain"]',
    '.trc_related_container', '[id^="taboola-"]', '.OUTBRAIN', '.ob-widget', '.adsbox', '.adsbygoogle'
  ];
  const YT = [
    'ytd-ad-slot-renderer', 'ytd-in-feed-ad-layout-renderer', 'ytd-promoted-sparkles-web-renderer', 'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer', 'ytd-companion-slot-renderer', 'ytd-action-companion-ad-renderer', 'ytd-player-legacy-desktop-watch-ads-renderer',
    '#masthead-ad', '#player-ads', '.ytp-ad-overlay-container', '.ytp-ad-overlay-slot',
    'ytd-rich-item-renderer:has(ytd-ad-slot-renderer)', 'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]'
  ];

  const TW = [
    '.stream-display-ad__wrapper', '.stream-display-ad__container', '[data-test-selector="sad-overlay"]', '[data-a-target="outstream-ax-overlay"]',
    '.player-ad-notice', '[data-a-target="player-ad-overlay"]', '.top-nav__prime-promo', '[data-test-selector="display-ad"]'
  ];

  // Google-Suche: gesponserte Ergebnisse oben/unten/rechts und Shopping-Anzeigen
  const GOOGLE = ['#tads', '#tadsb', '#bottomads', '[data-text-ad]', '.commercial-unit-desktop-top', '.commercial-unit-desktop-rhs', '.cu-container', '#atvcap', '.pla-unit', 'div[aria-label="Anzeigen"]', 'div[aria-label="Ads"]'];

  let on = false, css = '', styleEl = null, timer = null;

  function apply() {
    if (on && !styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'bu-adblock';
      styleEl.textContent = [...GENERIC, ...(isYT ? YT : []), ...(isTwitch ? TW : []), ...(isGoogle ? GOOGLE : [])].join(',\n') + ' { display: none !important; }\n' + css;
      (document.head || document.documentElement).appendChild(styleEl);
    } else if (!on && styleEl) { styleEl.remove(); styleEl = null; }
    if (isTwitch && window.top === window) {
      if (on && !twTimer) twTimer = setInterval(twitchAd, 400);
      else if (!on && twTimer) { clearInterval(twTimer); twTimer = null; twitchAdEnd(); }
    }
    if (isYT && window.top === window) {
      if (on && !timer) timer = setInterval(skipYouTubeAd, 250);
      else if (!on && timer) { clearInterval(timer); timer = null; }
    }
  }

  function check() {
    try {
      chrome.runtime.sendMessage({ cmd: 'ad:check' }, r => { void chrome.runtime.lastError; on = !!(r && r.on); if (isTwitch) setSwapMode(); if (styleEl && css !== ((r && r.css) || '')) { styleEl.remove(); styleEl = null; } css = (r && r.css) || ''; apply(); });
    } catch (e) { /* Erweiterung wurde neu geladen */ }
  }

  /* ---------- YouTube: Werbevideos vorspulen und „Überspringen“ klicken ---------- */
  let inAd = null, adsSkipped = 0;
  function skipYouTubeAd() {
    const p = document.getElementById('movie_player');
    const v = p && p.querySelector('video');
    const ad = !!p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'));
    if (ad && v) {
      if (!inAd) { inAd = { muted: v.muted, rate: v.playbackRate }; adsSkipped++; }
      v.muted = true;
      if (Number.isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.2) v.currentTime = v.duration - 0.1;
      try { if (v.playbackRate < 16) v.playbackRate = 16; } catch (e) {}
      const skip = p.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button');
      if (skip) skip.click();
    } else if (inAd) {
      if (v) { v.muted = inAd.muted; try { v.playbackRate = inAd.rate > 4 ? 1 : inAd.rate; } catch (e) {} }
      inAd = null;
      try { chrome.runtime.sendMessage({ cmd: 'stat:add', key: 'adsSkipped', n: adsSkipped }); } catch (e) {}
      adsSkipped = 0;
    }
  }

  /* ---------- Twitch: werbefreier Ersatz-Stream (twitch-ads-main.js) ---------- */
  function setSwapMode() {
    chrome.storage.sync.get({ twitchSwap: true }, s => {
      void chrome.runtime.lastError;
      document.documentElement.setAttribute('data-bu-twitch-ads', on && s && s.twitchSwap !== false ? 'swap' : 'off');
    });
  }
  let swapNote = null, swapActive = false;
  if (isTwitch) document.addEventListener('bu-twitch-ad', e => {
    let d; try { d = JSON.parse(e.detail); } catch (err) { return; }
    if (d.type === 'swap') {
      if (!swapActive) { try { chrome.runtime.sendMessage({ cmd: 'stat:add', key: 'twitchSwaps', n: 1 }); } catch (err) {} }
      swapActive = true;
      showSwapNote('Werbung übersprungen – werbefreier Ersatz-Stream läuft' + (d.res ? ' (' + d.res.split('x')[1] + 'p)' : ''));
    } else { swapActive = false; if (swapNote) { swapNote.remove(); swapNote = null; } }
  });
  function showSwapNote(text) {
    const v = document.querySelector('.video-player video, [data-a-target="video-player"] video') || document.querySelector('video');
    const box = v && (v.closest('.video-player__container, .video-player, [data-a-target="video-player"]') || v.parentElement);
    if (!box) return;
    if (!swapNote) {
      swapNote = document.createElement('div');
      swapNote.style.cssText = 'position:absolute;z-index:3;left:12px;top:12px;padding:6px 10px;border-radius:8px;background:rgba(14,14,16,.85);color:#efeff1;' +
        'font:600 12px/1.2 Inter,"Segoe UI",Roboto,sans-serif;pointer-events:none;transition:opacity .4s';
    }
    if (swapNote.parentElement !== box) box.appendChild(swapNote);
    swapNote.textContent = text;
    swapNote.style.opacity = '1';
    clearTimeout(swapNote._t);
    swapNote._t = setTimeout(() => { if (swapNote) swapNote.style.opacity = '0'; }, 6000);
  }

  /* ---------- Twitch: Werbung ist in den Stream eingebaut -> stumm schalten und abdecken ---------- */
  let twTimer = null, twAd = null, twCover = null;
  function twitchAd() {
    const label = document.querySelector('[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"], [data-test-selector="ad-banner-default-text"]');
    const v = document.querySelector('.video-player video, [data-a-target="video-player"] video') || document.querySelector('video');
    if (label && v) {
      if (!twAd) {
        twAd = { video: v, muted: v.muted };
        try { chrome.runtime.sendMessage({ cmd: 'stat:add', key: 'twitchAds', n: 1 }); } catch (e) {}
      }
      v.muted = true;
      const box = v.closest('.video-player__container, .video-player, [data-a-target="video-player"]') || v.parentElement;
      if (!twCover) {
        twCover = document.createElement('div');
        twCover.style.cssText = 'position:absolute;inset:0;z-index:2;display:flex;flex-direction:column;gap:6px;align-items:center;justify-content:center;' +
          'background:#0e0e10;color:#efeff1;font:600 15px/1.3 Inter,"Segoe UI",Roboto,sans-serif;text-align:center;pointer-events:none';
      }
      if (twCover.parentElement !== box) { if (getComputedStyle(box).position === 'static') box.style.position = 'relative'; box.appendChild(twCover); }
      const cd = document.querySelector('[data-a-target="video-ad-countdown"]');
      twCover.textContent = '';
      const t1 = document.createElement('div'); t1.textContent = 'Werbung ausgeblendet und stumm';
      const t2 = document.createElement('small'); t2.style.cssText = 'font-weight:400;opacity:.7';
      t2.textContent = 'Browser Utils · der Stream geht gleich weiter' + (cd && cd.textContent.trim() ? ' (' + cd.textContent.trim() + ')' : '');
      twCover.append(t1, t2);
    } else if (twAd) twitchAdEnd();
  }
  function twitchAdEnd() {
    if (twCover) { twCover.remove(); }
    if (twAd) { try { twAd.video.muted = twAd.muted; } catch (e) {} twAd = null; }
  }

  check();
  // Schalter im Menü oder Ausnahmeliste geändert -> neu prüfen
  try {
    chrome.storage.onChanged.addListener((c, area) => { if ((area === 'sync' && (c.adblock || c.twitchSwap)) || (area === 'local' && c.adAllow)) check(); });
  } catch (e) {}
})();
