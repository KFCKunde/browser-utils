// Browser Utils – Werbeblocker auf der Seite: leere Werbeflächen ausblenden, YouTube-Werbung überspringen.
// Die eigentliche Sperre der Werbe-Anfragen macht der Browser über rules/ads.json (declarativeNetRequest).
(() => {
  if (window.__buAdblock || !/^https?:/.test(location.protocol)) return;
  window.__buAdblock = true;

  const host = location.hostname;
  const isYT = /(^|\.)youtube\.com$/.test(host);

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

  let on = false, styleEl = null, timer = null;

  function apply() {
    if (on && !styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'bu-adblock';
      styleEl.textContent = [...GENERIC, ...(isYT ? YT : [])].join(',\n') + ' { display: none !important; }';
      (document.head || document.documentElement).appendChild(styleEl);
    } else if (!on && styleEl) { styleEl.remove(); styleEl = null; }
    if (isYT && window.top === window) {
      if (on && !timer) timer = setInterval(skipYouTubeAd, 250);
      else if (!on && timer) { clearInterval(timer); timer = null; }
    }
  }

  function check() {
    try {
      chrome.runtime.sendMessage({ cmd: 'ad:check' }, r => { void chrome.runtime.lastError; on = !!(r && r.on); apply(); });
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

  check();
  // Schalter im Menü oder Ausnahmeliste geändert -> neu prüfen
  try {
    chrome.storage.onChanged.addListener((c, area) => { if ((area === 'sync' && c.adblock) || (area === 'local' && c.adAllow)) check(); });
  } catch (e) {}
})();
