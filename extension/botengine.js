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

  // ctx: { known: {login:1} aus früheren Streams, hop: {login:[andere Kanäle]} }
  function analyze(s, now, ctx) {
    now = now || Date.now();
    ctx = ctx || {};
    const reasons = [], good = [], flagged = new Map();
    const kick = s.platform === 'kick';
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
    // Stille Zuschauer aus der Zuschauerliste (n = 0) zählen nicht als Chatter
    stats.chatters = people.filter(([, u]) => u.n > 0).length;
    stats.lurkers = people.length - stats.chatters;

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
        if (pts > 0 && s.sampled) {
          good.push('Chat sehr schnell – nur eine Stichprobe der Nachrichten, die Chat-Beteiligung wird deshalb nicht gewertet');
        } else if (pts > 0) {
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
      const pts = Math.min(25, jumps.length * 10) / (kick ? 2 : 1);
      const ups = jumps.filter(j => j.kind === 'up'), downs = jumps.filter(j => j.kind === 'down');
      const parts = [];
      if (ups.length) parts.push(`${ups.length}× plötzlich mehr Zuschauer ohne Raid (größter: +${fmtN(Math.max(...ups.map(j => j.d)))})`);
      if (downs.length) parts.push(`${downs.length}× plötzlicher Einbruch (größter: ${fmtN(Math.min(...downs.map(j => j.d)))})`);
      reasons.push({ id: 'jumps', pts: Math.round(pts), text: parts.join(', ') + (kick ? ' – Kick meldet Hosts nicht, deshalb mit Vorsicht' : '') });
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
      // Konten mit Abo, Mod/VIP oder hohem Level sind nachweislich aktiv – sie zählen nicht als Bot-Netz
      const sorted = aged.filter(([, u]) => !trusted(u)).map(([l, u]) => [l, u.c]).sort((a, b) => a[1] - b[1]);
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

    /* ---------- 9. Erstellungsmonate: Spitzen wie bei Bot-Wellen ---------- */
    if (aged.length >= 30) {
      const ym = t => { const d = new Date(t); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
      const counts = new Map();
      for (const [, u] of aged) counts.set(ym(u.c), (counts.get(ym(u.c)) || 0) + 1);
      const first = Math.min(...counts.keys()), last = ym(now);
      const months = [];
      for (let m = first; m <= last; m++) months.push([m, counts.get(m) || 0]);
      // Grundlinie: typischer Monatswert (75. Perzentil aller Monate seit dem ersten Konto)
      const sorted = months.map(x => x[1]).sort((a, b) => a - b);
      const base = Math.max(1, sorted[Math.floor(sorted.length * 0.75)]);
      const limit = Math.max(4, Math.ceil(base * 3), Math.ceil(aged.length * 0.03));
      const spikes = months.filter(([, n]) => n >= limit).map(([m]) => m);
      const tCount = new Map();
      for (const [, u] of aged) if (trusted(u)) tCount.set(ym(u.c), (tCount.get(ym(u.c)) || 0) + 1);
      // geschätzte Bots: Überschuss über dem typischen Monat, aber ohne nachweislich aktive Konten
      const est = months.filter(([, n]) => n >= limit).reduce((a, [m, n]) => a + Math.max(0, Math.min(n - base, n - (tCount.get(m) || 0))), 0);
      const inSpikes = months.filter(([, n]) => n >= limit).reduce((a, [, n]) => a + n, 0);
      const trustedInSpikes = spikes.reduce((a, m) => a + (tCount.get(m) || 0), 0);
      stats.creation = { months, base, limit, spikes, est, share: est / aged.length };
      if (spikes.length) {
        const spikeSet = new Set(spikes);
        for (const [l, u] of aged) if (spikeSet.has(ym(u.c)) && !trusted(u)) flag(l, 'Spitzen-Monat');
      }
      // Wie bei anderen Tools: unter 10 % gilt als normales Rauschen
      if (stats.creation.share >= 0.1) {
        const fmtYm = m => `${String(m % 12 + 1).padStart(2, '0')}/${Math.floor(m / 12)}`;
        reasons.push({ id: 'spike', pts: Math.round(10 + 15 * clamp((stats.creation.share - 0.1) / 0.3, 0, 1)),
          text: `Ungewöhnlich viele Konten in ${spikes.slice(0, 3).map(fmtYm).join(', ')}${spikes.length > 3 ? ' …' : ''} erstellt – geschätzt ${fmtN(est)} Bot-Konten (${pct(stats.creation.share)})` });
      } else if (spikes.length && inSpikes && trustedInSpikes / inSpikes >= 0.5) {
        const fmtYm = m => `${String(m % 12 + 1).padStart(2, '0')}/${Math.floor(m / 12)}`;
        good.push(`Viele Konten aus ${spikes.slice(0, 2).map(fmtYm).join(', ')} haben ein Abo oder sind sehr aktiv – typisch für eine Fan-Welle (z. B. Plattformwechsel des Streamers), kein Bot-Hinweis`);
      } else if (aged.length >= 30) good.push('Erstellungsdaten der Konten gleichmäßig verteilt');

      // Mehrere Konten in derselben Stunde erstellt – praktisch nie Zufall
      const byHour = new Map();
      for (const [l, u] of aged) { if (trusted(u)) continue; const h = Math.floor(u.c / 3600e3); (byHour.get(h) || byHour.set(h, []).get(h)).push(l); }
      const need = aged.length > 1500 ? 4 : 3;
      let hourAccs = 0;
      for (const ls of byHour.values()) if (ls.length >= need) { hourAccs += ls.length; ls.forEach(l => flag(l, 'Selbe Stunde erstellt')); }
      stats.sameHour = hourAccs;
      if (hourAccs) reasons.push({ id: 'hour', pts: Math.min(20, 8 + hourAccs), text: `${hourAccs} Chatter-Konten wurden jeweils in derselben Stunde erstellt` });
    }

    /* ---------- 10. Stammchatter & Kanal-Hopper ---------- */
    const known = ctx.known || {}, hop = ctx.hop || {};
    stats.regulars = people.filter(([l]) => known[l]).length;
    if (people.length >= 15 && Object.keys(known).length >= 30) {
      const share = stats.regulars / people.length;
      if (share >= 0.3) good.push(`${pct(share)} der Chatter kennt der Bot-Check schon aus früheren Streams`);
    }
    stats.hoppers = people.filter(([l]) => (hop[l] || []).length >= 2).length;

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
      empty: loaded.filter(([, u]) => isEmpty(u, kick)).length,
      gone: people.filter(([, u]) => u.gone).length
    };
    if (loaded.length >= 15) {
      const share = P.empty / loaded.length;
      if (share > 0.3) reasons.push({ id: 'empty', pts: share > 0.5 ? 12 : 8, text: `${pct(share)} der Chatter-Konten sind leer (${kick ? 'Standardbild, 0 Follower, Level 1, kein Abo' : 'Standardbild, keine Bio, 0 Follower'})` });
    }
    if (people.length >= 15 && P.subs / people.length >= 0.2) good.push(`${pct(P.subs / people.length)} der Chatter sind Abonnenten`);

    /* ---------- 12. Follow-Bots: sprunghaft neue Follower ---------- */
    const fol = (s.fol || []).slice(-600);
    if (fol.length >= 2) {
      stats.followGain = fol[fol.length - 1][1] - fol[0][1];
      const hours = (fol[fol.length - 1][0] - fol[0][0]) / 3600e3;
      stats.followRate = hours > 0.05 ? stats.followGain / hours : null;
      const rates = [];
      for (let i = 1; i < fol.length; i++) {
        const dt = (fol[i][0] - fol[i - 1][0]) / MIN;
        if (dt > 0 && dt <= 3) rates.push(Math.max(0, fol[i][1] - fol[i - 1][1]) / dt);
      }
      const typical = median(rates) || 0;
      const spikes = [];
      for (let i = 1; i < fol.length; i++) {
        const dt = (fol[i][0] - fol[i - 1][0]) / MIN;
        if (dt <= 0 || dt > 3) continue;
        const d = fol[i][1] - fol[i - 1][1];
        const raid = raids.some(r => r.t >= fol[i - 1][0] - 4 * MIN && r.t <= fol[i][0] + MIN);
        if (!raid && d >= Math.max(40, typical * dt * 8 + 25)) spikes.push({ t: fol[i][0], d, dt });
      }
      stats.followSpikes = spikes;
      if (spikes.length) {
        const big = spikes.reduce((a, b) => b.d > a.d ? b : a);
        reasons.push({ id: 'followbots', pts: Math.min(20, 10 * spikes.length), text: `${spikes.length}× sprunghaft viele neue Follower ohne Raid (größter: +${fmtN(big.d)} in ${Math.max(1, Math.round(big.dt))} min) – typisch für Follow-Bots` });
      } else if (fol.length >= 30) good.push('Follower wachsen gleichmäßig');
    }

    /* ---------- 11. Follows (nur Kick zeigt sie öffentlich) ---------- */
    if (kick) {
      const fl = loaded.filter(([, u]) => u.fs !== undefined);
      const F = stats.follow = {
        checked: fl.length,
        following: fl.filter(([, u]) => u.fs).length,
        during: fl.filter(([, u]) => u.fs && u.fs >= streamStart).length,
        atCreation: fl.filter(([, u]) => u.fs && u.c && Math.abs(u.fs - u.c) < DAY && !trusted(u)).length
      };
      for (const [l, u] of fl) if (u.fs && u.c && Math.abs(u.fs - u.c) < DAY && !trusted(u)) flag(l, 'Folgt seit Kontoerstellung');
      if (F.checked >= 20) {
        const sc = F.atCreation / F.checked;
        if (sc >= 0.1) reasons.push({ id: 'follow', pts: Math.round(8 + 12 * clamp((sc - 0.1) / 0.3, 0, 1)), text: `${pct(sc)} der Chatter folgen seit dem Tag ihrer Kontoerstellung – typisch für Follow-Bots` });
        const fr = F.following / F.checked;
        if (fr >= 0.6 && sc < 0.1) good.push(`${pct(fr)} der Chatter folgen dem Kanal`);
      }
    }

    // Mehrere Chatbot-Merkmale gleichzeitig verstärken sich
    const chatSignals = reasons.filter(r => ['young', 'cluster', 'dup', 'generic', 'timing', 'empty', 'spike', 'hour', 'follow', 'followbots'].includes(r.id)).length;
    if (chatSignals >= 2) reasons.push({ id: 'combo', pts: chatSignals >= 3 ? 15 : 8, text: 'Mehrere Chatbot-Merkmale treten gemeinsam auf' });

    // Gesamtwert + Zuverlässigkeit
    reasons.sort((a, b) => b.pts - a.pts);
    let score = clamp(reasons.reduce((a, r) => a + r.pts, 0), 0, 100);
    const confidence = clamp(0.6 * clamp(chatMinutes / 20, 0, 1) + 0.25 * clamp(aged.length / 25, 0, 1) + 0.15 * clamp(samples.length / 30, 0, 1), 0, 1);
    let level;
    const LEVELS = ['Unauffällig', 'Leicht auffällig', 'Verdächtig', 'Stark verdächtig'];

    // Bewertung jedes einzelnen Kontos
    const accounts = {};
    for (const [login, u] of people) accounts[login] = scoreAccount(login, u, flagged.get(login), now, { known: known[login], hop: hop[login], kick, streamStart });
    stats.suspiciousAccounts = Object.values(accounts).filter(a => a.score >= 50).length;
    const vals = Object.values(accounts);
    stats.dist = { real: vals.filter(a => a.score < 25).length, unclear: vals.filter(a => a.score >= 25 && a.score < 60).length, bot: vals.filter(a => a.score >= 60).length };
    if (vals.length >= 20) {
      const bs = stats.dist.bot / vals.length;
      if (bs >= 0.15) reasons.push({ id: 'botshare', pts: Math.round(10 + 15 * clamp((bs - 0.15) / 0.35, 0, 1)), text: `${pct(bs)} der Chat-Konten wirken einzeln betrachtet wie Bots` });
      score = clamp(reasons.reduce((a, r) => a + r.pts, 0), 0, 100);
    }
    const suspicious = Object.entries(accounts).filter(([, a]) => a.score >= 50)
      .map(([login, a]) => ({ login, score: a.score, why: a.reasons.filter(r => r.pts > 0).sort((x, y) => y.pts - x.pts).map(r => r.t), c: users[login].c, n: users[login].n }))
      .sort((a, b) => b.score - a.score).slice(0, 60);

    reasons.sort((a, b) => b.pts - a.pts);
    level = score >= 70 ? 3 : score >= 45 ? 2 : score >= 20 ? 1 : 0;
    return { score, level, label: LEVELS[level], confidence, reasons, good, stats, suspicious, accounts };
  }

  // Bot-Wert eines einzelnen Kontos (0 = wirkt echt, 100 = sehr wahrscheinlich Bot)
  function trusted(u) {
    return !!(u.sub || u.sm || u.mod || u.vip || u.fd || u.gift || u.bits || u.pa || u.staff || (u.lvl || 0) >= 10);
  }

  function isEmpty(u, kick) {
    return kick ? u.dp && !u.fo && (u.lvl || 0) <= 1 && !u.sub : u.dp && !u.bio && !u.fo;
  }

  function scoreAccount(login, u, flags, now, extra) {
    extra = extra || {};
    const r = [];
    const add = (pts, t) => r.push({ pts, t });
    if (u.c) {
      const d = (now - u.c) / DAY;
      const k = trusted(u) ? 0.5 : 1; // neues Konto mit Abo o. Ä. ist meist ein echter Neuzugang
      if (d < 7) add(Math.round(35 * k), 'Konto jünger als 7 Tage');
      else if (d < 30) add(Math.round(20 * k), 'Konto jünger als 30 Tage');
      else if (d < 90) add(Math.round(8 * k), 'Konto jünger als 3 Monate');
      else if (d > 3 * 365) add(-10, 'Konto älter als 3 Jahre');
    } else if (u.gone) add(25, 'Konto inzwischen gesperrt oder gelöscht');
    if (u.av != null) {
      // Auf Kick haben auch echte Zuschauer meist kein Bild und keine Bio – deshalb schwächer gewichten
      if (u.dp) add(extra.kick ? 6 : 12, 'Standard-Profilbild');
      if (!u.bio && !extra.kick) add(4, 'Keine Bio');
      if (!u.fo) add(extra.kick ? 2 : 6, '0 Follower');
      else if (u.fo >= 100) add(-10, fmtN(u.fo) + ' Follower');
      if (u.pa === 'p') add(-40, extra.kick ? 'Verifizierter Kick-Kanal' : 'Twitch-Partner');
      else if (u.pa === 'a') add(-20, 'Affiliate (streamt selbst)');
      else if (u.lb) add(-5, 'Hat schon selbst gestreamt');
    }
    for (const f of flags || []) {
      if (f === 'Gleichzeitig erstellt') add(20, 'Mit vielen anderen Chattern gleichzeitig erstellt');
      if (f === 'Kopierte Nachricht') add(15, 'Schickt dieselbe Nachricht wie andere stille Konten');
      if (f === 'Floskel als erste Nachricht') add(15, 'Erste Nachricht ist eine typische Bot-Floskel');
      if (f === 'Schreibt im Takt') add(20, 'Schreibt in exakt gleichen Abständen');
      if (f === 'Selbe Stunde erstellt') add(25, 'In derselben Stunde wie andere Chatter erstellt');
      if (f === 'Spitzen-Monat') add(10, 'In einem auffälligen Spitzen-Monat erstellt');
      if (f === 'Folgt seit Kontoerstellung') add(20, 'Folgt dem Kanal seit dem Tag der Kontoerstellung');
    }
    if (/^[a-z]+_?[a-z]*\d{4,}$/.test(login)) add(6, 'Name nach Schema Wort + Zahlen');
    else if (/[bcdfghjklmnpqrstvwxz]{5,}/.test(login) || (login.replace(/\D/g, '').length / login.length) > 0.4) add(6, 'Zufällig wirkender Name');
    if (u.c && u.up && Math.abs(u.up - u.c) < 864e5 && now - u.c > 7 * DAY) add(8, 'Profil seit der Erstellung nie bearbeitet');
    if (extra.known) add(-15, 'Stammchatter (schon in früheren Streams)');
    if (extra.hop && extra.hop.length >= 2) add(u.first || u.dp ? 15 : 6, `Gleichzeitig in ${extra.hop.length} anderen Kanälen aktiv`);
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
    if (u.lurk && !u.n) add(0, 'Stiller Zuschauer (aus der Zuschauerliste)');
    if (extra.kick) {
      if (u.lvl >= 30) add(-12, `Kick-Level ${u.lvl}`);
      else if (u.lvl >= 10) add(-6, `Kick-Level ${u.lvl}`);
      else if (u.lvl === 1) add(5, 'Kick-Level 1');
      if (u.fs && extra.streamStart && u.fs >= extra.streamStart && u.c && now - u.c < 30 * DAY) add(10, 'Neues Konto, folgt erst seit diesem Stream');
      else if (u.fs && now - u.fs > 365 * DAY) add(-8, 'Folgt seit über einem Jahr');
      if (u.soc >= 1) add(-5, 'Hat Social-Media verlinkt');
      if (u.og) add(-10, 'OG-Abzeichen');
      if (u.staff) add(-50, 'Kick-Team');
      if (u.banned) add(15, 'Im Kanal gesperrt');
    }
    return { score: clamp(r.reduce((a, x) => a + x.pts, 0), 0, 100), reasons: r };
  }

  const api = { analyze, scoreAccount, isEmpty, normalizeText, expectedChatters, isBotName, KNOWN_BOTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BUBot = api;
})(typeof self !== 'undefined' ? self : this);
