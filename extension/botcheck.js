// Browser Utils – Bot-Check für Twitch und Kick: sammelt Zuschauerzahlen + Chat und zeigt eine Verdachtsstufe.
(() => {
  const PLATFORM = /(^|\.)twitch\.tv$/.test(location.hostname) ? 'twitch' : /(^|\.)kick\.com$/.test(location.hostname) ? 'kick' : null;
  if (window.top !== window || !PLATFORM) return;
  const KICK = PLATFORM === 'kick';
  const PNAME = KICK ? 'Kick' : 'Twitch';
  const profileUrl = l => KICK ? 'https://kick.com/' + encodeURIComponent(l) : 'https://www.twitch.tv/' + encodeURIComponent(l);
  // Speicher-Schlüssel: Kick-Kanäle bekommen ein Präfix, damit sie sich nicht mit gleichnamigen Twitch-Kanälen mischen
  const skey = ch => (KICK ? 'kick:' : '') + ch;
  const chName = k => k.startsWith('kick:') ? k.slice(5) + ' (Kick)' : k;

  const CID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // öffentliche Client-ID der Twitch-Webseite
  const MIN = 60000, DAY = 864e5;
  const RESERVED = new Set(('directory videos settings search downloads jobs p store turbo subscriptions inventory wallet ' +
    'drops friends moderator u popout embed login signup prime bits following browse messages user team clip ' +
    'collections products redeem broadcast creatorcamp legal security privacy').split(' '));
  const KICK_RESERVED = new Set(('browse categories category following search dashboard settings subscriptions transactions ' +
    'terms-of-service privacy-policy community-guidelines dmca-policy copyright faq contact careers about video videos clips ' +
    'login signup popout kick-verified creator-dashboard affiliate support help').split(' '));

  let settings = BU.DEFAULTS;
  let channel = null;      // aktueller Kanal (login)
  let S = null;            // laufende Sitzung
  let history = [];        // frühere Streams dieses Kanals
  let live = false;
  let ws = null, wsTimer = null;
  let report = null;
  let known = {}, hop = {};          // Kontext für die Auswertung
  const ctx = () => ({ known, hop });
  const HOP_WINDOW = 6 * 3600e3;

  async function loadMemory(ch) {
    const k = 'bot:seen:' + skey(ch);
    const d = await chrome.storage.local.get([k, 'bot:global']);
    const seen = d[k] || {};
    known = {};
    for (const [sid, list] of Object.entries(seen)) if (!S || sid !== S.streamId) for (const l of list) known[l] = 1;
    hop = {};
    const now = Date.now();
    for (const [l, list] of Object.entries(d['bot:global'] || {})) {
      const others = list.filter(([c, t]) => c !== skey(ch) && now - t < HOP_WINDOW).map(([c]) => chName(c));
      if (others.length) hop[l] = [...new Set(others)];
    }
  }

  async function saveMemory() {
    if (!S || !channel) return;
    const now = Date.now();
    const active = Object.entries(S.users).sort((a, b) => b[1].n - a[1].n);
    const k = 'bot:seen:' + skey(channel);
    const d = await chrome.storage.local.get([k, 'bot:global']);
    // Stammchatter: die aktivsten 3000 Konten der letzten 10 Streams
    const seen = d[k] || {};
    seen[S.streamId] = active.slice(0, 3000).map(([l]) => l);
    const ids = Object.keys(seen);
    if (ids.length > 10) for (const id of ids.slice(0, ids.length - 10)) delete seen[id];
    // Kanal-Hopper: wer war in den letzten 6 h in welchen Kanälen aktiv
    const g = d['bot:global'] || {};
    for (const [l, u] of active) {
      if (now - u.last > HOP_WINDOW) continue;
      const list = (g[l] || []).filter(([c, t]) => c !== skey(channel) && now - t < HOP_WINDOW);
      list.push([skey(channel), u.last]);
      g[l] = list;
    }
    for (const [l, list] of Object.entries(g)) { const keep = list.filter(([, t]) => now - t < HOP_WINDOW); if (keep.length) g[l] = keep; else delete g[l]; }
    try { await chrome.storage.local.set({ [k]: seen, 'bot:global': g }); } catch (e) { /* Speicher voll */ }
    await loadMemory(channel);
  }
  let pollTimer = null, ageTimer = null, saveTimer = null;
  let panelOpen = false, panelTab = 'overview';

  /* ---------------- Twitch-Daten ---------------- */

  async function gql(query, variables) {
    const r = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Client-Id': CID, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ query, variables })
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (await r.json()).data;
  }

  const INFO_Q = `query($l:String!){user(login:$l){id displayName followers{totalCount} stream{id viewersCount createdAt title game{name}}}}`;
  const AGES_Q = `query($l:[String!]){users(logins:$l){login displayName createdAt updatedAt description profileImageURL(width:50) followers{totalCount} roles{isPartner isAffiliate} lastBroadcast{startedAt} videos{totalCount}}}`;

  function channelFromPath() {
    if (KICK) {
      const k = location.pathname.match(/^\/([a-zA-Z0-9_-]{2,30})\/?$/);
      const c = k && k[1].toLowerCase();
      return c && !KICK_RESERVED.has(c) ? c : null;
    }
    const m = location.pathname.match(/^\/([a-zA-Z0-9_]{3,25})\/?$/);
    if (!m) return null;
    const c = m[1].toLowerCase();
    return RESERVED.has(c) ? null : c;
  }

  /* ---------------- Kick-Daten (öffentliche Schnittstellen der Kick-Webseite) ---------------- */

  let kickId = null;
  const kts = v => { if (!v) return 0; const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z'); return Number.isFinite(t) ? t : 0; };
  async function kget(path) {
    const r = await fetch(path, { headers: { accept: 'application/json' }, credentials: 'include' });
    if (r.status === 404) return 404;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  // Liefert dieselbe Form wie die Twitch-Abfrage, damit der Rest gleich bleibt
  async function kickInfo(ch) {
    const j = await kget('/api/v2/channels/' + encodeURIComponent(ch));
    if (j === 404) return null;
    kickId = j.id;
    const ls = j.livestream, cr = j.chatroom || {};
    return {
      id: j.id,
      followers: { totalCount: Number(j.followers_count) || 0 },
      room: { followersOnly: cr.followers_mode ? (Number(cr.following_min_duration) || 0) : -1, subsOnly: !!cr.subscribers_mode,
        emoteOnly: !!cr.emotes_mode, slow: cr.slow_mode ? (Number(cr.message_interval) || 0) : 0 },
      stream: ls && ls.is_live !== false ? {
        id: 'k' + ls.id, viewersCount: Number(ls.viewer_count) || 0,
        createdAt: new Date(kts(ls.start_time) || kts(ls.created_at) || Date.now()).toISOString(),
        title: ls.session_title || '', game: ls.categories && ls.categories[0] ? { name: ls.categories[0].name } : null
      } : null
    };
  }

  // Konto-Details: Alter, Follow-Datum, Abo, Level, Follower, Bio
  let kBusy = false, kPause = 0;
  async function kickAges() {
    if (!S || kBusy || Date.now() < kPause) return;
    const todo = Object.entries(S.users).filter(([, u]) => u.c == null && !u.q && !u.gone).slice(0, 3);
    if (!todo.length) return;
    kBusy = true;
    const ch = channel;
    await Promise.all(todo.map(async ([l, u]) => {
      u.q = 1;
      try {
        const [a, b] = await Promise.all([
          kget(`/api/v2/channels/${encodeURIComponent(ch)}/users/${encodeURIComponent(u.un || l)}`),
          kget('/api/v2/channels/' + encodeURIComponent(l)).catch(() => null)
        ]);
        if (a === 404) { u.gone = 1; return; }
        u.c = kts(a.created_at) || null;
        u.fs = kts(a.following_since);
        if (a.subscribed_for > 0) { u.sub = 1; u.sm = Math.max(u.sm || 0, a.subscribed_for); }
        if (a.is_moderator) u.mod = 1;
        if (a.banned) u.banned = 1;
        u.av = a.profile_pic || '';
        u.dp = a.profile_pic ? 0 : 1;
        if (b && b !== 404) {
          u.fo = Number(b.followers_count) || 0;
          u.bio = ((b.user && b.user.bio) || '').slice(0, 160);
          u.pa = b.verified ? 'p' : b.is_affiliate ? 'a' : '';
          u.lb = b.livestream ? Date.now() : 0;
          const so = b.user || {};
          u.soc = ['instagram', 'twitter', 'youtube', 'discord', 'tiktok', 'facebook'].filter(k => so[k]).length;
        } else { u.fo = 0; u.bio = ''; }
      } catch (e) {
        delete u.q;             // später nochmal
        kPause = Date.now() + 20000; // Kick bremst – kurz warten
      }
    }));
    kBusy = false;
  }

  // Chat: die Kick-Seite stellt die letzten Nachrichten bereit – regelmäßig abholen, Doppelte überspringen
  let kTimer = null, kSeen = new Set();
  function openKickChat() {
    const ch = channel;
    kSeen = new Set();
    let firstRound = true;
    const tick = async () => {
      if (!live || channel !== ch || !S) return;
      let fresh = 0;
      try {
        if (kickId) {
          const j = await kget(`/api/v2/channels/${kickId}/messages`);
          const list = (j && j.data && j.data.messages) || [];
          const from = Math.max(S.chatFrom, S.saved || 0);
          for (const m of list.slice().reverse()) {
            if (kSeen.has(m.id)) continue;
            kSeen.add(m.id); fresh++;
            if (kts(m.created_at) >= from - 1000) onKickMessage(m);
          }
          if (kSeen.size > 4000) kSeen = new Set([...kSeen].slice(-1500));
        }
      } catch (e) { /* nächster Versuch */ }
      const overflow = !firstRound && fresh >= 25;
      if (overflow) S.sampled = 1; // sehr schneller Chat: nur Stichprobe
      firstRound = false;
      kTimer = setTimeout(tick, overflow ? 1200 : fresh > 10 ? 2000 : 3000);
    };
    tick();
  }

  function onKickMessage(m) {
    const sd = m.sender || {};
    const login = String(sd.slug || sd.username || '').toLowerCase();
    if (!login || !S) return;
    const id = sd.identity || {};
    const b = {};
    for (const x of id.badges || []) b[x.type] = x.count || 1;
    let lvl = 0;
    for (const x of id.badges_v2 || []) if (x.name === 'level' && x.metadata) lvl = Number(x.metadata.level) || 0;
    addMessage(login, String(m.content || '').replace(/\[emote:\d+:([^\]]*)\]/g, '$1'), kts(m.created_at) || Date.now(), {
      dn: sd.username && sd.username.toLowerCase() !== login ? sd.username : undefined, un: sd.username || undefined,
      mod: b.moderator, bc: b.broadcaster, vip: b.vip, sub: b.subscriber || b.founder, sm: b.subscriber, fd: b.founder,
      gift: b.sub_gifter, og: b.og, ver: b.verified, staff: b.staff, lvl, col: id.color || ''
    });
  }

  function domViewers() {
    if (KICK) return null;
    const el = document.querySelector('[data-a-target="animated-channel-viewers-count"]');
    if (!el) return null;
    const n = parseInt(el.textContent.replace(/\D/g, ''), 10);
    return Number.isFinite(n) ? n : null;
  }

  /* ---------------- Sitzung ---------------- */

  function newSession(info) {
    return {
      channel, streamId: info.stream.id, title: info.stream.title || '', game: info.stream.game ? info.stream.game.name : '',
      streamStart: Date.parse(info.stream.createdAt) || Date.now(), chatFrom: Date.now(), followers: info.followers ? info.followers.totalCount : null,
      platform: PLATFORM, samples: [], raids: [], users: {}, texts: [], mpm: [], messages: 0, bans: 0, room: {}, saved: 0
    };
  }

  async function start(ch) {
    channel = ch;
    const key = 'bot:' + skey(ch);
    const stored = (await chrome.storage.local.get(key))[key] || {};
    history = stored.history || [];
    await loadMemory(ch);
    const prev = stored.current;
    await poll(prev);
    pollTimer = setInterval(() => poll(), 20000);
    ageTimer = setInterval(KICK ? kickAges : lookupAges, KICK ? 1500 : 8000);
    saveTimer = setInterval(save, 30000);
  }

  function stop() {
    if (S) save();
    clearInterval(pollTimer); clearInterval(ageTimer); clearInterval(saveTimer);
    closeChat();
    channel = null; S = null; live = false; report = null; history = []; kickId = null;
    render();
  }

  async function poll(prev) {
    const ch = channel;
    let info;
    try { info = KICK ? await kickInfo(ch) : (await gql(INFO_Q, { l: ch })).user; } catch (e) { info = undefined; }
    if (ch !== channel) return;
    if (info === undefined) { // Schnittstelle nicht erreichbar -> Zahl von der Seite nehmen
      const v = domViewers();
      if (S && v != null) S.samples.push({ t: Date.now(), v });
      return update();
    }
    if (!info || !info.stream) {
      if (live && S) { save(); }
      live = false; closeChat(); S = null; report = null;
      return render();
    }
    if (!S || S.streamId !== info.stream.id) {
      if (S) save();
      if (prev && prev.streamId === info.stream.id) {
        S = prev;
        // Lücke seit dem letzten Besuch: Chat-Beteiligung ab jetzt neu messen
        if (Date.now() - (S.saved || 0) > 2 * MIN) S.chatFrom = Date.now();
      } else {
        S = newSession(info);
      }
      live = true;
      openChat();
      loadMemory(channel); // ohne den laufenden Stream als "früher" zu zählen
    }
    S.followers = info.followers ? info.followers.totalCount : S.followers;
    if (info.room) S.room = info.room;
    S.title = info.stream.title || S.title;
    S.game = info.stream.game ? info.stream.game.name : S.game;
    S.samples.push({ t: Date.now(), v: info.stream.viewersCount });
    if (S.followers != null) {
      S.fol = S.fol || [];
      const lastF = S.fol[S.fol.length - 1];
      if (!lastF || lastF[1] !== S.followers || Date.now() - lastF[0] > 5 * MIN) S.fol.push([Date.now(), S.followers]);
      if (S.fol.length > 1500) S.fol.splice(0, S.fol.length - 1500);
    }
    if (S.samples.length > 2000) S.samples.splice(0, S.samples.length - 2000);
    update();
  }

  async function lookupAges() {
    if (!S) return;
    const todo = [];
    for (const [l, u] of Object.entries(S.users)) {
      if (u.c == null && !u.q) { todo.push(l); u.q = 1; }
      if (todo.length >= 100) break;
    }
    if (!todo.length) return;
    try {
      const d = await gql(AGES_Q, { l: todo });
      for (const x of (d && d.users) || []) {
        const u = x && S.users[x.login];
        if (!u) continue;
        u.c = Date.parse(x.createdAt);
        u.dn = x.displayName !== x.login ? x.displayName : undefined;
        u.up = Date.parse(x.updatedAt) || undefined;
        u.bio = (x.description || '').slice(0, 160);
        u.av = x.profileImageURL || '';
        u.dp = /user-default-pictures/.test(u.av) ? 1 : 0;
        u.fo = x.followers ? x.followers.totalCount : 0;
        u.pa = x.roles && x.roles.isPartner ? 'p' : x.roles && x.roles.isAffiliate ? 'a' : '';
        u.lb = x.lastBroadcast && x.lastBroadcast.startedAt ? Date.parse(x.lastBroadcast.startedAt) : 0;
        u.vd = x.videos ? x.videos.totalCount : 0;
      }
      for (const l of todo) if (S.users[l] && S.users[l].c == null) S.users[l].gone = 1; // gesperrt/gelöscht
    } catch (e) {
      for (const l of todo) if (S.users[l]) delete S.users[l].q; // später nochmal
    }
  }

  async function save() {
    if (!S || !channel) return;
    S.saved = Date.now();
    // Größe begrenzen
    const entries = Object.entries(S.users);
    if (entries.length > 5000) {
      entries.sort((a, b) => a[1].last - b[1].last);
      for (const [l] of entries.slice(0, entries.length - 5000)) delete S.users[l];
    }
    saveMemory();
    const r = report || BUBot.analyze(S, Date.now(), ctx());
    const summary = {
      id: S.streamId, start: S.streamStart, game: S.game, title: S.title,
      avg: Math.round(r.stats.avg), peak: r.stats.peak, minutes: Math.round(r.stats.chatMinutes),
      chatters: r.stats.chatters, score: r.score, confidence: r.confidence, saved: S.saved
    };
    history = [summary, ...history.filter(h => h.id !== S.streamId)].sort((a, b) => b.start - a.start).slice(0, 30);
    try { await chrome.storage.local.set({ ['bot:' + skey(channel)]: { current: S, history } }); } catch (e) { /* Speicher voll */ }
  }

  /* ---------------- Chat (anonym, nur lesen) ---------------- */

  function parseTags(raw) {
    const tags = {};
    for (const p of raw.split(';')) {
      const i = p.indexOf('=');
      tags[p.slice(0, i)] = p.slice(i + 1).replace(/\\s/g, ' ');
    }
    return tags;
  }

  function openChat() {
    closeChat();
    if (KICK) return openKickChat();
    const ch = channel;
    ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send('NICK justinfan' + Math.floor(10000 + Math.random() * 80000));
      ws.send('JOIN #' + ch);
    };
    ws.onmessage = e => { for (const line of e.data.split('\r\n')) if (line) onLine(line); };
    ws.onclose = () => {
      ws = null;
      if (live && channel === ch) wsTimer = setTimeout(openChat, 5000);
    };
  }

  function closeChat() {
    clearTimeout(wsTimer); clearTimeout(kTimer);
    if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} ws = null; }
  }

  function onLine(line) {
    if (line.startsWith('PING')) { ws && ws.send('PONG :tmi.twitch.tv'); return; }
    if (!S) return;
    let tags = {}, rest = line;
    if (line[0] === '@') { const i = line.indexOf(' '); tags = parseTags(line.slice(1, i)); rest = line.slice(i + 1); }
    const m = rest.match(/^:(\w+)!\S+ PRIVMSG #\w+ :(.*)$/) ;
    const now = Date.now();
    if (m) {
      const badges = tags.badges || '';
      const months = (tags['badge-info'] || '').match(/(?:subscriber|founder)\/(\d+)/);
      addMessage(m[1], m[2], Date.now(), {
        first: tags['first-msg'] === '1', mod: /moderator\//.test(badges), bc: /broadcaster\//.test(badges), vip: /vip\//.test(badges),
        sub: tags.subscriber === '1', sm: months ? parseInt(months[1], 10) : 0, fd: /founder\//.test(badges), prime: /premium\//.test(badges),
        turbo: /turbo\//.test(badges), bits: /(^|,)bits\//.test(badges), gift: /sub-gift/.test(badges), ret: tags['returning-chatter'] === '1',
        col: tags.color || ''
      });
      return;
    }
    if (/ USERNOTICE #/.test(rest) && tags['msg-id'] === 'raid') {
      S.raids.push({ t: now, from: tags['msg-param-login'] || tags.login || '?', n: parseInt(tags['msg-param-viewerCount'], 10) || 0 });
      return;
    }
    if (/ ROOMSTATE #/.test(rest)) {
      if ('followers-only' in tags) S.room.followersOnly = parseInt(tags['followers-only'], 10);
      if ('subs-only' in tags) S.room.subsOnly = tags['subs-only'] === '1';
      if ('emote-only' in tags) S.room.emoteOnly = tags['emote-only'] === '1';
      if ('slow' in tags) S.room.slow = parseInt(tags.slow, 10);
      return;
    }
    if (/ CLEARCHAT #\w+ :\w+/.test(rest)) S.bans++;
  }

  function addMessage(login, text, now, f) {
    let u = S.users[login];
    if (!u) {
      u = S.users[login] = { n: 0, last: 0, ts: [], seen: now, msgs: [] };
      if (f.first) { u.first = 1; u.fx = BUBot.normalizeText(text).slice(0, 80); }
    }
    u.n++; u.last = Math.max(u.last, now); u.ts.push(now); if (u.ts.length > 12) u.ts.shift();
    for (const k of ['mod', 'bc', 'vip', 'sub', 'fd', 'prime', 'turbo', 'bits', 'gift', 'ret', 'og', 'ver', 'staff']) if (f[k]) u[k] = 1;
    if (f.sm) u.sm = Math.max(u.sm || 0, f.sm);
    if (f.lvl) u.lvl = f.lvl;
    if (f.dn) u.dn = f.dn;
    if (f.un) u.un = f.un;
    u.col = f.col || '';
    if (!u.msgs) u.msgs = [];
    u.msgs.push(text.slice(0, 200)); if (u.msgs.length > 5) u.msgs.shift();
    S.messages++;
    const x = BUBot.normalizeText(text);
    if (x.split(' ').length >= 3 && !text.startsWith('!')) {
      S.texts.push({ t: now, u: login, x: x.slice(0, 120) });
      while (S.texts.length && now - S.texts[0].t > 15 * MIN) S.texts.shift();
      if (S.texts.length > 4000) S.texts.splice(0, S.texts.length - 4000);
    }
    const minute = Math.floor(now / MIN) * MIN;
    const last = S.mpm[S.mpm.length - 1];
    if (last && last[0] === minute) last[1]++; else if (!last || last[0] < minute) S.mpm.push([minute, 1]);
    if (S.mpm.length > 600) S.mpm.shift();
  }

  /* ---------------- Auswertung ---------------- */

  let lastAnalyze = 0;
  function update(force) {
    if (!S) return render();
    const now = Date.now();
    if (!force && !panelOpen && now - lastAnalyze < 15000 && report) return render();
    lastAnalyze = now;
    report = BUBot.analyze(S, now, ctx());
    render();
  }
  setInterval(() => { if (panelOpen && S) update(true); }, 5000);

  /* ---------------- Oberfläche ---------------- */

  const COLORS = ['#34d399', '#fbbf24', '#fb923c', '#f87171'];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtN = n => n == null ? '–' : Math.round(n).toLocaleString('de-DE');
  const fmtPct = x => x == null ? '–' : (x * 100 >= 10 ? Math.round(x * 100) : (x * 100).toFixed(1).replace('.', ',')) + ' %';
  const clock = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const ageText = c => {
    if (!c) return '?';
    const d = (Date.now() - c) / DAY;
    if (d < 1) return 'heute';
    if (d < 60) return Math.floor(d) + ' T';
    if (d < 730) return Math.floor(d / 30) + ' Mon';
    return Math.floor(d / 365) + ' J';
  };

  const SHIELD = '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z"/></svg>';

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    svg { width: 14px; height: 14px; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; fill: none; flex: none; }
    .pill { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px 0 7px; margin-left: 10px; border-radius: 999px;
      background: #18181d; border: 1px solid #2a2a32; color: #f4f4f6; font: 600 12px/1 "Segoe UI", system-ui, sans-serif; cursor: pointer; white-space: nowrap; }
    .pill:hover { background: #202027; }
    .pill .dot { width: 8px; height: 8px; border-radius: 50%; }
    .pill.float { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 2147483646; box-shadow: 0 6px 20px rgba(0,0,0,.4); }
    .panel[hidden], [hidden] { display: none !important; }
    .panel { position: fixed; top: 64px; right: max(12px, min(360px, calc(100vw - 432px))); width: 420px; max-height: calc(100vh - 84px); display: flex; flex-direction: column;
      background: #0f0f12; color: #f4f4f6; border: 1px solid #2a2a32; border-radius: 14px; box-shadow: 0 18px 50px rgba(0,0,0,.55);
      font: 13px/1.4 "Segoe UI", system-ui, sans-serif; z-index: 2147483647; overflow: hidden; }
    .head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; cursor: move; user-select: none; border-bottom: 1px solid #2a2a32; }
    .head b { font-size: 14px; } .head .ch { color: #6b6b76; font-size: 12px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .x { background: none; border: 0; color: #a1a1ab; cursor: pointer; padding: 4px; border-radius: 6px; display: flex; }
    .x:hover { background: #202027; color: #fff; }
    .tabs { display: flex; gap: 4px; padding: 8px 14px 0; }
    .tabs button { flex: 1; background: none; border: 0; color: #a1a1ab; font: 600 12px "Segoe UI", system-ui, sans-serif; padding: 7px 0; border-radius: 8px; cursor: pointer; }
    .tabs button[aria-selected="true"] { background: rgba(118,118,245,.16); color: #9a9aff; }
    .body { overflow-y: auto; padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 10px; }
    .card { background: #18181d; border: 1px solid #2a2a32; border-radius: 12px; padding: 12px; }
    .score { display: flex; align-items: center; gap: 14px; }
    .ring { width: 74px; height: 74px; flex: none; position: relative; }
    .ring svg { width: 74px; height: 74px; transform: rotate(-90deg); }
    .ring span { position: absolute; inset: 0; display: grid; place-items: center; font: 700 22px "Segoe UI", system-ui, sans-serif; }
    .lvl { font-size: 16px; font-weight: 700; }
    .sub { color: #a1a1ab; font-size: 12px; }
    .conf { height: 5px; background: #2a2a32; border-radius: 3px; margin-top: 6px; overflow: hidden; }
    .conf i { display: block; height: 100%; background: #7676f5; }
    h3 { margin: 0 0 8px; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: #6b6b76; }
    .r { display: flex; gap: 8px; padding: 6px 0; border-top: 1px solid #24242b; font-size: 12.5px; }
    .r:first-of-type { border-top: 0; }
    .r .p { flex: none; min-width: 34px; text-align: center; font-weight: 700; font-size: 11.5px; border-radius: 6px; padding: 2px 0; height: fit-content; }
    .r.bad .p { background: rgba(248,113,113,.15); color: #f87171; }
    .r.ok .p { background: rgba(52,211,153,.13); color: #34d399; }
    .grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; }
    .k { background: #202027; border-radius: 9px; padding: 8px; }
    .k b { display: block; font-size: 15px; } .k small { color: #a1a1ab; font-size: 11px; }
    .chart svg { width: 100%; height: auto; display: block; stroke: none; }
    .legend { display: flex; gap: 12px; flex-wrap: wrap; color: #a1a1ab; font-size: 11px; margin-top: 6px; }
    .legend i { display: inline-block; width: 10px; height: 3px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
    .acc { display: flex; align-items: center; gap: 8px; padding: 5px 0; border-top: 1px solid #24242b; font-size: 12px; }
    .acc:first-of-type { border-top: 0; }
    .acc a { color: #9a9aff; text-decoration: none; font-weight: 600; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acc a:hover { text-decoration: underline; }
    .acc .age { color: #a1a1ab; width: 48px; text-align: right; flex: none; }
    .tag { font-size: 10.5px; background: #202027; color: #fbbf24; border-radius: 5px; padding: 1px 5px; white-space: nowrap; }
    .bars .row { display: grid; grid-template-columns: 70px 1fr 44px; gap: 8px; align-items: center; font-size: 12px; margin: 4px 0; }
    .bars .bar { height: 8px; background: #202027; border-radius: 4px; overflow: hidden; } .bars .bar i { display: block; height: 100%; background: #7676f5; }
    .bars .row.y .bar i { background: #f87171; }
    .hist { display: grid; grid-template-columns: 1fr auto auto; gap: 4px 10px; font-size: 12px; align-items: center; }
    .hist .badge { font-weight: 700; border-radius: 6px; padding: 1px 7px; text-align: center; }
    .btns { display: flex; gap: 8px; }
    .btn { flex: 1; background: #202027; border: 1px solid #2a2a32; color: #f4f4f6; border-radius: 9px; padding: 8px; font: 600 12px "Segoe UI", system-ui, sans-serif; cursor: pointer; }
    .btn:hover { background: #2a2a32; }
    .note { color: #6b6b76; font-size: 11.5px; }
    .stack { display: flex; height: 12px; border-radius: 6px; overflow: hidden; background: #202027; }
    .stack i { display: block; height: 100%; }
    .acc-tools { display: flex; flex-direction: column; gap: 8px; position: sticky; top: -12px; background: #0f0f12; padding: 2px 0 8px; z-index: 1; }
    .search { width: 100%; background: #18181d; border: 1px solid #2a2a32; border-radius: 9px; color: #f4f4f6; padding: 8px 10px; font: 13px "Segoe UI", system-ui, sans-serif; outline: none; }
    .search:focus { border-color: #7676f5; }
    .chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .chip { background: #18181d; border: 1px solid #2a2a32; color: #a1a1ab; border-radius: 999px; padding: 4px 9px; font: 600 11.5px "Segoe UI", system-ui, sans-serif; cursor: pointer; }
    .chip i { font-style: normal; color: #6b6b76; margin-left: 2px; }
    .chip[aria-pressed="true"] { background: rgba(118,118,245,.16); border-color: #7676f5; color: #9a9aff; }
    .sortrow { display: flex; align-items: center; gap: 8px; color: #6b6b76; font-size: 11.5px; }
    .sort { background: #18181d; border: 1px solid #2a2a32; color: #f4f4f6; border-radius: 7px; padding: 3px 6px; font: 12px "Segoe UI", system-ui, sans-serif; }
    .acc-count { flex: 1; text-align: right; }
    .mini { background: #202027; border: 1px solid #2a2a32; color: #a1a1ab; border-radius: 7px; padding: 3px 8px; font: 600 11px "Segoe UI", system-ui, sans-serif; cursor: pointer; }
    .arow { display: flex; align-items: center; gap: 9px; padding: 7px 6px; border-radius: 9px; cursor: pointer; }
    .arow:hover, .arow.open { background: #18181d; }
    .av { width: 28px; height: 28px; border-radius: 50%; background: #202027; flex: none; object-fit: cover; }
    .who { flex: 1; min-width: 0; }
    .who b { display: block; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .who small { display: block; color: #6b6b76; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .icons { display: flex; gap: 3px; flex: none; }
    .ic { font: 700 9.5px "Segoe UI", system-ui, sans-serif; border-radius: 4px; padding: 2px 4px; background: #202027; color: #a1a1ab; }
    .ic.mod { color: #34d399; } .ic.vip { color: #f472b6; } .ic.pa { color: #9a9aff; } .ic.sub { color: #c084fc; } .ic.pr { color: #60a5fa; } .ic.fi { color: #fbbf24; }
    .sc { flex: none; min-width: 32px; text-align: center; font-weight: 700; font-size: 12px; border-radius: 6px; padding: 2px 0; }
    .adet { background: #18181d; border: 1px solid #2a2a32; border-radius: 10px; padding: 10px 12px; margin: 2px 0 8px; }
    .dgrid { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; font-size: 12px; }
    .dgrid span { color: #6b6b76; } .dgrid b { font-weight: 600; }
    .dtags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
    .adet > .note { margin-top: 8px; }
    .dbio { margin-top: 8px; color: #a1a1ab; font-size: 12px; font-style: italic; }
    .msg { font-size: 12px; background: #0f0f12; border-radius: 7px; padding: 5px 8px; margin: 3px 0; word-break: break-word; }
    a.btn.link { display: block; text-align: center; text-decoration: none; margin-top: 10px; }
    .empty { color: #a1a1ab; text-align: center; padding: 18px 6px; }
  `;

  let host = null, pillEl = null, panelHost = null, panelEl = null, panelPos = null;

  function ensureHost() {
    if (!host) {
      host = document.createElement('bu-botcheck');
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>${CSS}</style><div class="pill" role="button" tabindex="0"></div>`;
      pillEl = root.querySelector('.pill');
      pillEl.addEventListener('click', e => { e.stopPropagation(); togglePanel(); });
    }
    // Das Fenster hängt direkt am Dokument – so liegt es über Chat, Player und allem anderen
    if (!panelHost) {
      panelHost = document.createElement('bu-botcheck-panel');
      panelHost.style.cssText = 'position:fixed;inset:0 auto auto 0;width:0;height:0;z-index:2147483647;';
      const root = panelHost.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>${CSS}</style><div class="panel" hidden></div>`;
      panelEl = root.querySelector('.panel');
      panelEl.addEventListener('click', onPanelClick);
      panelEl.addEventListener('input', onPanelInput);
      panelEl.addEventListener('change', onPanelInput);
      // Tasten nicht an Twitch weitergeben (sonst greifen Twitch-Kürzel beim Tippen in der Suche)
      for (const ev of ['keydown', 'keyup', 'keypress']) panelEl.addEventListener(ev, e => e.stopPropagation());
      panelEl.addEventListener('keydown', e => { if (e.key === 'Escape') togglePanel(false); });
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && panelOpen && !e.defaultPrevented) togglePanel(false); });
      makeDraggable();
    }
    if (!panelHost.isConnected) document.documentElement.appendChild(panelHost);
  }

  // Pill neben die Zuschauerzahl setzen (Twitch baut die Seite oft neu – deshalb laufend prüfen)
  function placeHost() {
    ensureHost();
    let anchor;
    if (KICK) {
      const fb = document.querySelector('[data-testid="follow-button"]');
      anchor = fb && fb.parentElement;
    } else {
      const vc = document.querySelector('[data-a-target="animated-channel-viewers-count"]');
      anchor = vc && (vc.closest('p') || vc).parentElement;
    }
    if (anchor) {
      if (host.parentElement !== anchor) anchor.appendChild(host);
      pillEl.classList.remove('float');
    } else {
      if (host.parentElement !== document.documentElement) document.documentElement.appendChild(host);
      pillEl.classList.add('float');
    }
  }

  function togglePanel(open) {
    panelOpen = open == null ? !panelOpen : open;
    if (panelOpen) update(true); else render();
  }

  /* ---------------- Zuschauerliste (nur wenn Twitch sie dir anzeigt, z. B. als Mod/Streamer) ---------------- */
  // Liest die Namen aus der offenen Zuschauerliste der Seite – es werden keine geschützten Schnittstellen abgefragt.
  const LIST_SEL = '.chat-viewers-list, [data-test-selector="chat-viewers-list"], [data-a-target="chat-viewers-list"], .chat-viewers__list, [class*="chat-viewers"], [class*="ViewerList"], [aria-label*="Chatters" i], [aria-label*="Zuschauer im Chat" i], [aria-label*="Users in Chat" i]';
  const NAME_RE = /^[A-Za-z0-9_]{3,25}$/;
  function scanViewerList() {
    if (!S || !live || KICK) return;
    const boxes = document.querySelectorAll(LIST_SEL);
    if (!boxes.length) return;
    const now = Date.now();
    const found = new Set();
    for (const box of boxes) {
      for (const el of box.querySelectorAll('button, [role="listitem"], [data-username]')) {
        const raw = (el.getAttribute('data-username') || el.textContent || '').trim();
        if (!NAME_RE.test(raw)) continue;
        found.add(raw.toLowerCase());
      }
    }
    if (!found.size) return;
    let added = 0;
    for (const l of found) {
      const u = S.users[l];
      if (u) { u.inList = 1; continue; }
      S.users[l] = { n: 0, last: 0, ts: [], seen: now, msgs: [], lurk: 1, inList: 1 };
      added++;
    }
    S.viewerList = { seen: Math.max((S.viewerList && S.viewerList.seen) || 0, found.size), total: Object.values(S.users).filter(u => u.inList).length, at: now };
    if (added) update(true);
  }
  setInterval(scanViewerList, 3000);

  function render() {
    const show = settings.botcheck && channel && live && S;
    if (!show) { if (host) host.remove(); if (panelHost) panelHost.remove(); return; }
    placeHost();
    const r = report;
    const col = r ? COLORS[r.level] : '#6b6b76';
    pillEl.innerHTML = `${SHIELD}<span>Bot-Check</span><span class="dot" style="background:${col}"></span><span>${r && r.confidence >= 0.35 ? r.score : '…'}</span>`;
    pillEl.title = r ? `${r.label} – ${r.score}/100 (Zuverlässigkeit ${Math.round(r.confidence * 100)} %)` : 'Sammelt Daten…';
    panelEl.hidden = !panelOpen;
    if (panelOpen) renderPanel();
  }

  function renderPanel() {
    const r = report;
    const st = r.stats;
    const col = COLORS[r.level];
    const C = 2 * Math.PI * 31;
    const scroll = panelEl.querySelector('.body') ? panelEl.querySelector('.body').scrollTop : 0;
    let body = '';
    if (panelTab === 'accounts') {
      if (renderedTab === 'accounts' && panelEl.querySelector('.acc-list')) { renderAccountList(); return; }
      body = accountsToolbar() + '<div class="acc-list"></div>';
    } else if (panelTab === 'overview') {
      const collecting = r.confidence < 0.35;
      body += `<div class="card score">
          <div class="ring"><svg viewBox="0 0 74 74"><circle cx="37" cy="37" r="31" stroke="#2a2a32" stroke-width="7" fill="none"/>
            <circle cx="37" cy="37" r="31" stroke="${col}" stroke-width="7" fill="none" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - r.score / 100)}"/></svg>
            <span style="color:${col}">${collecting ? '…' : r.score}</span></div>
          <div style="flex:1">
            <div class="lvl" style="color:${col}">${collecting ? 'Sammelt Daten…' : esc(r.label)}</div>
            <div class="sub">Beobachtet seit ${Math.round(st.chatMinutes)} min · ${fmtN(st.messages)} Nachrichten</div>
            <div class="sub" style="margin-top:4px">Zuverlässigkeit ${Math.round(r.confidence * 100)} %</div>
            <div class="conf"><i style="width:${Math.round(r.confidence * 100)}%"></i></div>
          </div>
        </div>`;
      body += `<div class="grid">
          <div class="k"><b>${fmtN(st.viewers)}</b><small>Zuschauer</small></div>
          <div class="k"><b>${fmtN(st.activeChatters != null ? st.activeChatters : st.chatters)}</b><small>Chatter (30 min)</small></div>
          <div class="k"><b>${fmtPct(st.chatRate)}</b><small>chatten (erw. ≥ ${fmtPct(st.chatRateExpected)})</small></div>
        </div>`;
      body += `<div class="card chart"><h3>Zuschauer &amp; Chat</h3>${chartSvg()}
          <div class="legend"><span><i style="background:#7676f5"></i>Zuschauer</span><span><i style="background:#3a3a46;height:8px"></i>Nachrichten/min</span>
          <span><i style="background:#c084fc"></i>Raid</span><span><i style="background:#f87171;width:6px;height:6px;border-radius:50%"></i>Sprung</span></div></div>`;
      body += `<div class="card"><h3>Begründung</h3>`;
      if (!r.reasons.length && !r.good.length) body += `<div class="note">Noch zu wenige Daten – ein paar Minuten zuschauen.</div>`;
      for (const x of r.reasons) body += `<div class="r bad"><span class="p">+${x.pts}</span><span>${esc(x.text)}</span></div>`;
      for (const g of r.good) body += `<div class="r ok"><span class="p">✓</span><span>${esc(g)}</span></div>`;
      body += `</div><div class="note">Hinweis: Das ist eine Einschätzung anhand öffentlicher Daten, kein Beweis. Lurker, eingebettete Streams oder Startseiten-Platzierung können die Werte verfälschen.</div>`;
    } else if (panelTab === 'chat') {
      const P = st.profile || {};
      const tot = Math.max(1, st.chatters), ld = Math.max(1, P.loaded || 0);
      body += `<div class="grid">
          <div class="k"><b>${fmtN(st.chatters)}</b><small>Chatter (angemeldet)</small></div>
          <div class="k"><b>${fmtPct((P.subs || 0) / tot)}</b><small>Abonnenten</small></div>
          <div class="k"><b>${fmtN(st.firstChatters)}</b><small>Erst-Chatter</small></div>
          <div class="k"><b>${fmtN(P.returning)}</b><small>Wiederkehrend</small></div>
          <div class="k"><b>${fmtN(P.prime)}</b><small>mit Prime</small></div>
          <div class="k"><b>${fmtN((P.mods || 0) + (P.vips || 0))}</b><small>Mods &amp; VIPs</small></div>
          <div class="k"><b>${fmtPct(st.young30)}</b><small>Konten &lt; 30 T</small></div>
          <div class="k"><b>${fmtPct((P.defaultPic || 0) / ld)}</b><small>Standard-Bild</small></div>
          <div class="k"><b>${fmtPct((P.zeroFollowers || 0) / ld)}</b><small>0 Follower</small></div>
          <div class="k"><b>${fmtPct((P.empty || 0) / ld)}</b><small>leere Konten</small></div>
          <div class="k"><b>${fmtN(P.streamers)}</b><small>Streamer</small></div>
          <div class="k"><b>${fmtN(S.bans)}</b><small>Bans/Timeouts</small></div>
          <div class="k"><b>${fmtN(st.lurkers || 0)}</b><small>stille Zuschauer</small></div>
          <div class="k"><b>${st.followRate != null ? (st.followRate >= 0 ? '+' : '') + fmtN(st.followRate) : '–'}</b><small>Follower / Stunde</small></div>
        </div>`;
      const fo = S.room.followersOnly;
      const vl = S.viewerList;
      body += `<div class="card"><h3>Zuschauerliste</h3>${vl
        ? `<div class="r"><span class="p" style="background:#202027">👁</span><span><b>${fmtN(vl.total)}</b> Konten aus der Zuschauerliste gelesen, davon <b>${fmtN(st.lurkers || 0)}</b> stille Zuschauer ohne Nachricht. Sie fließen in Alter, Bot-Wellen und Konten-Bewertung ein.</span></div>`
        : `<div class="note">${KICK ? 'Kick zeigt keine öffentliche Zuschauerliste – analysiert werden alle, die chatten.' : 'Öffne in Twitch die Zuschauerliste (Chat › Symbol „Community“). Twitch zeigt sie vollständig nur Mods und dem Streamer – sobald sie offen ist, liest der Bot-Check die Namen mit und prüft auch stille Zuschauer.'}</div>`}</div>`;
      body += `<div class="card"><h3>Angemeldet &amp; Follower</h3>
          <div class="r"><span class="p" style="background:#202027">👤</span><span><b>${fmtN(st.chatters)}</b> Zuschauer sind sicher angemeldet (sie haben gechattet). Wie viele der übrigen ${fmtN(Math.max(0, st.viewers - st.chatters))} Zuschauer angemeldet sind, verrät ${PNAME} nicht öffentlich.</span></div>
          <div class="r"><span class="p" style="background:#202027">♥</span><span>${fo >= 0
            ? `<b>Alle Chatter folgen dem Kanal</b> – der Chat ist nur für Follower${fo ? ` (seit mind. ${fo >= 1440 ? Math.round(fo / 1440) + ' Tag(en)' : fo + ' min'})` : ''}.`
            : KICK ? 'Kein Follower-Modus – wer folgt, steht unten.' : 'Ob einzelne Chatter folgen, zeigt Twitch nur Moderatoren – das kann keine Erweiterung öffentlich abfragen.'}</span></div>
          ${st.follow ? `<div class="r"><span class="p" style="background:#202027">✓</span><span><b>${fmtN(st.follow.following)}</b> von ${fmtN(st.follow.checked)} geprüften Chattern folgen dem Kanal (${fmtPct(st.follow.following / Math.max(1, st.follow.checked))}) · ${fmtN(st.follow.during)} erst während dieses Streams · ${fmtN(st.follow.atCreation)} seit Kontoerstellung</span></div>` : ''}
          <div class="r"><span class="p" style="background:#202027">★</span><span>Kanal hat <b>${fmtN(S.followers)}</b> Follower · ${st.followerRatio != null ? fmtPct(st.followerRatio) + ' davon schauen gerade' : ''}</span></div>
        </div>`;
      if (st.dist) {
        const D = st.dist, n = Math.max(1, D.real + D.unclear + D.bot);
        body += `<div class="card"><h3>Echt oder Bot? (${fmtN(n)} Konten einzeln bewertet)</h3>
          <div class="stack"><i style="width:${D.real / n * 100}%;background:#34d399"></i><i style="width:${D.unclear / n * 100}%;background:#fbbf24"></i><i style="width:${D.bot / n * 100}%;background:#f87171"></i></div>
          <div class="legend"><span><i style="background:#34d399"></i>wirkt echt ${fmtN(D.real)} (${fmtPct(D.real / n)})</span><span><i style="background:#fbbf24"></i>unklar ${fmtN(D.unclear)}</span><span><i style="background:#f87171"></i>wirkt wie Bot ${fmtN(D.bot)} (${fmtPct(D.bot / n)})</span></div>
          <div class="legend"><span>Stammchatter: <b>${fmtN(st.regulars)}</b></span><span>Kanal-Hopper: <b>${fmtN(st.hoppers)}</b></span><span>Selbe Stunde erstellt: <b>${fmtN(st.sameHour || 0)}</b></span></div>
        </div>`;
      }
      body += `<div class="card chart"><h3>Erstellungsmonate der Konten</h3>${creationSvg(st.creation)}</div>`;
      body += `<div class="card bars"><h3>Alter der Chatter-Konten</h3>${ageBars()}</div>`;
      body += `<div class="card"><h3>Verdächtigste Konten (${fmtN(st.suspiciousAccounts)})</h3>`;
      if (!r.suspicious.length) body += `<div class="note">Keine auffälligen Konten gefunden.</div>`;
      for (const a of r.suspicious.slice(0, 12)) {
        body += `<div class="acc"><a href="#" data-open="${esc(a.login)}">${esc(a.login)}</a>
          <span class="tag">${esc(a.why[0] || '')}${a.why.length > 1 ? ' +' + (a.why.length - 1) : ''}</span><span class="age" style="color:${scoreColor(a.score)}">${a.score}</span></div>`;
      }
      if (r.suspicious.length > 12) body += `<div class="note" style="margin-top:6px">Alle im Tab „Konten“ → Filter „Verdächtig“.</div>`;
      body += `</div>`;
      const room = [];
      if (S.room.subsOnly) room.push('nur Abonnenten');
      if (S.room.emoteOnly) room.push('nur Emotes');
      if (fo >= 0) room.push(fo ? `Follower ≥ ${fo} min` : 'nur Follower');
      if (S.room.slow) room.push(`Slow-Mode ${S.room.slow}s`);
      if (room.length) body += `<div class="note">Chat-Modus: ${esc(room.join(' · '))}</div>`;
    } else {
      body += `<div class="card"><h3>Frühere Streams von ${esc(channel)}</h3>`;
      if (!history.length) body += `<div class="note">Noch keine gespeicherten Streams.</div>`;
      else {
        body += `<div class="hist"><span class="note">Datum · Spiel</span><span class="note">Ø Zuschauer</span><span class="note">Wert</span>`;
        for (const h of history) {
          const lvl = h.score >= 70 ? 3 : h.score >= 45 ? 2 : h.score >= 20 ? 1 : 0;
          body += `<span>${new Date(h.start).toLocaleDateString('de-DE')} · ${esc(h.game || '–')}</span><span>${fmtN(h.avg)}</span>
            <span class="badge" style="background:${COLORS[lvl]}22;color:${COLORS[lvl]}" title="${h.minutes} min beobachtet">${h.score}</span>`;
        }
        body += `</div>`;
        const avgs = history.filter(h => h.minutes >= 20).map(h => h.avg);
        if (avgs.length >= 3) {
          const mean = avgs.reduce((a, b) => a + b, 0) / avgs.length;
          const sd = Math.sqrt(avgs.reduce((a, b) => a + (b - mean) ** 2, 0) / avgs.length);
          if (mean > 200 && sd / mean < 0.03) body += `<div class="note" style="color:#fbbf24;margin-top:8px">Auffällig: Ø-Zuschauer in allen Streams fast identisch (±${fmtPct(sd / mean)}).</div>`;
        }
      }
      body += `</div><div class="btns"><button class="btn" data-act="csv">Kurve als CSV</button><button class="btn" data-act="json">Alles als JSON</button><button class="btn" data-act="reset">Daten löschen</button></div>
        <div class="note">Daten werden nur gesammelt, solange der Stream in einem Tab offen ist, und bleiben lokal in deinem Browser.</div>`;
    }
    panelEl.innerHTML = `<div class="head"><span style="color:${col};display:flex">${SHIELD}</span><b>Bot-Check</b><span class="ch">${esc(channel)}${S.game ? ' · ' + esc(S.game) : ''}</span>
        <button class="x" data-act="close" title="Schließen"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="tabs">${[['overview', 'Übersicht'], ['accounts', 'Konten'], ['chat', 'Statistik'], ['history', 'Verlauf']].map(([k, l]) =>
        `<button data-tab="${k}" aria-selected="${panelTab === k}">${l}</button>`).join('')}</div>
      <div class="body">${body}</div>`;
    panelEl.querySelector('.body').scrollTop = scroll;
    renderedTab = panelTab;
    if (panelTab === 'accounts') renderAccountList();
    if (panelPos) Object.assign(panelEl.style, { left: panelPos.x + 'px', top: panelPos.y + 'px', right: 'auto' });
  }

  /* ---------- Konten-Tab ---------- */
  let renderedTab = null, accFilter = 'all', accSort = 'score', accQuery = '', accOpen = null;
  const scoreColor = sc => sc >= 70 ? COLORS[3] : sc >= 50 ? COLORS[2] : sc >= 25 ? COLORS[1] : COLORS[0];
  const FILTERS = [
    ['all', 'Alle', () => true],
    ['sus', 'Verdächtig', (u, a) => a.score >= 50],
    ['young', 'Neu < 30 T', u => u.c && Date.now() - u.c < 30 * DAY],
    ['empty', 'Leere Konten', u => u.av != null && BUBot.isEmpty(u, KICK)],
    ['subs', 'Abonnenten', u => u.sub],
    ['lurk', 'Stille Zuschauer', u => u.lurk && !u.n],
    ['first', 'Erst-Chatter', u => u.first],
    ['streamers', 'Streamer', u => u.pa],
    ['regular', 'Stammchatter', (u, a, l) => known[l]],
    ['hopper', 'Kanal-Hopper', (u, a, l) => (hop[l] || []).length >= 2],
    ['spike', 'Spitzen-Monat', (u, a) => a.reasons.some(r => /Spitzen-Monat|derselben Stunde/.test(r.t))]
  ];
  if (KICK) FILTERS.splice(5, 1,
    ['nofollow', 'Folgt nicht', u => u.av != null && !u.fs],
    ['newfollow', 'Neu gefolgt', u => u.fs && S && u.fs >= S.streamStart]);

  function accountRows() {
    const acc = report.accounts || {};
    return Object.entries(S.users)
      .filter(([l, u]) => acc[l])
      .map(([l, u]) => ({ l, u, a: acc[l] }));
  }

  function accountsToolbar() {
    const rows = accountRows();
    const chips = FILTERS.map(([k, label, fn]) => {
      const n = rows.filter(x => fn(x.u, x.a, x.l)).length;
      return `<button class="chip" data-filter="${k}" aria-pressed="${accFilter === k}">${label} <i>${fmtN(n)}</i></button>`;
    }).join('');
    return `<div class="acc-tools">
        <input class="search" type="search" placeholder="Konto suchen…" value="${esc(accQuery)}" spellcheck="false">
        <div class="chips">${chips}</div>
        <div class="sortrow"><span>Sortieren</span>
          <select class="sort">${[['score', 'Bot-Wert'], ['age', 'Neueste Konten'], ['msgs', 'Nachrichten'], ['fo', 'Follower'], ['recent', 'Zuletzt aktiv'], ['name', 'Name']]
            .map(([v, t]) => `<option value="${v}"${accSort === v ? ' selected' : ''}>${t}</option>`).join('')}</select>
          <span class="acc-count"></span><button class="mini" data-act="acccsv" title="Konten als CSV speichern">CSV</button></div>
      </div>`;
  }

  function renderAccountList() {
    const list = panelEl.querySelector('.acc-list');
    if (!list) return;
    // Zähler in den Filter-Chips aktualisieren
    const rows = accountRows();
    for (const [k, , fn] of FILTERS) {
      const c = panelEl.querySelector(`.chip[data-filter="${k}"] i`);
      if (c) c.textContent = fmtN(rows.filter(x => fn(x.u, x.a, x.l)).length);
    }
    const fn = (FILTERS.find(x => x[0] === accFilter) || FILTERS[0])[2];
    const q = accQuery.trim().toLowerCase();
    let shown = rows.filter(x => fn(x.u, x.a, x.l) && (!q || x.l.includes(q) || (x.u.dn || '').toLowerCase().includes(q)));
    const by = {
      score: (a, b) => b.a.score - a.a.score || b.u.n - a.u.n,
      age: (a, b) => (b.u.c || 0) - (a.u.c || 0),
      msgs: (a, b) => b.u.n - a.u.n,
      fo: (a, b) => (b.u.fo || 0) - (a.u.fo || 0),
      recent: (a, b) => b.u.last - a.u.last,
      name: (a, b) => a.l.localeCompare(b.l)
    }[accSort];
    shown.sort(by);
    panelEl.querySelector('.acc-count').textContent = `${fmtN(shown.length)} Konten`;
    const MAX = 200;
    let html = '';
    for (const { l, u, a } of shown.slice(0, MAX)) {
      const icons = [];
      if (u.mod) icons.push('<span class="ic mod" title="Moderator">MOD</span>');
      if (u.vip) icons.push('<span class="ic vip" title="VIP">VIP</span>');
      if (u.pa === 'p') icons.push('<span class="ic pa" title="Partner">✔</span>');
      if (u.sub) icons.push(`<span class="ic sub" title="Abonnent${u.sm ? ' seit ' + u.sm + ' Monaten' : ''}">${u.sm ? u.sm + 'M' : 'SUB'}</span>`);
      if (u.prime) icons.push('<span class="ic pr" title="Prime Gaming">P</span>');
      if (u.first) icons.push('<span class="ic fi" title="Erste Nachricht in diesem Kanal">NEU</span>');
      if (u.fs) icons.push(`<span class="ic fo" title="Folgt seit ${new Date(u.fs).toLocaleDateString('de-DE')}" style="color:#f472b6">♥</span>`);
      html += `<div class="arow${accOpen === l ? ' open' : ''}" data-acc="${esc(l)}">
          ${u.av ? `<img class="av" src="${esc(u.av)}" alt="" loading="lazy">` : '<span class="av"></span>'}
          <div class="who"><b>${esc(u.dn || l)}</b><small>${u.c ? ageText(u.c) + ' alt' : u.gone ? 'gesperrt/gelöscht' : '…'} · ${u.n ? fmtN(u.n) + ' Nachr.' : 'stiller Zuschauer'}${u.av != null ? ' · ' + fmtN(u.fo) + ' Follower' : ''}</small></div>
          <span class="icons">${icons.join('')}</span>
          <span class="sc" style="color:${scoreColor(a.score)};background:${scoreColor(a.score)}1f">${a.score}</span>
        </div>`;
      if (accOpen === l) html += accountDetails(l, u, a);
    }
    if (shown.length > MAX) html += `<div class="note" style="text-align:center;padding:8px">… und ${fmtN(shown.length - MAX)} weitere – Suche oder Filter benutzen</div>`;
    if (!shown.length) html = '<div class="empty">Keine Konten für diesen Filter.</div>';
    list.innerHTML = html;
  }

  function accountDetails(l, u, a) {
    const d = t => t ? new Date(t).toLocaleDateString('de-DE') : '–';
    const items = [
      ['Erstellt', u.c ? `${d(u.c)} (${ageText(u.c)})` : '–'],
      ...(KICK ? [
        ['Folgt seit', u.av == null ? '…' : u.fs ? `${d(u.fs)} (${ageText(u.fs)})${S && u.fs >= S.streamStart ? ' – während dieses Streams' : ''}` : 'folgt nicht'],
        ['Kick-Level', u.lvl ? String(u.lvl) : '–'],
        ['Verlinkte Profile', u.soc != null ? String(u.soc) : '…']
      ] : [['Profil geändert', d(u.up)]]),
      ['Follower', u.av != null ? fmtN(u.fo) : '…'],
      ['Status', u.pa === 'p' ? (KICK ? 'Verifiziert' : 'Partner') : u.pa === 'a' ? 'Affiliate' : 'Zuschauer'],
      ...(KICK ? [['Streamt gerade', u.lb ? 'ja' : 'nein']] : [['Letzter eigener Stream', u.lb ? d(u.lb) : 'nie'], ['Videos', u.av != null ? fmtN(u.vd) : '…']]),
      ['Abo', u.sub ? (u.sm ? `${u.sm} Monate` : 'ja') + (u.fd ? ' · Founder' : '') : 'nein'],
      ['Nachrichten', `${fmtN(u.n)} · zuerst ${u.seen ? clock(u.seen) : '–'}, zuletzt ${clock(u.last)}`],
      ['Namensfarbe', u.col ? `<span style="color:${esc(u.col)}">■</span> ${esc(u.col)}` : 'Standard'],
      ['Profilbild', u.av != null ? (u.dp ? 'Standard' : 'eigenes') : '…'],
      ['Im Chat', u.seen ? `${Math.max(1, Math.round((u.last - u.seen) / MIN))} min (seit ${clock(u.seen)})` : '–'],
      ['Stammchatter', known[l] ? 'ja – schon in früheren Streams' : 'nein'],
      ['Auch aktiv in', (hop[l] || []).length ? hop[l].map(c => esc(c)).join(', ') : '–']
    ];
    const badges = [u.banned && 'Gesperrt', u.staff && 'Kick-Team', u.ver && 'Verifiziert', u.og && 'OG', u.mod && 'Moderator', u.vip && 'VIP', u.prime && 'Prime', u.turbo && 'Turbo', u.bits && 'Bits', u.gift && 'Abo-Geschenke', u.ret && 'Wiederkehrend', u.first && 'Erst-Chatter'].filter(Boolean);
    const reasons = [...a.reasons].sort((x, y) => y.pts - x.pts);
    return `<div class="adet">
        <div class="dgrid">${items.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join('')}</div>
        ${badges.length ? `<div class="dtags">${badges.map(b => `<span class="tag">${b}</span>`).join('')}</div>` : ''}
        ${u.bio ? `<div class="dbio">„${esc(u.bio)}“</div>` : '<div class="note">Keine Bio</div>'}
        <h3 style="margin-top:10px">Bot-Wert ${a.score} – warum?</h3>
        ${reasons.length ? reasons.map(x => `<div class="r ${x.pts > 0 ? 'bad' : 'ok'}"><span class="p">${x.pts > 0 ? '+' : ''}${x.pts}</span><span>${esc(x.t)}</span></div>`).join('') : '<div class="note">Keine Auffälligkeiten.</div>'}
        ${u.msgs && u.msgs.length ? `<h3 style="margin-top:10px">Letzte Nachrichten</h3>${u.msgs.map(m => `<div class="msg">${esc(m)}</div>`).join('')}` : ''}
        <a class="btn link" href="${esc(profileUrl(l))}" target="_blank" rel="noopener">Profil auf ${PNAME} öffnen</a>
      </div>`;
  }

  function onPanelInput(e) {
    if (e.target.classList.contains('search')) { accQuery = e.target.value; renderAccountList(); }
    if (e.target.classList.contains('sort')) { accSort = e.target.value; renderAccountList(); }
  }

  function exportAccountsCsv() {
    const acc = report.accounts || {};
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = ['Konto;Bot-Wert;Erstellt;Folgt seit;Follower;Nachrichten;Abo-Monate;Erst-Chatter;Standard-Bild;Bio;Status;Gründe'];
    for (const [l, u] of Object.entries(S.users)) {
      const a = acc[l]; if (!a) continue;
      lines.push([l, a.score, u.c ? new Date(u.c).toISOString().slice(0, 10) : '', u.fs ? new Date(u.fs).toISOString().slice(0, 10) : '', u.fo ?? '', u.n, u.sm || (u.sub ? 1 : 0), u.first ? 'ja' : '', u.dp ? 'ja' : '',
        q(u.bio || ''), u.pa === 'p' ? 'Partner' : u.pa === 'a' ? 'Affiliate' : '', q(a.reasons.filter(r => r.pts > 0).map(r => r.t).join(', '))].join(';'));
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' }));
    a.download = `botcheck-konten-${PLATFORM}-${channel}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function chartSvg() {
    const W = 360, H = 130, P = { l: 34, r: 6, t: 8, b: 18 };
    const smp = S.samples;
    if (smp.length < 2) return `<div class="note" style="padding:20px 0;text-align:center">Kurve erscheint nach ein paar Messungen…</div>`;
    const t0 = smp[0].t, t1 = smp[smp.length - 1].t;
    const vs = smp.map(s => s.v);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    const pad = Math.max(5, (hi - lo) * 0.15); lo = Math.max(0, lo - pad); hi += pad;
    const X = t => P.l + (t - t0) / Math.max(1, t1 - t0) * (W - P.l - P.r);
    const Y = v => P.t + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - P.t - P.b);
    let out = `<svg viewBox="0 0 ${W} ${H}">`;
    // Nachrichten pro Minute als Balken
    const mpm = S.mpm.filter(m => m[0] >= t0 - MIN);
    const mMax = Math.max(1, ...mpm.map(m => m[1]));
    const bw = Math.max(1, (W - P.l - P.r) / Math.max(1, (t1 - t0) / MIN) - 1);
    for (const [t, n] of mpm) {
      const h = n / mMax * 34;
      out += `<rect x="${X(Math.max(t, t0)).toFixed(1)}" y="${(H - P.b - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="#3a3a46"/>`;
    }
    // Gitter
    for (const v of [lo, (lo + hi) / 2, hi]) {
      out += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="#24242b"/>`;
      out += `<text x="${P.l - 4}" y="${(Y(v) + 3).toFixed(1)}" fill="#6b6b76" font-size="9" text-anchor="end">${fmtN(v)}</text>`;
    }
    // Raids
    for (const r of S.raids) {
      if (r.t < t0) continue;
      out += `<line x1="${X(r.t).toFixed(1)}" x2="${X(r.t).toFixed(1)}" y1="${P.t}" y2="${H - P.b}" stroke="#c084fc" stroke-dasharray="3 3"><title>Raid von ${esc(r.from)} (${fmtN(r.n)})</title></line>`;
    }
    // Linie
    const pts = smp.map(s => `${X(s.t).toFixed(1)},${Y(s.v).toFixed(1)}`);
    out += `<polygon points="${P.l},${H - P.b} ${pts.join(' ')} ${X(t1).toFixed(1)},${H - P.b}" fill="rgba(118,118,245,.12)"/>`;
    out += `<polyline points="${pts.join(' ')}" fill="none" stroke="#7676f5" stroke-width="1.8" stroke-linejoin="round"/>`;
    for (const j of report.stats.jumps || []) {
      out += `<circle cx="${X(j.t).toFixed(1)}" cy="${Y(j.to).toFixed(1)}" r="3.5" fill="#f87171"><title>${j.d > 0 ? '+' : ''}${fmtN(j.d)} um ${clock(j.t)}</title></circle>`;
    }
    out += `<text x="${P.l}" y="${H - 4}" fill="#6b6b76" font-size="9">${clock(t0)}</text>`;
    out += `<text x="${W - P.r}" y="${H - 4}" fill="#6b6b76" font-size="9" text-anchor="end">${clock(t1)}</text>`;
    return out + '</svg>';
  }

  function creationSvg(c) {
    if (!c) return '<div class="note">Erscheint ab 30 Konten mit bekanntem Alter.</div>';
    const W = 380, H = 110, P = { l: 22, r: 4, t: 8, b: 16 };
    const ms = c.months, max = Math.max(c.limit, ...ms.map(x => x[1]));
    const bw = (W - P.l - P.r) / ms.length;
    const Y = v => P.t + (1 - v / max) * (H - P.t - P.b);
    let out = `<svg viewBox="0 0 ${W} ${H}">`;
    ms.forEach(([m, n], i) => {
      if (!n) return;
      const spike = n >= c.limit;
      out += `<rect x="${(P.l + i * bw).toFixed(1)}" y="${Y(n).toFixed(1)}" width="${Math.max(1, bw - 0.6).toFixed(1)}" height="${(H - P.b - Y(n)).toFixed(1)}" fill="${spike ? '#f87171' : '#7676f5'}"><title>${m % 12 + 1}/${Math.floor(m / 12)}: ${n} Konten</title></rect>`;
    });
    out += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(c.limit).toFixed(1)}" y2="${Y(c.limit).toFixed(1)}" stroke="#f87171" stroke-dasharray="3 3" opacity=".6"/>`;
    out += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(c.base).toFixed(1)}" y2="${Y(c.base).toFixed(1)}" stroke="#a1a1ab" stroke-dasharray="2 3" opacity=".5"/>`;
    out += `<text x="${P.l - 3}" y="${Y(max) + 7}" fill="#6b6b76" font-size="9" text-anchor="end">${max}</text>`;
    ms.forEach(([m], i) => { if (m % 12 === 0 && Math.floor(m / 12) % 2 === 0) out += `<text x="${(P.l + i * bw).toFixed(1)}" y="${H - 3}" fill="#6b6b76" font-size="9">${Math.floor(m / 12)}</text>`; });
    out += '</svg>';
    const txt = c.share >= 0.1
      ? `<div class="note" style="color:#f87171;margin-top:6px">Spitzen-Monate über der roten Linie: geschätzt <b>${fmtN(c.est)}</b> Bot-Konten (${fmtPct(c.share)}).</div>`
      : `<div class="note" style="margin-top:6px">Keine auffälligen Spitzen (unter 10 % gilt als normal). Graue Linie = typischer Monat, rote = Spitzen-Grenze.</div>`;
    return out + txt;
  }

  function ageBars() {
    const now = Date.now();
    const B = [['< 7 Tage', 7, 1], ['< 30 Tage', 30, 1], ['< 6 Monate', 182, 0], ['< 1 Jahr', 365, 0], ['< 3 Jahre', 1095, 0], ['älter', Infinity, 0]];
    const ages = Object.entries(S.users).filter(([l, u]) => u.c && !u.bc && !BUBot.isBotName(l)).map(([, u]) => (now - u.c) / DAY);
    if (!ages.length) return `<div class="note">Wird geladen…</div>`;
    let prev = 0, out = '';
    for (const [label, max, young] of B) {
      const n = ages.filter(a => a >= prev && a < max).length; prev = max;
      const share = n / ages.length;
      out += `<div class="row${young ? ' y' : ''}"><span>${label}</span><span class="bar"><i style="width:${(share * 100).toFixed(1)}%"></i></span><span>${fmtN(n)}</span></div>`;
    }
    return out;
  }

  function onPanelClick(e) {
    e.stopPropagation();
    if (e.target.closest('a.btn.link')) return; // Profil-Link normal öffnen
    const open = e.target.closest('[data-open]');
    if (open) { e.preventDefault(); accOpen = open.dataset.open; accFilter = 'all'; accQuery = ''; panelTab = 'accounts'; renderedTab = null; renderPanel(); return; }
    const chip = e.target.closest('[data-filter]');
    if (chip) { accFilter = chip.dataset.filter; for (const c of panelEl.querySelectorAll('.chip')) c.setAttribute('aria-pressed', String(c === chip)); renderAccountList(); return; }
    const row = e.target.closest('[data-acc]');
    if (row) { accOpen = accOpen === row.dataset.acc ? null : row.dataset.acc; renderAccountList(); return; }
    const t = e.target.closest('[data-tab],[data-act]');
    if (!t) return;
    if (t.dataset.tab) { panelTab = t.dataset.tab; renderedTab = null; renderPanel(); panelEl.querySelector('.body').scrollTop = 0; return; }
    const act = t.dataset.act;
    if (act === 'close') togglePanel(false);
    if (act === 'csv') exportCsv();
    if (act === 'json') {
      const a = document.createElement('a');
      const data = { channel, exported: new Date().toISOString(), report: { score: report.score, label: report.label, reasons: report.reasons, stats: report.stats }, session: S, history };
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
      a.download = `botcheck-${PLATFORM}-${channel}-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    if (act === 'acccsv') exportAccountsCsv();
    if (act === 'reset' && confirm(`Alle gespeicherten Bot-Check-Daten für ${channel} löschen?`)) {
      chrome.storage.local.remove('bot:' + skey(channel));
      history = [];
      const ch = channel; stop(); start(ch);
    }
  }

  function exportCsv() {
    const mpm = new Map(S.mpm);
    const lines = ['Zeit;Zuschauer;Nachrichten pro Minute'];
    for (const s of S.samples) lines.push(`${new Date(s.t).toISOString()};${s.v};${mpm.get(Math.floor(s.t / MIN) * MIN) || 0}`);
    lines.push('', 'Raids', 'Zeit;Von;Zuschauer');
    for (const r of S.raids) lines.push(`${new Date(r.t).toISOString()};${r.from};${r.n}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }));
    a.download = `botcheck-${channel}-${new Date(S.streamStart).toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function makeDraggable() {
    let drag = null;
    panelEl.addEventListener('pointerdown', e => {
      if (!e.target.closest('.head') || e.target.closest('button')) return;
      const r = panelEl.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      panelEl.setPointerCapture(e.pointerId);
    });
    panelEl.addEventListener('pointermove', e => {
      if (!drag) return;
      panelPos = { x: Math.max(0, Math.min(innerWidth - 120, e.clientX - drag.dx)), y: Math.max(0, Math.min(innerHeight - 60, e.clientY - drag.dy)) };
      Object.assign(panelEl.style, { left: panelPos.x + 'px', top: panelPos.y + 'px', right: 'auto' });
    });
    panelEl.addEventListener('pointerup', () => { drag = null; });
  }

  /* ---------------- Start / Navigation ---------------- */

  function check() {
    const ch = settings.botcheck ? channelFromPath() : null;
    if (ch !== channel) { stop(); if (ch) start(ch); }
    else if (S && live) placeHost(); // Twitch hat die Seite neu gebaut
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.cmd === 'bot:status') {
      sendResponse({ channel, live, score: report ? report.score : null, label: report ? report.label : null, level: report ? report.level : null,
        confidence: report ? report.confidence : 0, minutes: report ? report.stats.chatMinutes : 0, enabled: settings.botcheck });
    } else if (msg.cmd === 'bot:open') {
      if (S && live) togglePanel(true);
      sendResponse({ ok: !!(S && live) });
    }
  });

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'sync' && ch.botcheck) { settings = Object.assign({}, settings, { botcheck: ch.botcheck.newValue }); check(); render(); }
  });

  window.addEventListener('pagehide', () => { if (S) save(); });

  BU.getSettings().then(s => { settings = s; check(); setInterval(check, 1500); });
})();
