// Browser Utils – Bot-Check: Auswertung (ohne DOM, auch in Node testbar).
// Ergebnis ist eine Verdachtsstufe 0–100 mit Begründungen – kein Beweis.
(function (root) {
  const MIN = 60000, DAY = 864e5;

  const KNOWN_BOTS = new Set(('nightbot streamelements moobot fossabot streamlabs wizebot sery_bot botrixoficial ' +
    'kofistreambot soundalerts tangiabot pokemoncommunitygame own3d blerp commanderroot streamstickers ' +
    'deepbot phantombot coebot vivbot ankhbot lolrankbot buttsbot frostytoolsdotcom songlistbot ' +
    'mixitupbot creatisbot stay_hydrated_bot slocool supibot pretzelrocks dixperbro').split(' '));

  // Typische Chatbot-Floskeln (meist von Erst-Chattern)
  const GENERIC = [
    /^(wow |so |very |really )?(nice|great|good|awesome|cool|amazing|beautiful|lovely|fun) (stream|content|gameplay|game|vibes?|music|play)( bro| man| dude| guys| mate| streamer)?$/,
    /^(i )?(love|like|enjoy) (the|your|this) (stream|content|vibes?|gameplay|channel)$/,
    /^keep (it )?up( the good work)?$/,
    /^(hello|hi|hey) (everyone|everybody|chat|guys|all|streamer)$/,
    /^first time (here|watching)$/
  ];

  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const median = arr => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const fmtN = n => Math.round(n).toLocaleString('de-DE');
  const pct = x => (x * 100 >= 10 ? Math.round(x * 100) : (x * 100).toFixed(1).replace('.', ',')) + ' %';

  function normalizeText(t) {
    return String(t || '').toLowerCase()
      .replace(/@\w+/g, '').replace(/https?:\/\/\S+/g, 'url')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  }

  // Erwartete Anzahl verschiedener Chatter in 30 Minuten bei V Zuschauern (vorsichtig niedrig angesetzt)
  function expectedChatters(V, minutes) {
    if (V <= 0) return 0;
    return V * 1.0 * Math.pow(V, -0.35) * Math.pow(clamp(minutes / 30, 0, 1), 0.6);
  }

  function isBotName(login) { return KNOWN_BOTS.has(login) || /bot$/.test(login) && login.length > 6 && /(stream|chat|song|mod|bot)bot$|_bot$/.test(login); }

  function analyze(s, now) {
    now = now || Date.now();
    const reasons = [], good = [], flagged = new Map();
    const flag = (login, why) => { const l = flagged.get(login) || []; if (!l.includes(why)) l.push(why); flagged.set(login, l); };

    const samples = (s.samples || []).slice(-900);
    const raids = s.raids || [];
    const users = s.users || {};
    const streamStart = s.streamStart || (samples[0] && samples[0].t) || now;
    const chatFrom = s.chatFrom || now;
    const chatMinutes = Math.max(0, (now - chatFrom) / MIN);
    const vNow = samples.length ? samples[samples.length - 1].v : 0;
    const vAll = samples.map(x => x.v);
    const stats = {
      viewers: vNow, peak: vAll.length ? Math.max(...vAll) : 0,
      avg: vAll.length ? vAll.reduce((a, b) => a + b, 0) / vAll.length : 0,
      chatMinutes, messages: s.messages || 0, followers: s.followers || null
    };

    // Chatter ohne bekannte Bots / Streamer
    const people = Object.entries(users).filter(([login, u]) => !u.bc && !isBotName(login));
    stats.chatters = people.length;

    /* ---------- 1. Chat-Beteiligung ---------- */
    if (chatMinutes >= 5 && samples.length >= 3) {
      const win = Math.min(30, chatMinutes);
      const since = now - win * MIN;
      const active = people.filter(([, u]) => u.last >= since).length;
      const V = median(samples.filter(x => x.t >= since).map(x => x.v)) || vNow;
      let exp = expectedChatters(V, win);
      const rs = s.room || {};
      let modeNote = '';
      if (rs.subsOnly) { exp *= 0.3; modeNote = ' (Chat nur für Abonnenten)'; }
      else if (rs.emoteOnly) { exp *= 0.5; modeNote = ' (nur Emotes erlaubt)'; }
      else if (rs.followersOnly > 60 * 24) { exp *= 0.8; modeNote = ' (Chat nur für langjährige Follower)'; }
      const ratio = exp > 0 ? active / exp : 1;
      stats.activeChatters = active;
      stats.chatRate = V ? active / V : 0;
      stats.chatRateExpected = V ? exp / V : 0;
      if (V >= 15) {
        const pts = Math.round(50 * clamp(Math.log(0.5 / Math.max(ratio, 1e-3)) / Math.log(8), 0, 1));
        if (pts > 0) {
          reasons.push({ id: 'chat', pts, text: `Nur ${fmtN(active)} Chatter in ${Math.round(win)} min bei ~${fmtN(V)} Zuschauern – erwartet wären mind. ~${fmtN(exp)}${modeNote}` });
        } else {
          good.push(`Chat-Beteiligung normal: ${fmtN(active)} Chatter bei ~${fmtN(V)} Zuschauern`);
        }
      }
    }

    /* ---------- 2. Sprünge ohne Raid ---------- */
    const jumps = [];
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1], b = samples[i];
      if (b.t - a.t > 3 * MIN) continue;
      if (b.t - streamStart < 10 * MIN) continue; // Anlaufphase
      const d = b.v - a.v;
      if (d > Math.max(30, 0.12 * a.v)) {
        const raid = raids.find(r => r.t >= a.t - 4 * MIN && r.t <= b.t + 1 * MIN && r.n >= 0.4 * d);
        if (!raid) jumps.push({ t: b.t, d, from: a.v, to: b.v, kind: 'up' });
      } else if (-d > Math.max(40, 0.25 * a.v)) {
        jumps.push({ t: b.t, d, from: a.v, to: b.v, kind: 'down' });
      }
    }
    stats.jumps = jumps;
    if (jumps.length) {
      const pts = Math.min(25, jumps.length * 10);
      const ups = jumps.filter(j => j.kind === 'up'), downs = jumps.filter(j => j.kind === 'down');
      const parts = [];
      if (ups.length) parts.push(`${ups.length}× plötzlich mehr Zuschauer ohne Raid (größter: +${fmtN(Math.max(...ups.map(j => j.d)))})`);
      if (downs.length) parts.push(`${downs.length}× plötzlicher Einbruch (größter: ${fmtN(Math.min(...downs.map(j => j.d)))})`);
      reasons.push({ id: 'jumps', pts, text: parts.join(', ') });
    } else if (samples.length >= 30) {
      good.push(raids.length ? 'Zuschauer-Sprünge passen zu Raids' : 'Keine unerklärten Zuschauer-Sprünge');
    }

    /* ---------- 3. Unnatürlich flache Zuschauerkurve ---------- */
    if (samples.length >= 45 && stats.avg >= 150) {
      let best = 0;
      for (let i = 0; i < samples.length; i++) {
        // Twitch aktualisiert die Zahl nur alle paar Minuten – gleiche Werte dazwischen sind Cache.
        // Flach zählt nur, wenn Twitch mehrfach neue Werte geliefert hat, die trotzdem kaum abweichen.
        let lo = Infinity, hi = -Infinity, changes = 0;
        for (let j = i; j < samples.length; j++) {
          lo = Math.min(lo, samples[j].v); hi = Math.max(hi, samples[j].v);
          if (hi - lo > Math.max(2, 0.003 * hi)) break;
          if (j > i && samples[j].v !== samples[j - 1].v) changes++;
          if (changes >= 4) best = Math.max(best, samples[j].t - samples[i].t);
        }
      }
      stats.plateauMin = best / MIN;
      if (best >= 15 * MIN) {
        reasons.push({ id: 'flat', pts: best >= 30 * MIN ? 15 : 10, text: `Zuschauerzahl ${Math.round(best / MIN)} min lang fast exakt gleich – echte Zuschauer schwanken` });
      }
    }

    /* ---------- 4. Konten-Alter & Erstellungs-Cluster ---------- */
    const aged = people.filter(([, u]) => u.c);
    stats.agedChatters = aged.length;
    if (aged.length >= 10) {
      const young30 = aged.filter(([, u]) => now - u.c < 30 * DAY);
      const young7 = aged.filter(([, u]) => now - u.c < 7 * DAY);
      stats.young30 = young30.length / aged.length;
      stats.young7 = young7.length / aged.length;
      young7.forEach(([l]) => flag(l, 'Konto < 7 Tage'));
      young30.forEach(([l, u]) => { if (now - u.c >= 7 * DAY) flag(l, 'Konto < 30 Tage'); });
      let pts = Math.round(20 * clamp((stats.young30 - 0.12) / 0.3, 0, 1));
      if (pts > 0) reasons.push({ id: 'young', pts, text: `${pct(stats.young30)} der Chatter-Konten sind jünger als 30 Tage (${young7.length} jünger als 7 Tage)` });
      else good.push(`Chatter-Konten überwiegend alt (${pct(stats.young30)} jünger als 30 Tage)`);

      // Viele Konten am selben Tag erstellt (3-Tage-Fenster)
      const sorted = aged.map(([l, u]) => [l, u.c]).sort((a, b) => a[1] - b[1]);
      let bestN = 0, bestI = 0;
      for (let i = 0, j = 0; i < sorted.length; i++) {
        while (sorted[i][1] - sorted[j][1] > 3 * DAY) j++;
        if (i - j + 1 > bestN) { bestN = i - j + 1; bestI = j; }
      }
      const share = bestN / aged.length;
      stats.cluster = { n: bestN, share, date: sorted.length ? sorted[bestI][1] : null };
      if (bestN >= 4 && share >= 0.1) {
        const cpts = share >= 0.25 ? 20 : 12;
        sorted.slice(bestI, bestI + bestN).forEach(([l]) => flag(l, 'Gleichzeitig erstellt'));
        const d = new Date(sorted[bestI][1]).toLocaleDateString('de-DE');
        reasons.push({ id: 'cluster', pts: cpts, text: `${bestN} Chatter-Konten wurden innerhalb von 3 Tagen erstellt (ab ${d}) – typisch für Bot-Netze` });
      }
    }

    /* ---------- 5. Gleiche Nachrichten von verschiedenen Konten ---------- */
    const texts = s.texts || [];
    const groups = new Map();
    for (const m of texts) {
      if (now - m.t > 15 * MIN) continue;
      const g = groups.get(m.x) || new Map();
      if (!g.has(m.u)) g.set(m.u, m.t);
      groups.set(m.x, g);
    }
    const dupUsers = new Set();
    let dupGroups = 0;
    for (const [x, g] of groups) {
      if (g.size < 3 || x.split(' ').length < 3) continue;
      // Nur Konten, die sonst kaum schreiben – Copypastas aktiver Zuschauer zählen nicht
      const quiet = [...g.keys()].filter(l => users[l] && users[l].n <= 2);
      if (quiet.length >= 3) { dupGroups++; quiet.forEach(l => { dupUsers.add(l); flag(l, 'Kopierte Nachricht'); }); }
    }
    if (dupUsers.size >= 3 && people.length) {
      const frac = dupUsers.size / people.length;
      const pts = Math.round(15 * clamp(frac / 0.15, 0.3, 1));
      reasons.push({ id: 'dup', pts, text: `${dupUsers.size} stille Konten schicken identische Nachrichten (${dupGroups} Gruppen)` });
    }

    // Floskeln von Erst-Chattern ("nice stream", "love your content" …)
    const firsts = people.filter(([, u]) => u.first);
    const genericFirst = firsts.filter(([, u]) => u.fx && GENERIC.some(re => re.test(u.fx)));
    genericFirst.forEach(([l]) => flag(l, 'Floskel als erste Nachricht'));
    stats.firstChatters = firsts.length;
    if (genericFirst.length >= 3 && genericFirst.length / Math.max(1, firsts.length) >= 0.25) {
      reasons.push({ id: 'generic', pts: genericFirst.length >= 8 ? 10 : 6, text: `${genericFirst.length} Erst-Chatter schreiben nur Floskeln wie „nice stream“` });
    }

    /* ---------- 6. Roboterhaft gleichmäßige Abstände ---------- */
    let robotic = 0;
    for (const [l, u] of people) {
      if (u.mod || !u.ts || u.ts.length < 6) continue;
      const iv = []; for (let i = 1; i < u.ts.length; i++) iv.push(u.ts[i] - u.ts[i - 1]);
      const mean = iv.reduce((a, b) => a + b, 0) / iv.length;
      const sd = Math.sqrt(iv.reduce((a, b) => a + (b - mean) ** 2, 0) / iv.length);
      if (mean > 5000 && sd / mean < 0.12) { robotic++; flag(l, 'Schreibt im Takt'); }
    }
    if (robotic) reasons.push({ id: 'timing', pts: Math.min(10, robotic * 5), text: `${robotic} Konto/Konten schreiben in exakt gleichen Abständen` });

    /* ---------- 7. Zuschauer im Verhältnis zu Followern ---------- */
    if (s.followers != null && stats.avg >= 50) {
      const r = stats.avg / Math.max(1, s.followers);
      stats.followerRatio = r;
      if (r > 0.25) reasons.push({ id: 'followers', pts: 10, text: `Ø ${fmtN(stats.avg)} Zuschauer bei nur ${fmtN(s.followers)} Followern (${pct(r)}) – ungewöhnlich hoch` });
      else if (r > 0.12) reasons.push({ id: 'followers', pts: 5, text: `Viele Zuschauer im Verhältnis zu den Followern (${pct(r)})` });
    }

    /* ---------- 8. Profile der Chatter ---------- */
    const loaded = people.filter(([, u]) => u.av != null);
    const P = stats.profile = {
      loaded: loaded.length,
      subs: people.filter(([, u]) => u.sub).length,
      prime: people.filter(([, u]) => u.prime).length,
      mods: people.filter(([, u]) => u.mod).length,
      vips: people.filter(([, u]) => u.vip).length,
      returning: people.filter(([, u]) => u.ret).length,
      streamers: loaded.filter(([, u]) => u.pa).length,
      defaultPic: loaded.filter(([, u]) => u.dp).length,
      noBio: loaded.filter(([, u]) => !u.bio).length,
      zeroFollowers: loaded.filter(([, u]) => !u.fo).length,
      empty: loaded.filter(([, u]) => u.dp && !u.bio && !u.fo).length,
      gone: people.filter(([, u]) => u.gone).length
    };
    if (loaded.length >= 15) {
      const share = P.empty / loaded.length;
      if (share > 0.3) reasons.push({ id: 'empty', pts: share > 0.5 ? 12 : 8, text: `${pct(share)} der Chatter-Konten sind leer (Standardbild, keine Bio, 0 Follower)` });
    }
    if (people.length >= 15 && P.subs / people.length >= 0.2) good.push(`${pct(P.subs / people.length)} der Chatter sind Abonnenten`);

    // Mehrere Chatbot-Merkmale gleichzeitig verstärken sich
    const chatSignals = reasons.filter(r => ['young', 'cluster', 'dup', 'generic', 'timing', 'empty'].includes(r.id)).length;
    if (chatSignals >= 2) reasons.push({ id: 'combo', pts: chatSignals >= 3 ? 15 : 8, text: 'Mehrere Chatbot-Merkmale treten gemeinsam auf' });

    // Gesamtwert + Zuverlässigkeit
    reasons.sort((a, b) => b.pts - a.pts);
    const score = clamp(reasons.reduce((a, r) => a + r.pts, 0), 0, 100);
    const confidence = clamp(0.6 * clamp(chatMinutes / 20, 0, 1) + 0.25 * clamp(aged.length / 25, 0, 1) + 0.15 * clamp(samples.length / 30, 0, 1), 0, 1);
    const level = score >= 70 ? 3 : score >= 45 ? 2 : score >= 20 ? 1 : 0;
    const LEVELS = ['Unauffällig', 'Leicht auffällig', 'Verdächtig', 'Stark verdächtig'];

    // Bewertung jedes einzelnen Kontos
    const accounts = {};
    for (const [login, u] of people) accounts[login] = scoreAccount(login, u, flagged.get(login), now);
    stats.suspiciousAccounts = Object.values(accounts).filter(a => a.score >= 50).length;
    const suspicious = Object.entries(accounts).filter(([, a]) => a.score >= 50)
      .map(([login, a]) => ({ login, score: a.score, why: a.reasons.filter(r => r.pts > 0).sort((x, y) => y.pts - x.pts).map(r => r.t), c: users[login].c, n: users[login].n }))
      .sort((a, b) => b.score - a.score).slice(0, 60);

    return { score, level, label: LEVELS[level], confidence, reasons, good, stats, suspicious, accounts };
  }

  // Bot-Wert eines einzelnen Kontos (0 = wirkt echt, 100 = sehr wahrscheinlich Bot)
  function scoreAccount(login, u, flags, now) {
    const r = [];
    const add = (pts, t) => r.push({ pts, t });
    if (u.c) {
      const d = (now - u.c) / DAY;
      if (d < 7) add(35, 'Konto jünger als 7 Tage');
      else if (d < 30) add(20, 'Konto jünger als 30 Tage');
      else if (d < 90) add(8, 'Konto jünger als 3 Monate');
      else if (d > 3 * 365) add(-10, 'Konto älter als 3 Jahre');
    } else if (u.gone) add(25, 'Konto inzwischen gesperrt oder gelöscht');
    if (u.av != null) {
      if (u.dp) add(12, 'Standard-Profilbild');
      if (!u.bio) add(4, 'Keine Bio');
      if (!u.fo) add(6, '0 Follower');
      else if (u.fo >= 100) add(-10, fmtN(u.fo) + ' Follower');
      if (u.pa === 'p') add(-40, 'Twitch-Partner');
      else if (u.pa === 'a') add(-20, 'Affiliate (streamt selbst)');
      else if (u.lb) add(-5, 'Hat schon selbst gestreamt');
    }
    for (const f of flags || []) {
      if (f === 'Gleichzeitig erstellt') add(20, 'Mit vielen anderen Chattern gleichzeitig erstellt');
      if (f === 'Kopierte Nachricht') add(15, 'Schickt dieselbe Nachricht wie andere stille Konten');
      if (f === 'Floskel als erste Nachricht') add(15, 'Erste Nachricht ist eine typische Bot-Floskel');
      if (f === 'Schreibt im Takt') add(20, 'Schreibt in exakt gleichen Abständen');
    }
    if (/^[a-z]+_?[a-z]*\d{4,}$/.test(login)) add(6, 'Name nach Schema Wort + Zahlen');
    if (u.n && u.col === '') add(3, 'Nie eine Namensfarbe gewählt');
    if (u.sm >= 2) add(-Math.min(30, 10 + u.sm), `Abonnent seit ${u.sm} Monaten`);
    else if (u.sub) add(-10, 'Abonnent');
    if (u.fd) add(-10, 'Founder');
    if (u.prime) add(-8, 'Prime Gaming');
    if (u.turbo) add(-10, 'Turbo');
    if (u.bits) add(-10, 'Hat Bits gespendet');
    if (u.gift) add(-10, 'Hat Abos verschenkt');
    if (u.mod) add(-50, 'Moderator');
    if (u.vip) add(-30, 'VIP');
    if (u.ret) add(-5, 'Wiederkehrender Chatter');
    return { score: clamp(r.reduce((a, x) => a + x.pts, 0), 0, 100), reasons: r };
  }

  const api = { analyze, scoreAccount, normalizeText, expectedChatters, isBotName, KNOWN_BOTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BUBot = api;
})(typeof self !== 'undefined' ? self : this);
