// Baut die Sperrlisten des Werbeblockers:
//   extension/rules/ads.json          eigene Liste (große Werbe-Netzwerke + YouTube)
//   extension/rules/easylist.json     EasyList + EasyList Germany  -> declarativeNetRequest
//   extension/rules/easyprivacy.json  EasyPrivacy (Tracker)        -> declarativeNetRequest
//   extension/rules/cosmetic.json     Element-Verstecken (CSS-Selektoren, allgemein + pro Seite)
// Aufruf: node tools/adrules.js            (lädt die aktuellen Listen von easylist.to)
//         node tools/adrules.js <ordner>   (nimmt easylist.txt, easyprivacy.txt, easylistgermany.txt aus dem Ordner)
// Die Listen werden nur als Text gelesen und umgewandelt, nie ausgeführt.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'extension', 'rules');
const SOURCES = {
  easylist: 'https://easylist.to/easylist/easylist.txt',
  easylistgermany: 'https://easylist.to/easylistgermany/easylistgermany.txt',
  easyprivacy: 'https://easylist.to/easylist/easyprivacy.txt'
};

/* ---------------- eigene Liste ---------------- */
const AD_DOMAINS = `
doubleclick.net googlesyndication.com googleadservices.com googletagservices.com adservice.google.com adservice.google.de
amazon-adsystem.com adnxs.com adsrvr.org criteo.com criteo.net taboola.com taboolasyndication.com outbrain.com outbrainimg.com
rubiconproject.com pubmatic.com openx.net casalemedia.com indexww.com smartadserver.com adform.net yieldlab.net teads.tv
33across.com sharethrough.com triplelift.com 3lift.com bidswitch.net media.net contextweb.com sovrn.com lijit.com gumgum.com
yieldmo.com moatads.com zemanta.com revcontent.com mgid.com propellerads.com popads.net popcash.net exoclick.com exosrv.com
juicyads.com trafficjunky.net adsterra.com hilltopads.net adcash.com adzerk.net adkernel.com serving-sys.com flashtalking.com
spotxchange.com spotx.tv springserve.com stickyadstv.com adsafeprotected.com doubleverify.com adroll.com bluekai.com
krxd.net exelator.com agkn.com rlcdn.com mathtag.com tapad.com everesttech.net eyeota.net adition.com theadex.com adscale.de
emetriq.de xplosion.de nativendo.de plista.com ligatus.com yieldlove-ad-serving.net onclickads.net adskeeper.com adsco.re
a-ads.com admixer.net smaato.net inmobi.com adcolony.com unityads.unity3d.com districtm.io lkqd.net vidoomy.com
seedtag.com richaudience.com improvedigital.com 360yield.com e-planning.net adhese.com adtelligent.com connatix.com
primis.tech undertone.com kargo.com nativo.com dianomi.com quantserve.com quantcount.com scorecardresearch.com ioam.de
hotjar.com mouseflow.com crazyegg.com inspectlet.com luckyorange.com clarity.ms ads-twitter.com px.ads.linkedin.com
tr.snapchat.com ct.pinterest.com ads.yahoo.com advertising.com adtechus.com bat.bing.com
`.trim().split(/\s+/);

const ALL_TYPES = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];

function ownRules() {
  return [
    { id: 1, priority: 1, action: { type: 'block' }, condition: { requestDomains: [...new Set(AD_DOMAINS)].sort(), domainType: 'thirdParty', resourceTypes: ALL_TYPES } },
    ...['||youtube.com/pagead/', '||youtube.com/api/stats/ads', '||youtube.com/ptracking', '||youtube.com/get_midroll_', '||youtube.com/pcs/activeview']
      .map((urlFilter, i) => ({ id: 10 + i, priority: 1, action: { type: 'block' }, condition: { urlFilter, resourceTypes: ALL_TYPES } }))
  ];
}

/* ---------------- EasyList -> declarativeNetRequest ---------------- */
// Prioritäten: Sperre 1 · Ausnahme (@@) 2 · $important 3 · eigene Ausnahmen des Nutzers 100 (background.js)
const TYPE_MAP = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', object: 'object', xmlhttprequest: 'xmlhttprequest',
  subdocument: 'sub_frame', ping: 'ping', media: 'media', font: 'font', websocket: 'websocket', other: 'other', xhr: 'xmlhttprequest', frame: 'sub_frame', css: 'stylesheet'
};
const IGNORE_OPTS = new Set(['match-case', 'important', 'third-party', '~third-party', '3p', '1p', 'first-party', '~first-party', 'all']);
const isAscii = s => /^[\x20-\x7e]*$/.test(s);
const validDomain = d => /^[a-z0-9.-]+$/.test(d) && !d.startsWith('.') && !d.endsWith('.') && d.includes('.');

function parseNetwork(line) {
  let allow = false;
  if (line.startsWith('@@')) { allow = true; line = line.slice(2); }
  let pattern = line, opts = [];
  const di = line.lastIndexOf('$');
  if (di > 0 && !/^\/.*\/$/.test(line)) { pattern = line.slice(0, di); opts = line.slice(di + 1).split(','); }
  if (/^\/.*\/$/.test(pattern) || !isAscii(pattern)) return null;            // reguläre Ausdrücke: nicht übernommen
  const cond = {}; const types = [], notTypes = [];
  let important = false;
  for (const o of opts) {
    const [k, v] = o.split('=');
    const neg = k.startsWith('~'), key = neg ? k.slice(1) : k;
    if (TYPE_MAP[key]) { (neg ? notTypes : types).push(TYPE_MAP[key]); continue; }
    if (k === 'third-party' || k === '3p') { cond.domainType = 'thirdParty'; continue; }
    if (k === '~third-party' || k === '1p' || k === 'first-party') { cond.domainType = 'firstParty'; continue; }
    if (k === 'match-case') { cond.isUrlFilterCaseSensitive = true; continue; }
    if (k === 'important') { important = true; continue; }
    if (k === 'all') continue;
    if (k === 'domain' && v) {
      const inc = [], exc = [];
      for (const d of v.split('|')) {
        const dn = d.replace(/^~/, '').toLowerCase();
        if (!validDomain(dn) || dn.endsWith('.*')) continue;
        (d.startsWith('~') ? exc : inc).push(dn);
      }
      if (v.split('|').some(d => !d.startsWith('~')) && !inc.length) return null; // nur Platzhalter-Domains
      if (inc.length) cond.initiatorDomains = inc;
      if (exc.length) cond.excludedInitiatorDomains = exc;
      continue;
    }
    return null; // popup, document, csp, redirect, removeparam, generichide … -> nicht übernehmen
  }
  if (types.length) cond.resourceTypes = [...new Set(types)];
  else if (notTypes.length) cond.excludedResourceTypes = [...new Set([...notTypes, 'main_frame'])];
  pattern = pattern.replace(/^\*+(?=[^*])/, '').replace(/\^\|$/, '^');
  if (!pattern || pattern === '*' || pattern === '|' || pattern === '||') {
    if (!cond.initiatorDomains) return null;
    pattern = '';
  }
  if (pattern.startsWith('||*')) pattern = pattern.slice(2);
  if (pattern) cond.urlFilter = pattern;
  if (cond.urlFilter && !cond.isUrlFilterCaseSensitive) cond.urlFilter = cond.urlFilter.toLowerCase();
  return { allow, important, cond };
}

function toRules(lines) {
  const rules = [];
  const pureDomains = { any: new Set(), thirdParty: new Set() }; // "||domain^" ohne weitere Angaben -> eine Sammel-Regel
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || line.startsWith('[') || /#[@?$%]?#|#\+js/.test(line)) continue;
    const p = parseNetwork(line);
    if (!p) continue;
    const c = p.cond;
    const m = !p.allow && !p.important && c.urlFilter && /^\|\|([a-z0-9.-]+)\^$/.exec(c.urlFilter);
    const keys = Object.keys(c).filter(k => k !== 'urlFilter' && k !== 'domainType');
    if (m && !keys.length && validDomain(m[1])) { pureDomains[c.domainType === 'thirdParty' ? 'thirdParty' : 'any'].add(m[1]); continue; }
    if (c.domainType === 'firstParty' && !c.urlFilter && !c.initiatorDomains) continue;
    rules.push({ priority: p.allow ? 2 : p.important ? 3 : 1, action: { type: p.allow ? 'allow' : 'block' }, condition: c });
  }
  const chunk = (set, extra) => {
    const arr = [...set].sort();
    for (let i = 0; i < arr.length; i += 5000)
      rules.unshift({ priority: 1, action: { type: 'block' }, condition: Object.assign({ requestDomains: arr.slice(i, i + 5000) }, extra) });
  };
  chunk(pureDomains.thirdParty, { domainType: 'thirdParty' });
  chunk(pureDomains.any, {});
  // doppelte Regeln entfernen, IDs vergeben
  const seen = new Set();
  return rules.filter(r => { const k = JSON.stringify(r); return !seen.has(k) && seen.add(k); }).map((r, i) => Object.assign({ id: i + 1 }, r));
}

/* ---------------- Element-Verstecken ---------------- */
const PROCEDURAL = /:-abp-|:has-text|:contains|:xpath|:upward|:remove|:style|:matches-|:min-text-length|:watch-attr|:others|:if\(|:if-not|:nth-ancestor|:matches-path|:shadow|\{/;
function cosmetic(lines) {
  const generic = new Set(), hide = {}, unhide = {}, generichide = new Set(), elemhide = new Set();
  const add = (map, d, s) => { (map[d] = map[d] || new Set()).add(s); };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('!')) continue;
    const ex = /^@@\|\|([a-z0-9.-]+)\^\$(.+)$/.exec(line);
    if (ex) {
      const o = ex[2].split(',');
      if (o.includes('generichide') || o.includes('ghide')) generichide.add(ex[1]);
      if (o.includes('elemhide') || o.includes('ehide') || o.includes('document')) elemhide.add(ex[1]);
      continue;
    }
    const m = /^([^#]*)#(@?)#([^+].*)$/.exec(line);
    if (!m || /^[?$%]/.test(m[3])) continue;
    const sel = m[3].trim();
    if (!sel || PROCEDURAL.test(sel) || !isAscii(sel)) continue;
    const domains = m[1] ? m[1].split(',').map(d => d.trim().toLowerCase()) : [];
    const inc = domains.filter(d => d && !d.startsWith('~'));
    if (m[2]) { for (const d of inc) add(unhide, d, sel); continue; }
    if (!domains.length) generic.add(sel);
    else for (const d of inc) add(hide, d, sel);
  }
  const obj = map => Object.fromEntries(Object.entries(map).sort().map(([d, s]) => [d, [...s]]));
  return { generic: [...generic], hide: obj(hide), unhide: obj(unhide), generichide: [...generichide].sort(), elemhide: [...elemhide].sort() };
}

/* ---------------- los ---------------- */
async function load(name) {
  if (process.argv[2]) return fs.readFileSync(path.join(process.argv[2], name + '.txt'), 'utf8');
  return new Promise((resolve, reject) => {
    require('https').get(SOURCES[name], { headers: { 'user-agent': 'browser-utils-adrules' } }, res => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`${SOURCES[name]}: HTTP ${res.statusCode}`)); }
      res.setEncoding('utf8');
      let body = '';
      res.on('data', d => { body += d; }).on('end', () => resolve(body)).on('error', reject);
    }).on('error', reject);
  });
}

(async () => {
  const txt = {};
  for (const n of Object.keys(SOURCES)) txt[n] = (await load(n)).split(/\r?\n/);
  const version = (txt.easylist.find(l => l.startsWith('! Version:')) || '').replace('! Version:', '').trim();
  fs.mkdirSync(OUT, { recursive: true });
  const write = (f, data) => { fs.writeFileSync(path.join(OUT, f), JSON.stringify(data) + '\n'); return data; };
  write('ads.json', ownRules());
  const el = write('easylist.json', toRules([...txt.easylist, ...txt.easylistgermany]));
  const ep = write('easyprivacy.json', toRules(txt.easyprivacy));
  const cs = write('cosmetic.json', Object.assign({ version }, cosmetic([...txt.easylist, ...txt.easylistgermany])));
  fs.writeFileSync(path.join(OUT, 'LIZENZ-EasyList.txt'),
    `Die Dateien easylist.json, easyprivacy.json und cosmetic.json sind aus EasyList, EasyList Germany und EasyPrivacy\n` +
    `(https://easylist.to, Stand ${version}) umgewandelt.\n` +
    `Diese Listen stehen unter GPLv3 (https://www.gnu.org/licenses/gpl-3.0.html) bzw. CC BY-SA 3.0\n` +
    `(https://creativecommons.org/licenses/by-sa/3.0/). Urheber: The EasyList authors (https://easylist.to).\n`);
  console.log(`EasyList: ${el.length} Regeln · EasyPrivacy: ${ep.length} Regeln · zusammen ${el.length + ep.length + 6}`);
  console.log(`Verstecken: ${cs.generic.length} allgemein, ${Object.keys(cs.hide).length} Seiten, Stand ${version}`);
})().catch(e => { console.error('Fehler:', e.message); process.exit(1); });
