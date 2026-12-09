// Browser Utils – Twitch Bot-Check: sammelt Zuschauerzahlen + Chat und zeigt eine Verdachtsstufe.
(() => {
  if (window.top !== window || !/(^|\.)twitch\.tv$/.test(location.hostname)) return;

  const CID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // öffentliche Client-ID der Twitch-Webseite
  const MIN = 60000, DAY = 864e5;
  const RESERVED = new Set(('directory videos settings search downloads jobs p store turbo subscriptions inventory wallet ' +
    'drops friends moderator u popout embed login signup prime bits following browse messages user team clip ' +
    'collections products redeem broadcast creatorcamp legal security privacy').split(' '));

  let settings = BU.DEFAULTS;
  let channel = null;      // aktueller Kanal (login)
  let S = null;            // laufende Sitzung
  let history = [];        // frühere Streams dieses Kanals
  let live = false;
  let ws = null, wsTimer = null;
  let report = null;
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
  const AGES_Q = `query($l:[String!]){users(logins:$l){login createdAt}}`;

  function channelFromPath() {
    const m = location.pathname.match(/^\/([a-zA-Z0-9_]{3,25})\/?$/);
    if (!m) return null;
    const c = m[1].toLowerCase();
    return RESERVED.has(c) ? null : c;
  }

  function domViewers() {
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
      samples: [], raids: [], users: {}, texts: [], mpm: [], messages: 0, bans: 0, room: {}, saved: 0
    };
  }

  async function start(ch) {
    channel = ch;
    const key = 'bot:' + ch;
    const stored = (await chrome.storage.local.get(key))[key] || {};
    history = stored.history || [];
    const prev = stored.current;
    await poll(prev);
    pollTimer = setInterval(() => poll(), 20000);
    ageTimer = setInterval(lookupAges, 8000);
    saveTimer = setInterval(save, 30000);
  }

  function stop() {
    if (S) save();
    clearInterval(pollTimer); clearInterval(ageTimer); clearInterval(saveTimer);
    closeChat();
    channel = null; S = null; live = false; report = null; history = [];
    render();
  }

  async function poll(prev) {
    const ch = channel;
    let info;
    try { info = (await gql(INFO_Q, { l: ch })).user; } catch (e) { info = undefined; }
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
    }
    S.followers = info.followers ? info.followers.totalCount : S.followers;
    S.title = info.stream.title || S.title;
    S.game = info.stream.game ? info.stream.game.name : S.game;
    S.samples.push({ t: Date.now(), v: info.stream.viewersCount });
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
        if (x && S.users[x.login]) S.users[x.login].c = Date.parse(x.createdAt);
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
    const r = report || BUBot.analyze(S);
    const summary = {
      id: S.streamId, start: S.streamStart, game: S.game, title: S.title,
      avg: Math.round(r.stats.avg), peak: r.stats.peak, minutes: Math.round(r.stats.chatMinutes),
      chatters: r.stats.chatters, score: r.score, confidence: r.confidence, saved: S.saved
    };
    history = [summary, ...history.filter(h => h.id !== S.streamId)].sort((a, b) => b.start - a.start).slice(0, 30);
    try { await chrome.storage.local.set({ ['bot:' + channel]: { current: S, history } }); } catch (e) { /* Speicher voll */ }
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
    clearTimeout(wsTimer);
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
      const login = m[1], text = m[2];
      const badges = tags.badges || '';
      let u = S.users[login];
      if (!u) {
        u = S.users[login] = { n: 0, last: 0, ts: [] };
        if (tags['first-msg'] === '1') { u.first = 1; u.fx = BUBot.normalizeText(text).slice(0, 80); }
      }
      u.n++; u.last = now; u.ts.push(now); if (u.ts.length > 12) u.ts.shift();
      if (/moderator\//.test(badges)) u.mod = 1;
      if (/broadcaster\//.test(badges)) u.bc = 1;
      if (/vip\//.test(badges)) u.vip = 1;
      if (tags.subscriber === '1') u.sub = 1;
      S.messages++;
      const x = BUBot.normalizeText(text);
      if (x.split(' ').length >= 3 && !text.startsWith('!')) {
        S.texts.push({ t: now, u: login, x: x.slice(0, 120) });
        while (S.texts.length && now - S.texts[0].t > 15 * MIN) S.texts.shift();
        if (S.texts.length > 4000) S.texts.splice(0, S.texts.length - 4000);
      }
      const minute = Math.floor(now / MIN) * MIN;
      const last = S.mpm[S.mpm.length - 1];
      if (last && last[0] === minute) last[1]++; else S.mpm.push([minute, 1]);
      if (S.mpm.length > 600) S.mpm.shift();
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

  /* ---------------- Auswertung ---------------- */

  let lastAnalyze = 0;
  function update(force) {
    if (!S) return render();
    const now = Date.now();
    if (!force && !panelOpen && now - lastAnalyze < 15000 && report) return render();
    lastAnalyze = now;
    report = BUBot.analyze(S, now);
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
    .panel { position: fixed; top: 64px; right: max(12px, min(360px, calc(100vw - 402px))); width: 390px; max-height: calc(100vh - 84px); display: flex; flex-direction: column;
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
    .empty { color: #a1a1ab; text-align: center; padding: 18px 6px; }
  `;

  let host = null, root = null, pillEl = null, panelEl = null, panelPos = null;

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('bu-botcheck');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div class="pill" role="button" tabindex="0"></div><div class="panel" hidden></div>`;
    pillEl = root.querySelector('.pill');
    panelEl = root.querySelector('.panel');
    pillEl.addEventListener('click', e => { e.stopPropagation(); togglePanel(); });
    panelEl.addEventListener('click', onPanelClick);
    makeDraggable();
  }

  // Pill neben die Zuschauerzahl setzen (Twitch baut die Seite oft neu – deshalb laufend prüfen)
  function placeHost() {
    ensureHost();
    const vc = document.querySelector('[data-a-target="animated-channel-viewers-count"]');
    const anchor = vc && (vc.closest('p') || vc).parentElement;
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

  function render() {
    const show = settings.botcheck && channel && live && S;
    if (!show) { if (host) host.remove(); return; }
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
    if (panelTab === 'overview') {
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
      body += `<div class="grid">
          <div class="k"><b>${fmtN(st.chatters)}</b><small>Chatter gesamt</small></div>
          <div class="k"><b>${fmtN(st.firstChatters)}</b><small>Erst-Chatter</small></div>
          <div class="k"><b>${fmtN(S.bans)}</b><small>Bans/Timeouts</small></div>
          <div class="k"><b>${fmtPct(st.young30)}</b><small>Konten &lt; 30 T</small></div>
          <div class="k"><b>${fmtN(S.followers)}</b><small>Follower</small></div>
          <div class="k"><b>${st.chatMinutes > 1 ? fmtN(st.messages / st.chatMinutes) : '–'}</b><small>Nachr./min</small></div>
        </div>`;
      body += `<div class="card bars"><h3>Alter der Chatter-Konten</h3>${ageBars()}</div>`;
      body += `<div class="card"><h3>Auffällige Konten (${r.suspicious.length})</h3>`;
      if (!r.suspicious.length) body += `<div class="note">Keine auffälligen Konten gefunden.</div>`;
      for (const a of r.suspicious) {
        body += `<div class="acc"><a href="https://www.twitch.tv/${esc(a.login)}" target="_blank" rel="noopener">${esc(a.login)}</a>
          <span class="tag">${esc(a.why[0])}${a.why.length > 1 ? ' +' + (a.why.length - 1) : ''}</span><span class="age">${ageText(a.c)}</span></div>`;
      }
      body += `</div>`;
      const room = [];
      if (S.room.subsOnly) room.push('nur Abonnenten');
      if (S.room.emoteOnly) room.push('nur Emotes');
      if (S.room.followersOnly >= 0) room.push(S.room.followersOnly ? `Follower ≥ ${S.room.followersOnly} min` : 'nur Follower');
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
      body += `</div><div class="btns"><button class="btn" data-act="csv">Als CSV speichern</button><button class="btn" data-act="reset">Daten löschen</button></div>
        <div class="note">Daten werden nur gesammelt, solange der Stream in einem Tab offen ist, und bleiben lokal in deinem Browser.</div>`;
    }
    panelEl.innerHTML = `<div class="head"><span style="color:${col};display:flex">${SHIELD}</span><b>Bot-Check</b><span class="ch">${esc(channel)}${S.game ? ' · ' + esc(S.game) : ''}</span>
        <button class="x" data-act="close" title="Schließen"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="tabs">${[['overview', 'Übersicht'], ['chat', 'Chat & Konten'], ['history', 'Verlauf']].map(([k, l]) =>
        `<button data-tab="${k}" aria-selected="${panelTab === k}">${l}</button>`).join('')}</div>
      <div class="body">${body}</div>`;
    panelEl.querySelector('.body').scrollTop = scroll;
    if (panelPos) Object.assign(panelEl.style, { left: panelPos.x + 'px', top: panelPos.y + 'px', right: 'auto' });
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
    const t = e.target.closest('[data-tab],[data-act]');
    if (!t) return;
    if (t.dataset.tab) { panelTab = t.dataset.tab; renderPanel(); panelEl.querySelector('.body').scrollTop = 0; return; }
    const act = t.dataset.act;
    if (act === 'close') togglePanel(false);
    if (act === 'csv') exportCsv();
    if (act === 'reset' && confirm(`Alle gespeicherten Bot-Check-Daten für ${channel} löschen?`)) {
      chrome.storage.local.remove('bot:' + channel);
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
