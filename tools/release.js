// Baut ein signiertes Release:  node tools/release.js
//  1. Paket releases/Browser-Utils-<version>.zip aus extension/ + native-host/ + Skripten
//  2. Prüft das Paket auf persönliche Daten / Geheimnisse (bricht sonst ab)
//  3. Schreibt releases/latest.json und signiert es mit dem privaten Schlüssel
//     (liegt NUR lokal unter %USERPROFILE%\.browser-utils-signing, nie im Repository)
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const KEY_FILE = path.join(os.homedir(), '.browser-utils-signing', 'release-key.pem');
const OUT_DIR = path.join(ROOT, 'releases');

const ROOT_FILES = ['Browser-Utils-Setup.bat', 'install.ps1', 'install.bat', 'uninstall.ps1', 'uninstall.bat', 'ANLEITUNG.txt', 'README.md'];
const HOST_FILES = ['host.js', 'ocr.ps1', 'updater.js'];

function fail(msg) { console.error('\n✗ ' + msg + '\n'); process.exit(1); }

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8')).version;

// Versionshinweise aus CHANGELOG.md ("## 3.2.0" bis zur nächsten Überschrift)
let notes = '';
try {
  const cl = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const m = cl.match(new RegExp('^## ' + version.replace(/\./g, '\\.') + '[^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))', 'm'));
  notes = m ? m[1].trim() : '';
} catch (e) { /* keine Hinweise */ }
if (!notes) fail(`Kein Eintrag "## ${version}" in CHANGELOG.md`);

const latestFile = path.join(OUT_DIR, 'latest.json');
if (fs.existsSync(latestFile)) {
  const prev = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
  if (prev.version === version && !process.argv.includes('--force')) fail(`Version ${version} wurde schon veröffentlicht – erst in extension/manifest.json erhöhen.`);
}
if (!fs.existsSync(KEY_FILE)) fail('Privater Schlüssel fehlt: ' + KEY_FILE);

// ---------- Paket zusammenstellen ----------
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-release-'));
const top = path.join(stage, 'Browser-Utils');
fs.cpSync(path.join(ROOT, 'extension'), path.join(top, 'extension'), { recursive: true });
fs.mkdirSync(path.join(top, 'native-host'), { recursive: true });
for (const f of HOST_FILES) fs.copyFileSync(path.join(ROOT, 'native-host', f), path.join(top, 'native-host', f));
for (const f of ROOT_FILES) fs.copyFileSync(path.join(ROOT, f), path.join(top, f));

// ---------- Prüfen: nichts Persönliches / Geheimes ----------
const user = os.userInfo().username;
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CHECKS = [
  [new RegExp('Users[\\\\/]+' + esc(user) + '\\b', 'i'), 'persönlicher Benutzerpfad'],
  [new RegExp(esc(os.homedir()), 'i'), 'Home-Verzeichnis'],
  [/[\w.+-]+@(gmail|googlemail|outlook|hotmail|live|gmx|web|yahoo|icloud|t-online|freenet)\.[a-z]+/i, 'private E-Mail-Adresse'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'privater Schlüssel'],
  [/\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/, 'GitHub-Token'],
  [/\b(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/, 'API-Schlüssel']
];
const FORBIDDEN_NAMES = /^(config\.json|host\.log|host\.bat|com\.videodl\.host\.json|.*\.pem|.*\.key|\.env.*)$/i;
const problems = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name), rel = path.relative(top, p);
    if (e.isDirectory()) { if (e.name === 'bin' || e.name === '.git') problems.push(rel + ': Ordner darf nicht ins Paket'); else walk(p); continue; }
    if (FORBIDDEN_NAMES.test(e.name)) problems.push(rel + ': Datei darf nicht ins Paket');
    if (/\.(png|jpg|ico)$/i.test(e.name)) continue;
    const text = fs.readFileSync(p, 'utf8');
    for (const [re, what] of CHECKS) if (re.test(text)) problems.push(`${rel}: ${what}`);
  }
})(top);
if (problems.length) fail('Paket enthält Persönliches/Geheimes:\n  ' + problems.join('\n  '));

// ---------- ZIP ----------
fs.mkdirSync(OUT_DIR, { recursive: true });
const zipName = `Browser-Utils-${version}.zip`;
const zipPath = path.join(OUT_DIR, zipName);
fs.rmSync(zipPath, { force: true });
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  `Compress-Archive -Path '${top.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}'`], { stdio: 'inherit' });
fs.rmSync(stage, { recursive: true, force: true });

const zip = fs.readFileSync(zipPath);
const latest = {
  name: 'browser-utils',
  version,
  file: 'releases/' + zipName,
  sha256: crypto.createHash('sha256').update(zip).digest('hex'),
  size: zip.length,
  date: new Date().toISOString().slice(0, 10),
  notes
};
const json = Buffer.from(JSON.stringify(latest, null, 2) + '\n', 'utf8');
const sig = crypto.sign(null, json, crypto.createPrivateKey(fs.readFileSync(KEY_FILE)));

// Gegenprobe mit dem öffentlichen Schlüssel, der im Hilfsprogramm steht
const pub = fs.readFileSync(path.join(ROOT, 'native-host', 'updater.js'), 'utf8').match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/)[0];
if (!crypto.verify(null, json, crypto.createPublicKey(pub), sig)) fail('Signatur passt nicht zum öffentlichen Schlüssel in native-host/updater.js');

fs.writeFileSync(latestFile, json);
fs.writeFileSync(latestFile + '.sig', sig.toString('base64') + '\n');

// Setup zum Herunterladen (feste Adresse, holt sich selbst immer die neueste Version)
const setupZip = path.join(ROOT, 'Browser-Utils-Setup.zip');
fs.rmSync(setupZip, { force: true });
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  `Compress-Archive -LiteralPath '${path.join(ROOT, 'Browser-Utils-Setup.bat').replace(/'/g, "''")}' -DestinationPath '${setupZip.replace(/'/g, "''")}'`], { stdio: 'inherit' });

// Nur die letzten 3 Pakete behalten
const old = fs.readdirSync(OUT_DIR).filter(f => /^Browser-Utils-[\d.]+\.zip$/.test(f))
  .sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).slice(3);
for (const f of old) fs.rmSync(path.join(OUT_DIR, f));

console.log(`\n✓ Release ${version} gebaut und signiert`);
console.log(`  ${path.relative(ROOT, zipPath)}  (${(zip.length / 1024).toFixed(0)} KB, sha256 ${latest.sha256.slice(0, 16)}…)`);
console.log('  Jetzt hochladen:  git add -A && git commit -m "Release ' + version + '" && git push\n');
