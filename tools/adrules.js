// Erzeugt extension/rules/ads.json (Werbe- und Tracker-Sperrliste für declarativeNetRequest).
// Aufruf: node tools/adrules.js
// Bewusst kurze, selbst gepflegte Liste großer Werbe-/Tracking-Netzwerke. Dinge, deren Sperre
// oft Seiten kaputt macht (Google Analytics/Tag Manager, IMA-SDK, Facebook-SDK), sind absichtlich nicht drin.
const fs = require('fs');
const path = require('path');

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

const NOT_MAIN = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];

const rules = [
  {
    id: 1, priority: 1, action: { type: 'block' },
    condition: { requestDomains: [...new Set(AD_DOMAINS)].sort(), domainType: 'thirdParty', resourceTypes: NOT_MAIN }
  },
  // YouTube: Werbe- und Werbe-Statistik-Aufrufe
  ...['||youtube.com/pagead/', '||youtube.com/api/stats/ads', '||youtube.com/ptracking', '||youtube.com/get_midroll_', '||youtube.com/pcs/activeview']
    .map((urlFilter, i) => ({ id: 10 + i, priority: 1, action: { type: 'block' }, condition: { urlFilter, resourceTypes: NOT_MAIN } }))
];

const out = path.join(__dirname, '..', 'extension', 'rules', 'ads.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(rules, null, 1) + '\n');
console.log(`${out}: ${rules.length} Regeln, ${rules[0].condition.requestDomains.length} Domains`);
