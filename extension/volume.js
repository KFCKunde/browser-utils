// Volume Booster – Seitenmodus: leitet <video>/<audio> dieses Frames über einen Web-Audio-GainNode.
// Läuft in allen Frames. Elemente, die nicht sicher umgeleitet werden können
// (fremde Server ohne CORS, DRM), werden nicht angefasst – dann übernimmt der Tab-Capture-Modus.
(() => {
  if (window.__buVolumeLoaded) return;
  window.__buVolumeLoaded = true;

  let gain = 1;
  let ctx = null;
  let gainNode = null;
  const hooked = new WeakSet();

  function allMedia() {
    return [...document.querySelectorAll('video, audio')];
  }

  function hasAudio(el) {
    return !el.muted && el.readyState > 0 && (el.currentSrc || el.src || el.srcObject);
  }

  // Würde createMediaElementSource Ton liefern (statt Stille)?
  function canHook(el) {
    if (el.mediaKeys) return false;                 // DRM
    if (el.srcObject) return true;                  // MediaStream
    const src = el.currentSrc || el.src;
    if (!src) return false;
    if (/^(blob|data):/.test(src)) return true;     // MSE (YouTube, Twitch, …)
    if (el.crossOrigin != null) return true;        // CORS angefordert
    try { return new URL(src, location.href).origin === location.origin; } catch (e) { return false; }
  }

  async function ensureContext() {
    if (!ctx) {
      ctx = new AudioContext();
      gainNode = ctx.createGain();
      gainNode.connect(ctx.destination);
    }
    if (ctx.state !== 'running') {
      // Ohne vorherige Nutzer-Interaktion bleibt der Context pausiert -> nicht umleiten, sonst wäre es stumm.
      await Promise.race([ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 300))]);
    }
    return ctx.state === 'running';
  }

  function tryHook(el) {
    if (hooked.has(el)) return 'hooked';
    if (!canHook(el)) return 'blocked';
    try {
      ctx.createMediaElementSource(el).connect(gainNode);
      hooked.add(el);
      return 'hooked';
    } catch (e) {
      return 'blocked'; // z. B. Seite nutzt das Element schon selbst in Web Audio
    }
  }

  async function apply(newGain) {
    gain = newGain;
    let hookedCount = 0, blocked = 0;
    const media = allMedia();
    if (gain === 1 && !ctx) return { hooked: 0, blocked: 0, media: media.length };

    const running = await ensureContext();
    if (gainNode) gainNode.gain.setTargetAtTime(gain, ctx.currentTime, 0.02);
    for (const el of media) {
      if (hooked.has(el)) { hookedCount++; continue; }
      if (gain === 1) continue;
      if (!running) { if (hasAudio(el)) blocked++; continue; }
      const r = tryHook(el);
      if (r === 'hooked') hookedCount++;
      else if (hasAudio(el)) blocked++;
    }
    return { hooked: hookedCount, blocked, media: media.length, suspended: !running };
  }

  // Neue / später startende Medien (z. B. TikTok-Feed, Werbung) ebenfalls umleiten
  document.addEventListener('play', (e) => {
    const el = e.target;
    if (gain === 1 || !(el instanceof HTMLMediaElement) || hooked.has(el)) return;
    ensureContext().then(running => { if (running) tryHook(el); });
  }, true);

  // Nach Neuladen fehlt evtl. die Nutzer-Interaktion -> beim ersten Klick/Tastendruck nachholen
  const retry = () => { if (gain !== 1) apply(gain); };
  window.addEventListener('pointerdown', retry, true);
  window.addEventListener('keydown', retry, true);

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.cmd !== 'vol:apply') return;
    apply(msg.gain).then(report => {
      chrome.runtime.sendMessage({ cmd: 'vol:report', reqId: msg.reqId, report }).catch(() => {});
    });
  });

  // Beim Laden: gespeicherte Verstärkung für diesen Tab übernehmen
  chrome.runtime.sendMessage({ cmd: 'vol:get' }).then(res => {
    if (res && res.mode === 'page' && res.gain !== 1) apply(res.gain);
  }).catch(() => {});
})();
