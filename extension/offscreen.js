// Volume Booster – Capture-Modus: nimmt den Ton eines Tabs ab und spielt ihn verstärkt wieder ab.
const captures = new Map(); // tabId -> {stream, ctx, gainNode}

async function start(tabId, streamId, gain) {
  stop(tabId);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false
  });
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const src = ctx.createMediaStreamSource(stream);
  const gainNode = ctx.createGain();
  gainNode.gain.value = gain;
  src.connect(gainNode).connect(ctx.destination);
  captures.set(tabId, { stream, ctx, gainNode });
  // Capture endet (Tab geschlossen o. Ä.)
  stream.getAudioTracks()[0].addEventListener('ended', () => {
    stop(tabId);
    chrome.runtime.sendMessage({ cmd: 'vol:captureEnded', tabId }).catch(() => {});
  });
}

function setGain(tabId, gain) {
  const c = captures.get(tabId);
  if (!c) return false;
  c.gainNode.gain.setTargetAtTime(gain, c.ctx.currentTime, 0.02);
  return true;
}

function stop(tabId) {
  const c = captures.get(tabId);
  if (!c) return;
  c.stream.getTracks().forEach(t => t.stop());
  c.ctx.close().catch(() => {});
  captures.delete(tabId);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;
  (async () => {
    switch (msg.cmd) {
      case 'start': await start(msg.tabId, msg.streamId, msg.gain); return { ok: true };
      case 'gain': return { ok: setGain(msg.tabId, msg.gain) };
      case 'stop': stop(msg.tabId); return { ok: true, remaining: captures.size };
      case 'list': return { ok: true, tabs: [...captures.keys()] };
    }
  })().then(sendResponse, e => sendResponse({ ok: false, error: String(e && e.message || e) }));
  return true;
});
