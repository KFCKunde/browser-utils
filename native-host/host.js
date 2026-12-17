// Native-Messaging-Host für die Erweiterung "Browser Utils" (Video Downloader).
// Wird vom Browser gestartet, spricht über stdin/stdout (4-Byte-Länge + JSON)
// und lädt Videos mit yt-dlp (+ ffmpeg) herunter.
'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = __dirname;
const BIN = path.join(BASE, 'bin');
const LOG = path.join(BASE, 'host.log');
const CONFIG_FILE = path.join(BASE, 'config.json');

// ---------- Logging ----------
function log(...args) {
  try {
    const st = fs.existsSync(LOG) ? fs.statSync(LOG) : null;
    if (st && st.size > 1024 * 1024) fs.writeFileSync(LOG, '');
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${args.join(' ')}\n`);
  } catch (e) { /* egal */ }
}

// ---------- Konfiguration ----------
function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { /* Standardwerte */ }
  if (!cfg.downloadDir) cfg.downloadDir = path.join(os.homedir(), 'Downloads', 'Video Downloader');
  return cfg;
}
const config = loadConfig();

// ---------- Programme finden ----------
function findExe(name, extraCandidates = []) {
  const candidates = [path.join(BIN, name), ...extraCandidates];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, name));
  }
  return candidates.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }) || null;
}

function wingetFfmpeg() {
  const out = [];
  const local = process.env.LOCALAPPDATA || '';
  out.push(path.join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'));
  const pkgs = path.join(local, 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const d of fs.readdirSync(pkgs)) {
      if (!/ffmpeg/i.test(d)) continue;
      const root = path.join(pkgs, d);
      for (const sub of fs.readdirSync(root)) out.push(path.join(root, sub, 'bin', 'ffmpeg.exe'));
    }
  } catch (e) { /* nicht vorhanden */ }
  out.push('C:\\ffmpeg\\bin\\ffmpeg.exe');
  return out;
}

const YTDLP = findExe('yt-dlp.exe') || findExe('yt-dlp');
const FFMPEG = findExe('ffmpeg.exe', config.ffmpeg ? [config.ffmpeg] : wingetFfmpeg());

// Fähigkeiten der yt-dlp-Version einmalig ermitteln (z. B. JS-Runtime-Unterstützung für YouTube)
let capsPromise = null;
function ytdlpCaps() {
  if (!capsPromise) {
    capsPromise = new Promise(resolve => {
      if (!YTDLP) return resolve({ version: null, jsRuntimes: false });
      execFile(YTDLP, ['--version'], { windowsHide: true, timeout: 30000 }, (err, stdout) => {
        const version = err ? null : String(stdout).trim();
        execFile(YTDLP, ['--help'], { windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (err2, help) => {
          resolve({ version, jsRuntimes: !err2 && /--js-runtimes/.test(String(help)) });
        });
      });
    });
  }
  return capsPromise;
}

// ---------- Native Messaging I/O ----------
function send(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

let inbuf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  inbuf = Buffer.concat([inbuf, chunk]);
  while (inbuf.length >= 4) {
    const len = inbuf.readUInt32LE(0);
    if (inbuf.length < 4 + len) break;
    const body = inbuf.subarray(4, 4 + len).toString('utf8');
    inbuf = inbuf.subarray(4 + len);
    let msg;
    try { msg = JSON.parse(body); } catch (e) { log('Ungültiges JSON', body); continue; }
    handle(msg).catch(e => {
      log('Fehler', e && e.stack || e);
      if (msg.reqId) send({ reqId: msg.reqId, ok: false, error: String(e && e.message || e) });
    });
  }
});
process.stdin.on('end', () => {
  // Browser hat die Verbindung geschlossen -> laufende Downloads beenden
  for (const job of running.values()) killTree(job.child);
  setTimeout(() => process.exit(0), 300);
});

// ---------- Befehle ----------
const running = new Map(); // jobId -> {child, videoId}

async function handle(msg) {
  switch (msg.type) {
    case 'ping': {
      const caps = await ytdlpCaps();
      send({
        reqId: msg.reqId, ok: !!YTDLP, error: YTDLP ? undefined : 'yt-dlp.exe nicht gefunden (native-host\\bin). install.ps1 ausführen.',
        ytdlp: caps.version, ffmpeg: !!FFMPEG, downloadDir: config.downloadDir
      });
      break;
    }
    case 'download':
      startDownload(msg);
      break;
    case 'record':
      startRecording(msg).catch(e => {
        const m = String(e && e.message || e);
        send(Object.assign({ type: 'error', jobId: msg.jobId }, errorInfo(m)));
      });
      break;
    case 'stop':
      stopRecording(msg.jobId);
      break;
    case 'cancel':
      cancel(msg.jobId);
      break;
    case 'ocr':
      send(Object.assign({ reqId: msg.reqId }, await runOcr(msg.image)));
      break;
    case 'reveal':
      if (msg.file && fs.existsSync(msg.file)) {
        spawn('explorer.exe', [`/select,"${msg.file}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
        send({ reqId: msg.reqId, ok: true });
      } else {
        send({ reqId: msg.reqId, ok: false, error: 'Datei nicht mehr vorhanden.' });
      }
      break;
    case 'openFolder':
      fs.mkdirSync(config.downloadDir, { recursive: true });
      spawn('explorer.exe', [config.downloadDir], { detached: true, stdio: 'ignore' }).unref();
      send({ reqId: msg.reqId, ok: true });
      break;
    case 'update':
      if (!YTDLP) return send({ reqId: msg.reqId, ok: false, error: 'yt-dlp nicht gefunden.' });
      execFile(YTDLP, ['-U'], { windowsHide: true, timeout: 110000 }, (err, stdout, stderr) => {
        capsPromise = null;
        const out = (String(stdout) + String(stderr)).trim().split(/\r?\n/).pop();
        send({ reqId: msg.reqId, ok: !err, output: out, error: err ? out || String(err) : undefined });
      });
      break;
    case 'selfUpdate:check':
    case 'selfUpdate:install': {
      const upd = require('./updater.js');
      try {
        const r = msg.type === 'selfUpdate:check' ? await upd.check() : await upd.install(log);
        send(Object.assign({ reqId: msg.reqId, dev: upd.isDevFolder() }, r));
      } catch (e) {
        log('Update-Fehler', e && e.message);
        send({ reqId: msg.reqId, ok: false, error: String(e && e.message || e) });
      }
      break;
    }
    default:
      if (msg.reqId) send({ reqId: msg.reqId, ok: false, error: 'Unbekannter Befehl: ' + msg.type });
  }
}

function qualityArgs(format, quality) {
  const res = { low: 'res:360', medium: 'res:720', high: 'res' }[quality] || 'res';
  const kbps = { low: '128K', medium: '192K', high: '320K' }[quality] || '320K';
  switch (format) {
    case 'mp3':
    case 'm4a':
      return ['-f', 'ba/b', '-x', '--audio-format', format, '--audio-quality', kbps, '--embed-thumbnail'];
    case 'webm':
      return ['-f', 'bv*+ba/b', '-S', `${res},ext:webm:webm`, '--merge-output-format', 'webm/mkv'];
    case 'mp4':
    default:
      return ['-f', 'bv*+ba/b', '-S', `${res},ext:mp4:m4a,vcodec:h264`, '--merge-output-format', 'mp4', '--remux-video', 'mp4'];
  }
}

const PP_NAMES = {
  Merger: 'Füge Video & Audio zusammen…',
  FFmpegMerger: 'Füge Video & Audio zusammen…',
  ExtractAudio: 'Konvertiere Audio…',
  FFmpegExtractAudio: 'Konvertiere Audio…',
  VideoRemuxer: 'Konvertiere Container…',
  FFmpegVideoRemuxer: 'Konvertiere Container…',
  EmbedThumbnail: 'Bette Vorschaubild ein…',
  Metadata: 'Schreibe Metadaten…',
  FFmpegMetadata: 'Schreibe Metadaten…'
};

// Sekunden -> "1m20s" (für Dateinamen)
function secLabel(s) {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + 'h' : '') + (h || m ? m + 'm' : '') + sec + 's';
}

// ---------- YouTube-Anmeldung (Cookies aus dem Browser) ----------
// Die Erweiterung schickt die Cookies nur, wenn YouTube einen Bot-Check / eine
// Altersprüfung verlangt und der Nutzer das erlaubt hat. Sie landen in einer
// Temp-Datei, die nur dieser Benutzer lesen kann, und werden danach gelöscht.
// Sie werden nie protokolliert.
function cookieFile(cookies) {
  if (typeof cookies !== 'string' || !cookies.startsWith('# Netscape HTTP Cookie File')) return null;
  const file = path.join(os.tmpdir(), `bu-ck-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  fs.writeFileSync(file, cookies, { mode: 0o600 });
  return file;
}
function removeFile(file) {
  if (file) try { fs.unlinkSync(file); } catch (e) { /* egal */ }
}

async function startDownload({ jobId, url, format, quality, section, cookies }) {
  if (!YTDLP) {
    return send({ type: 'error', jobId, message: 'yt-dlp.exe nicht gefunden. Bitte install.ps1 ausführen.' });
  }
  if (!/^https?:\/\//i.test(url || '')) {
    return send({ type: 'error', jobId, message: 'Ungültige Adresse.' });
  }
  const needsFfmpeg = true;
  if (needsFfmpeg && !FFMPEG) {
    return send({ type: 'error', jobId, message: 'ffmpeg nicht gefunden. Bitte install.ps1 ausführen.' });
  }
  fs.mkdirSync(config.downloadDir, { recursive: true });
  const caps = await ytdlpCaps();
  const kind = (format === 'mp3' || format === 'm4a') ? 'audio' : 'video';

  // Ausschnitt (Sekunden); end = null -> bis zum Ende
  let sectionArgs = [], nameSuffix = '';
  if (section && (section.start > 0 || section.end != null)) {
    const start = Math.max(0, +section.start || 0);
    const end = section.end != null ? +section.end : null;
    sectionArgs = ['--download-sections', `*${start}-${end != null ? end : 'inf'}`, '--force-keyframes-at-cuts'];
    nameSuffix = ` (${secLabel(start)}-${end != null ? secLabel(end) : 'Ende'})`;
  }

  const args = [
    '--newline', '--no-playlist', '--progress', '--no-mtime', '--embed-metadata',
    '--encoding', 'utf-8',
    '-P', config.downloadDir,
    '-o', `%(title).150B [%(id)s]${nameSuffix}.%(ext)s`,
    ...sectionArgs,
    '--ffmpeg-location', FFMPEG,
    '--print', 'before_dl:[vdlinfo]%(id)s|%(title)s',
    '--print', 'after_move:[vdlfile]%(filepath)s',
    '--no-simulate',
    '--progress-template', 'download:[vdlprog]%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(info.vcodec)s',
    '--progress-template', 'postprocess:[vdlpp]%(progress.postprocessor)s|%(progress.status)s',
    ...qualityArgs(format, quality)
  ];
  if (caps.jsRuntimes) args.push('--js-runtimes', `node:${process.execPath}`);
  if (Array.isArray(config.extraArgs)) args.push(...config.extraArgs);
  const ck = cookieFile(cookies);
  if (ck) args.push('--cookies', ck);
  args.push('--', url);

  log('Start', jobId, url, format, quality, ck ? '(mit Anmeldung)' : '');
  const child = spawn(YTDLP, args, {
    windowsHide: true,
    env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', NO_COLOR: '1' })
  });
  const job = { child, videoId: null, cancelled: false };
  running.set(jobId, job);

  let title = '';
  let file = null;
  let lastError = '';
  let lastSent = 0;
  const errLines = [];

  const onLine = (line) => {
    line = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!line) return;
    if (line.startsWith('[vdlprog]')) {
      const [pct, speed, eta, vcodec] = line.slice(9).split('|').map(s => s.trim());
      const percent = parseFloat(pct);
      const now = Date.now();
      if (now - lastSent < 250 && percent < 100) return; // drosseln
      lastSent = now;
      const phase = kind === 'audio' ? 'Lade Audio' : (vcodec && vcodec !== 'none' && vcodec !== 'NA' ? 'Lade Video' : 'Lade Audio');
      send({
        type: 'progress', jobId, title,
        percent: isNaN(percent) ? 0 : percent,
        speed: clean(speed), eta: clean(eta), phase
      });
    } else if (line.startsWith('[vdlpp]')) {
      const [pp, status] = line.slice(7).split('|');
      if (status === 'started') send({ type: 'progress', jobId, title, percent: 100, phase: PP_NAMES[pp] || 'Verarbeite…' });
    } else if (line.startsWith('[vdlinfo]')) {
      const i = line.indexOf('|');
      job.videoId = line.slice(9, i);
      title = line.slice(i + 1);
      send({ type: 'progress', jobId, title, percent: 0, phase: 'Starte…' });
    } else if (line.startsWith('[vdlfile]')) {
      file = line.slice(9);
    } else if (/^ERROR:/.test(line)) {
      lastError = line.replace(/^ERROR:\s*/, '');
      errLines.push(line);
    } else if (/^WARNING:/.test(line)) {
      errLines.push(line);
    }
  };

  lineReader(child.stdout, onLine);
  lineReader(child.stderr, onLine);

  child.on('error', e => {
    running.delete(jobId);
    removeFile(ck);
    send({ type: 'error', jobId, message: 'yt-dlp konnte nicht gestartet werden: ' + e.message });
  });

  child.on('close', code => {
    running.delete(jobId);
    removeFile(ck);
    log('Ende', jobId, 'code', code, file || '', errLines.slice(-5).join(' || '));
    if (job.cancelled) {
      cleanupPartials(job.videoId);
      send({ type: 'cancelled', jobId });
    } else if (code === 0 && file) {
      send({ type: 'done', jobId, file });
    } else if (code === 0) {
      send({ type: 'done', jobId, file: null });
    } else {
      send(Object.assign({ type: 'error', jobId }, errorInfo(lastError)));
    }
  });
}

function clean(s) {
  if (!s || /^(NA|N\/A|Unknown.*|None)$/i.test(s)) return '';
  return s;
}

// Fehlertext + Hinweis, ob ein neuer Versuch mit YouTube-Anmeldung helfen kann
function errorInfo(err) {
  const login = /Sign in to confirm|age-restricted|inappropriate for some users|confirm your age|members-only|join this channel/i.test(err || '');
  return { message: friendlyError(err), login };
}

function friendlyError(err) {
  if (!err) return 'Download fehlgeschlagen (Details in native-host\\host.log).';
  if (/Unsupported URL/i.test(err)) return 'Diese Seite wird nicht unterstützt.';
  if (/Sign in to confirm you.re not a bot/i.test(err)) return 'YouTube verlangt einen Bot-Check.';
  if (/Sign in to confirm|age-restricted|inappropriate for some users|confirm your age/i.test(err)) return 'Video hat eine Altersbeschränkung.';
  if (/members-only|join this channel/i.test(err)) return 'Video nur für Kanalmitglieder.';
  if (/Private video/i.test(err)) return 'Privates Video – kein Zugriff.';
  if (/HTTP Error 403|Requested format is not available|nsig|signature/i.test(err)) {
    return err + ' – Tipp: im Popup „yt-dlp aktualisieren“ klicken.';
  }
  return err;
}

function lineReader(stream, cb) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.search(/\r?\n|\r/)) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + (buf[i] === '\r' && buf[i + 1] === '\n' ? 2 : 1));
      cb(line);
    }
  });
  stream.on('end', () => { if (buf) cb(buf); });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  } catch (e) {
    try { child.kill(); } catch (e2) { /* egal */ }
  }
}

function cancel(jobId) {
  const job = running.get(jobId);
  if (!job) return send({ type: 'cancelled', jobId });
  job.cancelled = true;
  killTree(job.child);
}

function cleanupPartials(videoId) {
  if (!videoId) return;
  // Kurz warten, bis Prozesse die Dateien freigegeben haben
  setTimeout(() => {
    try {
      for (const f of fs.readdirSync(config.downloadDir)) {
        if (f.includes(`[${videoId}]`) && /\.(part|ytdl|temp)$|\.part-Frag\d+|\.f\d+\.\w+$/i.test(f)) {
          try { fs.unlinkSync(path.join(config.downloadDir, f)); } catch (e) { /* gesperrt */ }
        }
      }
    } catch (e) { /* egal */ }
  }, 1500);
}

// ---------- Livestream-Aufnahme (ffmpeg, mit sauberem Stopp) ----------

function ytdlpJson(args) {
  return new Promise((resolve, reject) => {
    execFile(YTDLP, args, {
      windowsHide: true, timeout: 90000, maxBuffer: 64 * 1024 * 1024,
      env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
    }, (err, stdout, stderr) => {
      if (err) {
        const m = String(stderr).match(/ERROR:\s*(.+)/);
        return reject(new Error(m ? m[1] : 'Stream-Adresse konnte nicht ermittelt werden.'));
      }
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(new Error('Unerwartete Antwort von yt-dlp.')); }
    });
  });
}

function safeName(s) {
  return String(s || 'Aufnahme').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Aufnahme';
}

function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;
}

async function startRecording({ jobId, url, format, quality, cookies }) {
  if (!YTDLP || !FFMPEG) throw new Error('yt-dlp oder ffmpeg fehlt. Bitte install.bat ausführen.');
  if (!/^https?:\/\//i.test(url || '')) throw new Error('Ungültige Adresse.');
  fs.mkdirSync(config.downloadDir, { recursive: true });
  const audioOnly = format === 'mp3' || format === 'm4a';
  send({ type: 'progress', jobId, live: true, percent: 0, phase: 'Verbinde mit Livestream…' });

  const caps = await ytdlpCaps();
  const res = { low: 'res:360', medium: 'res:720', high: 'res' }[quality] || 'res';
  const ck = cookieFile(cookies);
  let info;
  try {
    info = await ytdlpJson([
      '-J', '--no-playlist', '--no-warnings', '-f', audioOnly ? 'ba/b' : 'b/bv*+ba', '-S', res,
      ...(caps.jsRuntimes ? ['--js-runtimes', `node:${process.execPath}`] : []),
      ...(ck ? ['--cookies', ck] : []), '--', url
    ]);
  } finally {
    removeFile(ck);
  }
  const inputs = info.requested_formats && info.requested_formats.length ? info.requested_formats : [info];
  if (!inputs[0].url) throw new Error('Keine Stream-Adresse gefunden – ist der Stream gerade live?');

  const title = info.title || info.id || 'Livestream';
  const base = `${safeName(title)} [${safeName(info.id || 'live')}] ${stamp()}`;
  const tmp = path.join(config.downloadDir, base + '.rec.ts');

  const args = ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y'];
  for (const f of inputs) {
    const h = Object.entries(f.http_headers || info.http_headers || {}).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    if (h) args.push('-headers', h);
    args.push('-i', f.url);
  }
  inputs.forEach((_, i) => args.push('-map', String(i)));
  args.push('-c', 'copy');
  if (audioOnly) args.push('-vn');
  args.push('-f', 'mpegts', tmp);

  log('Aufnahme', jobId, url, format, quality);
  const child = spawn(FFMPEG, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const job = { child, cancelled: false, record: true, tmp };
  running.set(jobId, job);

  let recTime = 0, size = 0, lastSent = 0, errText = '';
  lineReader(child.stdout, line => {
    const [k, v] = line.split('=');
    if (k === 'out_time_us' || k === 'out_time_ms') recTime = Math.max(0, parseInt(v, 10) / 1e6) || recTime;
    else if (k === 'total_size') size = parseInt(v, 10) || size;
    else if (k === 'progress' && Date.now() - lastSent > 900) {
      lastSent = Date.now();
      send({ type: 'progress', jobId, title, live: true, percent: 0, phase: 'Aufnahme', recTime, size });
    }
  });
  lineReader(child.stderr, line => { if (line.trim()) errText = line.trim(); });

  child.on('error', e => {
    running.delete(jobId);
    send({ type: 'error', jobId, message: 'ffmpeg konnte nicht gestartet werden: ' + e.message });
  });

  child.on('close', async code => {
    running.delete(jobId);
    clearTimeout(job.killTimer);
    log('Aufnahme Ende', jobId, 'code', code, errText);
    let tmpSize = 0;
    try { tmpSize = fs.statSync(tmp).size; } catch (e) { /* keine Datei */ }
    if (job.cancelled) {
      try { fs.unlinkSync(tmp); } catch (e) { /* egal */ }
      return send({ type: 'cancelled', jobId });
    }
    if (!tmpSize) return send({ type: 'error', jobId, message: errText || 'Aufnahme fehlgeschlagen.' });

    // In das gewünschte Format umwandeln
    send({ type: 'progress', jobId, title, live: true, percent: 100, phase: 'Speichere Aufnahme…', recTime, size: tmpSize });
    const ext = audioOnly ? format : 'mp4';
    const out = path.join(config.downloadDir, `${base}.${ext}`);
    const conv = ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmp];
    if (format === 'mp3') conv.push('-vn', '-c:a', 'libmp3lame', '-b:a', { low: '128k', medium: '192k', high: '320k' }[quality] || '320k');
    else if (format === 'm4a') conv.push('-vn', '-c:a', 'copy', '-bsf:a', 'aac_adtstoasc');
    else conv.push('-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart');
    conv.push(out);
    execFile(FFMPEG, conv, { windowsHide: true, timeout: 30 * 60 * 1000 }, (err, so, se) => {
      if (err) {
        // Umwandeln fehlgeschlagen -> Rohaufnahme (.ts) behalten, die spielt VLC trotzdem ab
        const keep = path.join(config.downloadDir, base + '.ts');
        try { fs.renameSync(tmp, keep); } catch (e) { /* egal */ }
        log('Umwandeln fehlgeschlagen', String(se));
        return send({ type: 'done', jobId, file: keep });
      }
      try { fs.unlinkSync(tmp); } catch (e) { /* egal */ }
      send({ type: 'done', jobId, file: out });
    });
  });
}

function stopRecording(jobId) {
  const job = running.get(jobId);
  if (!job || !job.record) return cancel(jobId);
  try { job.child.stdin.write('q'); } catch (e) { /* egal */ }
  // Falls ffmpeg nicht reagiert: hart beenden (Datei bleibt erhalten)
  job.killTimer = setTimeout(() => killTree(job.child), 15000);
}

// ---------- Texterkennung (Windows-OCR) ----------

function runOcr(b64) {
  return new Promise(resolve => {
    if (!b64) return resolve({ ok: false, error: 'Kein Bild.' });
    const file = path.join(os.tmpdir(), `bu-ocr-${process.pid}-${Date.now()}.png`);
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(BASE, 'ocr.ps1'), file],
      { windowsHide: true, timeout: 60000, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        try { fs.unlinkSync(file); } catch (e) { /* egal */ }
        const out = stdout.toString('utf8').replace(/^﻿/, '').trim();
        if (err) {
          log('OCR Fehler', stderr.toString('utf8'));
          return resolve({ ok: false, error: 'Texterkennung fehlgeschlagen: ' + (stderr.toString('utf8').split(/\r?\n/).find(Boolean) || err.message) });
        }
        resolve({ ok: true, text: out });
      });
  });
}

log('Host gestartet. yt-dlp:', YTDLP || '-', 'ffmpeg:', FFMPEG || '-', 'Ziel:', config.downloadDir);
