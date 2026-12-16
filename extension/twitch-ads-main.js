// Browser Utils – Twitch-Werbung durch werbefreien Ersatz-Stream ersetzen (experimentell).
// Läuft in der Seite selbst (world MAIN), weil der Twitch-Player seine Playlists in einem Web Worker lädt.
// Ablauf: Enthält die Playlist eingebaute Werbung, holt der Worker anonym (nur öffentliche Client-ID, keine
// Anmeldedaten des Nutzers) dieselbe Qualität über eine andere Player-Art (embed/popout) und gibt diese
// werbefreie Playlist an den Player weiter. Hat auch der Ersatz Werbung, bleibt alles wie es ist
// (dann schaltet adblock.js stumm und deckt ab).
// Ein-/Ausschalten: adblock.js setzt <html data-bu-twitch-ads="swap|off">.
(() => {
  if (window.__buTwitchAds) return;
  window.__buTwitchAds = true;

  /* ---------------- Code, der im Player-Worker läuft ---------------- */
  function workerPrelude() {
    const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
    const TYPES = ['embed', 'popout', 'autoplay'];
    const AD = /stitched-ad|X-TV-TWITCH-AD|twitch-ad-quartile|#EXTINF:[\d.]+,(?!live)[A-Za-z]/;
    const QUERY = 'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!) { ' +
      'streamPlaybackAccessToken(channelName: $login, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature __typename } ' +
      'videoPlaybackAccessToken(id: $vodID, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature __typename } }';
    const realFetch = self.fetch.bind(self);
    const variants = new Map();  // Medien-Playlist (ohne ?) -> { channel, usher, res, fps, bw }
    const backups = new Map();   // 'kanal|typ' -> { at, list }
    let swap = false, state = null;

    const post = d => { try { self.postMessage({ __buTwitch: d }); } catch (e) { /* egal */ } };
    const key = u => String(u).split('?')[0];

    function parseMaster(text, base) {
      const out = [], lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!l.startsWith('#EXT-X-STREAM-INF:')) continue;
        const next = (lines[i + 1] || '').trim();
        if (!next || next.startsWith('#')) continue;
        out.push({
          res: (/RESOLUTION=(\d+x\d+)/.exec(l) || [])[1] || '',
          fps: parseFloat((/FRAME-RATE=([\d.]+)/.exec(l) || [])[1] || '0'),
          bw: parseInt((/BANDWIDTH=(\d+)/.exec(l) || [])[1] || '0', 10),
          url: new URL(next, base).href
        });
      }
      return out;
    }
    function learnMaster(url, text) {
      const m = /\/hls\/([^/.?]+)\.m3u8/.exec(url);
      if (!m) return;
      const channel = decodeURIComponent(m[1]).toLowerCase();
      for (const v of parseMaster(text, url)) variants.set(key(v.url), { channel, usher: url, res: v.res, fps: v.fps, bw: v.bw });
    }

    async function backupList(info, type) {
      const k = info.channel + '|' + type, c = backups.get(k);
      if (c && Date.now() - c.at < 10 * 60e3) return c.list;
      const r = await realFetch('https://gql.twitch.tv/gql', {
        method: 'POST', headers: { 'Client-ID': CLIENT_ID },
        body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', query: QUERY, variables: { isLive: true, login: info.channel, isVod: false, vodID: '', playerType: type } })
      });
      const t = ((await r.json()).data || {}).streamPlaybackAccessToken;
      if (!t || !t.value) return null;
      const u = new URL(info.usher);
      u.searchParams.set('token', t.value);
      u.searchParams.set('sig', t.signature);
      u.searchParams.set('p', String(Math.floor(Math.random() * 1e7)));
      const m = await realFetch(u.href);
      if (!m.ok) return null;
      const list = parseMaster(await m.text(), u.href);
      backups.set(k, { at: Date.now(), list });
      return list;
    }
    const pick = (list, info) =>
      list.find(v => v.res === info.res && Math.round(v.fps) === Math.round(info.fps)) ||
      list.find(v => v.res === info.res) ||
      list.slice().sort((a, b) => Math.abs(a.bw - info.bw) - Math.abs(b.bw - info.bw))[0];

    async function replacement(info) {
      for (const type of TYPES) {
        try {
          const list = await backupList(info, type);
          if (!list || !list.length) continue;
          const v = pick(list, info);
          const r = await realFetch(v.url);
          if (!r.ok) { backups.delete(info.channel + '|' + type); continue; }
          const text = await r.text();
          if (!AD.test(text)) return { text, type, res: v.res };
        } catch (e) { /* nächste Player-Art probieren */ }
      }
      return null;
    }

    self.addEventListener('message', e => {
      const c = e.data && e.data.__buCfg;
      if (!c) return;
      e.stopImmediatePropagation(); // nicht an den Twitch-Player weiterreichen
      if ('swap' in c) swap = !!c.swap;
      if (c.master) learnMaster(c.master.url, c.master.text);
    });

    self.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
      if (!url || !/\.m3u8(\?|$)/.test(url)) return realFetch(input, init);
      const res = await realFetch(input, init);
      try {
        if (/usher\.ttvnw\.net\/api\/(v2\/)?channel\/hls\//.test(url)) {
          if (res.ok) learnMaster(url, await res.clone().text());
          return res;
        }
        const info = variants.get(key(url));
        if (!swap || !info || !res.ok) return res;
        const text = await res.clone().text();
        if (!AD.test(text)) {
          if (state) { state = null; post({ type: 'end' }); }
          return res;
        }
        const rep = await replacement(info);
        if (rep) {
          if (state !== 'swap') { state = 'swap'; post({ type: 'swap', playerType: rep.type, res: rep.res }); }
          return new Response(rep.text, { status: 200, statusText: 'OK', headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/vnd.apple.mpegurl' } });
        }
        if (state !== 'ad') { state = 'ad'; post({ type: 'ad' }); }
        return res;
      } catch (e) { return res; }
    };
  }

  /* ---------------- Seite: Worker des Players umhüllen ---------------- */
  const root = document.documentElement;
  const mode = () => root.getAttribute('data-bu-twitch-ads'); // 'swap' | 'off' | null (noch unbekannt)
  const PRELUDE = '(' + workerPrelude.toString() + ')();\n';
  const OrigWorker = window.Worker;
  const workers = new Set();

  function readBlob(url) {
    try {
      const x = new XMLHttpRequest();
      x.open('GET', url, false); // Blob-URL, lokal und sofort
      x.send();
      return x.status === 200 || x.status === 0 ? x.responseText : null;
    } catch (e) { return null; }
  }
  const cfg = () => ({ __buCfg: { swap: mode() === 'swap' } });

  class BuWorker extends OrigWorker {
    constructor(url, opts) {
      let use = url;
      const s = String(url instanceof URL ? url.href : url);
      if (mode() !== 'off' && s.startsWith('blob:')) {
        const text = readBlob(s);
        if (text) use = URL.createObjectURL(new Blob([PRELUDE + text], { type: 'text/javascript' }));
      }
      super(use, opts);
      if (use === url) return;
      workers.add(this);
      this.addEventListener('message', e => {
        const d = e.data && e.data.__buTwitch;
        if (!d) return;
        e.stopImmediatePropagation();
        document.dispatchEvent(new CustomEvent('bu-twitch-ad', { detail: JSON.stringify(d) }));
      });
      this.postMessage(cfg());
      for (const m of masters) this.postMessage({ __buCfg: { master: m } });
    }
  }
  try {
    Object.defineProperty(BuWorker, 'name', { value: 'Worker' });
    window.Worker = BuWorker;
  } catch (e) { /* egal */ }

  // Schalter geändert -> allen Workern Bescheid geben
  new MutationObserver(() => { for (const w of workers) w.postMessage(cfg()); })
    .observe(root, { attributes: true, attributeFilter: ['data-bu-twitch-ads'] });

  // Falls die Haupt-Playlist im Seiten-Thread geladen wird: an die Worker weiterreichen
  const masters = [];
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = realFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
      if (url && /usher\.ttvnw\.net\/api\/(v2\/)?channel\/hls\//.test(url)) {
        p.then(r => r.clone().text()).then(text => {
          const m = { url, text };
          masters.push(m);
          if (masters.length > 5) masters.shift();
          for (const w of workers) w.postMessage({ __buCfg: { master: m } });
        }).catch(() => {});
      }
    } catch (e) { /* egal */ }
    return p;
  };
})();
