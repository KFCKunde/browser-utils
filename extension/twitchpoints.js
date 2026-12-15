// Browser Utils – Twitch: Kanalpunkte-Bonus automatisch einsammeln (klickt nur den Bonus-Knopf, den Twitch dir selbst anzeigt).
(() => {
  if (window.top !== window || !/(^|\.)twitch\.tv$/.test(location.hostname) || window.__buPoints) return;
  window.__buPoints = true;

  let on = true;
  let lastClick = 0;

  function findBonus() {
    const icon = document.querySelector('.community-points-summary .claimable-bonus__icon, [data-test-selector="community-points-summary"] .claimable-bonus__icon');
    if (icon) return icon.closest('button');
    return document.querySelector('.community-points-summary button[aria-label*="Bonus" i], [data-test-selector="community-points-summary"] button[aria-label*="Bonus" i]');
  }

  function tick() {
    if (!on || document.hidden && Date.now() - lastClick < 60000) return;
    const btn = findBonus();
    if (!btn || Date.now() - lastClick < 5000) return;
    lastClick = Date.now();
    btn.click();
    chrome.runtime.sendMessage({ cmd: 'stat:add', key: 'pointsClaimed', n: 1 }).catch(() => {});
  }

  chrome.storage.sync.get({ autoPoints: true }).then(s => { on = s.autoPoints; }).catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'sync' && c.autoPoints) on = c.autoPoints.newValue; });
  setInterval(tick, 3000);
})();
