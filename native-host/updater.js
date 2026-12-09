// Browser Utils – Selbst-Update aus GitHub.
// Sicherheit: Es wird nur installiert, was mit dem privaten Release-Schlüssel signiert wurde
// (Ed25519). Der passende öffentliche Schlüssel steht unten fest im Code. Selbst wer das
// GitHub-Konto übernimmt, kann ohne den privaten Schlüssel kein Update unterschieben.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const REPO = 'KFCKunde/browser-utils';
const BRANCH = 'main';
const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA5EwIkLiPVho5ru2dO5GbGvg7A/T+Gx3Tpp/8wr9i4kQ=
-----END PUBLIC KEY-----`;

const HOST_DIR = __dirname;
const ROOT = path.join(HOST_DIR, '..');
const EXT_DIR = path.join(ROOT, 'extension');
const MAX_ZIP = 20 * 1024 * 1024;
// Diese Dateien gehören dem Nutzer und werden nie angefasst
const KEEP = new Set(['config.json', 'host.log', 'host.bat', 'com.videodl.host.json', 'bin']);

function currentVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8')).version; } catch (e) { return '0.0.0'; }
}

function newer(a, b) { // a > b ?
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

async function fetchBuf(url, max) {
  const r = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), { redirect: 'follow', cache: 'no-store' });
  if (!r.ok) throw new Error(`Update-Server antwortet mit ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > max) throw new Error('Update-Datei zu groß');
  return buf;
}

// Lädt latest.json + Signatur und prüft beides
async function fetchRelease() {
  const [json, sig] = await Promise.all([fetchBuf(RAW + 'releases/latest.json', 64 * 1024), fetchBuf(RAW + 'releases/latest.json.sig', 1024)]);
  const ok = crypto.verify(null, json, crypto.createPublicKey(PUBLIC_KEY), Buffer.from(sig.toString('utf8').trim(), 'base64'));
  if (!ok) throw new Error('Signatur des Updates ungültig – Update abgelehnt.');
  const rel = JSON.parse(json.toString('utf8'));
  if (rel.name !== 'browser-utils' || !/^\d+\.\d+\.\d+$/.test(rel.version) || !/^releases\/[\w.-]+\.zip$/.test(rel.file) || !/^[a-f0-9]{64}$/.test(rel.sha256)) {
    throw new Error('Update-Beschreibung ungültig.');
  }
  return rel;
}

async function check() {
  const rel = await fetchRelease();
  const current = currentVersion();
  return { ok: true, current, latest: rel.version, notes: rel.notes || '', date: rel.date || '', available: newer(rel.version, current) };
}

function isDevFolder() { return fs.existsSync(path.join(ROOT, '.git')); }

function run(file, args) {
  return new Promise((res, rej) => execFile(file, args, { windowsHide: true, timeout: 120000 }, (err, so, se) => err ? rej(new Error(String(se || err.message).trim())) : res(String(so))));
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

// Entfernt Dateien in dst, die es in src nicht mehr gibt (alte Dateien der Vorversion)
function pruneDir(src, dst) {
  for (const e of fs.readdirSync(dst, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (!fs.existsSync(s)) fs.rmSync(d, { recursive: true, force: true });
    else if (e.isDirectory()) pruneDir(s, d);
  }
}

async function install(log) {
  if (isDevFolder()) throw new Error('Das ist der Entwickler-Ordner (Git) – hier bitte per Git aktualisieren.');
  const rel = await fetchRelease();
  const current = currentVersion();
  if (!newer(rel.version, current)) return { ok: true, updated: false, current, latest: rel.version };

  const zip = await fetchBuf(RAW + rel.file, MAX_ZIP);
  const hash = crypto.createHash('sha256').update(zip).digest('hex');
  if (hash !== rel.sha256 || (rel.size && rel.size !== zip.length)) throw new Error('Prüfsumme des Updates stimmt nicht – Update abgelehnt.');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-update-'));
  try {
    const zipFile = path.join(tmp, 'update.zip');
    fs.writeFileSync(zipFile, zip);
    const out = path.join(tmp, 'x');
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${out.replace(/'/g, "''")}' -Force`]);
    const top = fs.readdirSync(out).length === 1 && fs.statSync(path.join(out, fs.readdirSync(out)[0])).isDirectory() ? path.join(out, fs.readdirSync(out)[0]) : out;
    const newExt = path.join(top, 'extension'), newHost = path.join(top, 'native-host');
    const m = JSON.parse(fs.readFileSync(path.join(newExt, 'manifest.json'), 'utf8'));
    if (m.version !== rel.version || !fs.existsSync(path.join(newHost, 'host.js'))) throw new Error('Update-Paket unvollständig.');

    // Sicherung der aktuellen Version
    const backup = path.join(ROOT, '.backup', current);
    fs.rmSync(backup, { recursive: true, force: true });
    copyDir(EXT_DIR, path.join(backup, 'extension'));
    for (const f of fs.readdirSync(HOST_DIR)) {
      if (!KEEP.has(f) && fs.statSync(path.join(HOST_DIR, f)).isFile()) {
        fs.mkdirSync(path.join(backup, 'native-host'), { recursive: true });
        fs.copyFileSync(path.join(HOST_DIR, f), path.join(backup, 'native-host', f));
      }
    }

    // Erweiterung ersetzen
    copyDir(newExt, EXT_DIR);
    pruneDir(newExt, EXT_DIR);
    // Hilfsprogramm-Dateien ersetzen (Nutzerdateien bleiben)
    for (const f of fs.readdirSync(newHost)) {
      if (KEEP.has(f)) continue;
      const s = path.join(newHost, f);
      if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(HOST_DIR, f));
    }
    // Skripte + Anleitung im Hauptordner
    for (const f of fs.readdirSync(top)) {
      const s = path.join(top, f);
      if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(ROOT, f));
    }
    log && log(`Update ${current} -> ${rel.version} installiert`);
    return { ok: true, updated: true, current: rel.version, previous: current, notes: rel.notes || '' };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { check, install, currentVersion, isDevFolder, REPO };
