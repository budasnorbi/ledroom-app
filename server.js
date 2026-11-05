// Party song request server.
// Guest app (port 3000): request form, reachable by phones on the same WiFi.
// DJ app (port 3001): bound to 127.0.0.1 only, so guests can never reach it.

const express = require('express');
const QRCode = require('qrcode');
const { spawn, exec } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Settings and secrets live in .env (see .env.example). Real environment variables win.
const ENV_FILE = path.join(__dirname, '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const GUEST_PORT = Number(process.env.GUEST_PORT || 3000);
const DJ_PORT = Number(process.env.DJ_PORT || 3001);
const OUT_DIR = (process.env.OUT_DIR || 'D:\\Music\\PartyRequests').replace(/^~(?=$|[\/\\])/, os.homedir());
// Homebrew's bin isn't on PATH when started from GUI apps / old terminals; yt-dlp also needs it to find ffmpeg.
if (process.platform === 'darwin') process.env.PATH = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}`;
const YTDLP = process.env.YTDLP || 'yt-dlp';
const MAX_DURATION_SEC = Number(process.env.MAX_DURATION_SEC || 600);
const RATE_LIMIT = {
  windowMs: 10 * 60 * 1000,
  max: Number(process.env.RATE_MAX || 5),               // new songs per guest per window
  maxAttempts: Number(process.env.RATE_ATTEMPTS || 15), // any submit per guest per window
  globalMax: Number(process.env.RATE_GLOBAL || 40),     // new songs for the whole party per window
};
const MAX_QUEUED = Number(process.env.MAX_QUEUED || 20);
const DB_FILE = path.join(__dirname, 'requests.json');
const COOKIE = 'party_key';

const GUEST_HOST = process.env.GUEST_HOST || null; // force the IP shown in the QR code

// ---------- party key (only people who scanned the QR code get in) ----------

let partyKey = (process.env.PARTY_KEY || '').trim();
if (!partyKey) rotateKey();

// Generates a new key and saves it as PARTY_KEY in .env (other lines are kept).
function rotateKey() {
  partyKey = crypto.randomBytes(12).toString('base64url');
  let env = '';
  try { env = fs.readFileSync(ENV_FILE, 'utf8'); } catch { /* no .env yet */ }
  const line = `PARTY_KEY=${partyKey}`;
  env = /^PARTY_KEY=.*$/m.test(env)
    ? env.replace(/^PARTY_KEY=.*$/m, line)
    : `${env}${env && !env.endsWith('\n') ? '\n' : ''}${line}\n`;
  fs.writeFileSync(ENV_FILE, env);
}

function keyOk(k) {
  const a = Buffer.from(String(k || ''));
  const b = Buffer.from(partyKey);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

const LOCKED_PAGE = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Song requests</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;
font-family:system-ui,sans-serif;background:linear-gradient(160deg,#2a0845,#6441a5);color:#fff;padding:24px}</style>
</head><body><div><h1>🔒</h1><p>Scan the QR code at the party to request a song.</p></div></body></html>`;

fs.mkdirSync(OUT_DIR, { recursive: true });

// ---------- state ----------

/** @type {Array<{id:number, videoId:string, url:string, ip:string, createdAt:string, status:string, title?:string, file?:string, error?:string, hidden?:boolean}>} */
let requests = [];
try {
  requests = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  // Anything interrupted by a crash/restart goes back to the queue.
  for (const r of requests) if (r.status === 'downloading') r.status = 'queued';
} catch { /* first run */ }
let nextId = requests.reduce((m, r) => Math.max(m, r.id), 0) + 1;

function save() {
  fs.writeFile(DB_FILE, JSON.stringify(requests, null, 2), () => {});
}

// ---------- YouTube URL parsing ----------

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

function extractVideoId(input) {
  // Shared text often wraps the link ("Check this out: https://youtu.be/... via YouTube"),
  // and links may come without the scheme ("youtu.be/...").
  const text = String(input || '').slice(0, 2000);
  const found = text.match(/(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtu\.be)\/[^\s"'<>]*/i);
  if (!found) return null;
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(found[0]) ? found[0] : `https://${found[0]}`);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www\.|m\.)/, '');
  let id = null;
  if (host === 'youtu.be') {
    id = u.pathname.slice(1).split('/')[0];
  } else if (host === 'youtube.com' || host === 'music.youtube.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/);
      if (m) id = m[2];
    }
  }
  return id && ID_RE.test(id) ? id : null;
}

// ---------- already-downloaded check ----------

const AUDIO_EXT = /\.(m4a|mp3|aac|wav|flac|aiff?|ogg|opus|webm)$/i;

/** Files are saved as "<title> [<videoId>].<ext>", so the ID in brackets identifies a song. */
function findExistingFile(videoId) {
  try {
    const hit = fs.readdirSync(OUT_DIR).find((f) => f.includes(`[${videoId}].`) && AUDIO_EXT.test(f));
    return hit ? path.join(OUT_DIR, hit) : null;
  } catch {
    return null;
  }
}

function titleFromFile(file) {
  return path.basename(file).replace(/ \[[A-Za-z0-9_-]{11}\]\.[^.]+$/, '');
}

// ---------- download worker ----------

let busy = false;

function processQueue() {
  if (busy) return;
  const job = requests.find((r) => r.status === 'queued');
  if (!job) return;

  // The file may have appeared since the request was queued (e.g. restart after a crash).
  const existing = findExistingFile(job.videoId);
  if (existing) {
    Object.assign(job, { status: 'done', file: existing, title: job.title || titleFromFile(existing), skipped: true });
    console.log(`[skip] #${job.id} already downloaded: ${existing}`);
    save();
    return processQueue();
  }

  busy = true;
  job.status = 'downloading';
  save();

  const args = [
    '--no-playlist',
    '--no-simulate',
    '-f', 'bestaudio[ext=m4a]/bestaudio',
    '-x', '--audio-format', 'm4a',
    '--embed-metadata',
    '--match-filter', `duration<${MAX_DURATION_SEC}`,
    '--max-filesize', '40M',
    '--windows-filenames',
    '-o', path.join(OUT_DIR, '%(title).80s [%(id)s].%(ext)s'),
    '--print', 'before_dl:TITLE %(title)s',
    '--print', 'after_move:FILE %(filepath)s',
    `https://www.youtube.com/watch?v=${job.videoId}`,
  ];

  const proc = spawn(YTDLP, args, { windowsHide: true });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (d) => {
    stdout += d;
    const t = stdout.match(/^TITLE (.+)$/m);
    if (t && !job.title) {
      job.title = t[1].trim();
      save();
    }
  });
  proc.stderr.on('data', (d) => (stderr += d));

  let finished = false;
  const finish = (err) => {
    if (finished) return;
    finished = true;
    const f = stdout.match(/^FILE (.+)$/m);
    if (!err && f) {
      job.status = 'done';
      job.file = f[1].trim();
    } else {
      job.status = 'failed';
      const all = stdout + stderr;
      if (err) job.error = err;
      else if (/does not pass filter/i.test(all)) job.error = `longer than ${MAX_DURATION_SEC / 60} min`;
      else if (/larger than max/i.test(all)) job.error = 'file too large';
      else job.error = stderr.split(/\r?\n/).filter((l) => /ERROR/.test(l)).pop() || 'download failed';
    }
    console.log(`[${job.status}] #${job.id} ${job.title || job.videoId} ${job.error || ''}`);
    save();
    busy = false;
    processQueue();
  };

  proc.on('error', (e) => finish(e.code === 'ENOENT' ? 'yt-dlp not found (install it, see README)' : e.message));
  proc.on('close', () => finish(null));
}

// ---------- guest app ----------

const guest = express();
guest.set('trust proxy', false);
guest.use(express.json({ limit: '4kb' }));

// Gate: the QR code links to /?k=<key>. First visit stores the key in a cookie and redirects to a
// clean URL (so screenshots of the page don't leak it). No valid key => locked page / 403.
guest.use((req, res, next) => {
  if (req.query.k !== undefined) {
    if (!keyOk(req.query.k)) return res.status(403).send(LOCKED_PAGE);
    res.setHeader(
      'Set-Cookie',
      `${COOKIE}=${encodeURIComponent(partyKey)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`
    );
    return res.redirect(302, '/');
  }
  if (keyOk(readCookie(req, COOKIE))) return next();
  if (req.path.startsWith('/api/')) {
    return res.status(403).json({ error: 'Scan the QR code at the party to request a song.' });
  }
  res.status(403).send(LOCKED_PAGE);
});

guest.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));

const hits = new Map(); // ip -> timestamps of attempts
let globalHits = [];      // timestamps of all accepted requests

function clientIp(req) {
  return (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

// Preview (title + thumbnail) before sending, via YouTube oEmbed. Cached, no download involved.
const previewCache = new Map();
guest.get('/api/preview', async (req, res) => {
  const videoId = extractVideoId(req.query.url);
  if (!videoId) return res.status(400).json({ error: "That doesn't look like a YouTube video link." });
  const thumb = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  if (!previewCache.has(videoId)) {
    let info = { title: null, author: null };
    try {
      const r = await fetch(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (r.ok) {
        const j = await r.json();
        info = { title: String(j.title || '').slice(0, 200), author: String(j.author_name || '').slice(0, 100) };
      } else if (r.status === 404 || r.status === 400) {
        return res.status(404).json({ error: "Can't find that video. Is it private or deleted?" });
      }
    } catch { /* offline / slow: preview without title */ }
    if (previewCache.size > 500) previewCache.clear();
    previewCache.set(videoId, info);
  }
  const known = requests.find((r) => r.videoId === videoId && r.status !== 'failed');
  res.json({ videoId, thumb, ...previewCache.get(videoId), alreadyRequested: !!known });
});

function prune(list, now, windowMs) {
  return list.filter((t) => now - t < windowMs);
}

guest.post('/api/request', (req, res) => {
  const ip = clientIp(req);
  const now = Date.now();

  // Per-guest limits: every attempt counts toward ATTEMPTS (stops link spamming / guessing),
  // accepted new songs count toward RATE_LIMIT.
  const attempts = prune(hits.get(ip) || [], now, RATE_LIMIT.windowMs);
  attempts.push(now);
  hits.set(ip, attempts);
  if (attempts.length > RATE_LIMIT.maxAttempts) {
    return res.status(429).json({ error: 'Slow down! Too many tries, wait a few minutes.' });
  }
  const accepted = requests.filter(
    (r) => r.ip === ip && !r.skipped && now - Date.parse(r.createdAt) < RATE_LIMIT.windowMs
  ).length;
  if (accepted >= RATE_LIMIT.max) {
    return res.status(429).json({
      error: `You already requested ${RATE_LIMIT.max} songs, give the others a chance! Try again in a few minutes.`,
    });
  }

  const videoId = extractVideoId(req.body && req.body.url);
  if (!videoId) {
    return res.status(400).json({ error: "That doesn't look like a YouTube video link." });
  }

  // Skip songs already requested (queued / downloading / done).
  const dup = requests.find((r) => r.videoId === videoId && r.status !== 'failed');
  if (dup) {
    const msg = dup.status === 'done' ? 'The DJ already has this one!' : 'Already on the list!';
    return res.json({ ok: true, duplicate: true, message: msg });
  }

  // Party-wide limits (protect bandwidth / disk even if many guests spam at once).
  globalHits = prune(globalHits, now, RATE_LIMIT.windowMs);
  if (globalHits.length >= RATE_LIMIT.globalMax) {
    return res.status(429).json({ error: 'The DJ is swamped right now, try again in a few minutes.' });
  }
  if (requests.filter((r) => r.status === 'queued').length >= MAX_QUEUED) {
    return res.status(503).json({ error: 'The request queue is full, try again in a few minutes.' });
  }
  globalHits.push(now);

  const r = {
    id: nextId++,
    videoId,
    url: `https://youtu.be/${videoId}`,
    ip,
    createdAt: new Date().toISOString(),
    status: 'queued',
  };

  // Skip the download if the file is already in the folder (e.g. from an earlier run).
  const existing = findExistingFile(videoId);
  if (existing) {
    r.status = 'done';
    r.file = existing;
    r.title = titleFromFile(existing);
    r.skipped = true;
  }
  // A previously failed request for the same video gets replaced by the new one.
  requests = requests.filter((x) => !(x.videoId === videoId && x.status === 'failed'));
  requests.push(r);
  save();
  console.log(`[request] #${r.id} ${r.url}${r.skipped ? ' (already downloaded)' : ''}`);
  processQueue();
  res.json({ ok: true, message: r.skipped ? 'The DJ already has this one!' : 'Got it! The DJ has your song.' });
});

// ---------- DJ app (localhost only) ----------

const dj = express();
dj.use(express.json());

dj.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public-dj', 'dj.html')));

dj.get('/api/requests', (req, res) => {
  res.json({
    outDir: OUT_DIR,
    requests: requests.filter((r) => !r.hidden).slice().reverse(),
  });
});

dj.post('/api/requests/:id/hide', (req, res) => {
  const r = requests.find((x) => x.id === Number(req.params.id));
  if (r) { r.hidden = true; save(); }
  res.json({ ok: true });
});

dj.post('/api/requests/:id/retry', (req, res) => {
  const r = requests.find((x) => x.id === Number(req.params.id));
  if (r && r.status === 'failed') { r.status = 'queued'; delete r.error; save(); processQueue(); }
  res.json({ ok: true });
});

dj.post('/api/open-folder', (req, res) => {
  exec(`${process.platform === 'darwin' ? 'open' : 'explorer'} "${OUT_DIR}"`);
  res.json({ ok: true });
});

function lanIps() {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  // Normal WiFi/LAN ranges first, VPN ranges (e.g. Tailscale 100.x) last.
  const lan = (x) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x);
  return [...ips.filter(lan), ...ips.filter((x) => !lan(x))];
}

function lanUrl(ip) {
  return `http://${ip || GUEST_HOST || lanIps()[0] || 'localhost'}:${GUEST_PORT}`;
}

// New key = old QR codes / shared links stop working. Guests must scan the new QR code.
dj.post('/api/rotate-key', (req, res) => {
  rotateKey();
  console.log('[key] rotated, old QR codes no longer work');
  res.json({ ok: true });
});

// /qr?ip=192.168.x.x picks another network card if the laptop has several.
dj.get('/qr', async (req, res) => {
  const ips = lanIps();
  const ip = ips.includes(req.query.ip) ? req.query.ip : null;
  const base = lanUrl(ip);
  const pageSvg = await QRCode.toString(`${base}/?k=${partyKey}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  const others = ips.length > 1
    ? `<p class="small">Wrong network? ${ips.map((x) => `<a href="/qr?ip=${x}">${x}</a>`).join(' · ')}</p>`
    : '';
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Request a song</title>
<style>
  body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;
       font-family:system-ui,sans-serif;background:#111;color:#fff;text-align:center;padding:2vh}
  h1{font-size:clamp(24px,4vw,56px);margin:0 0 3vh}
  .qr{background:#fff;padding:1.5vh;border-radius:16px;width:min(65vh,80vw)}
  .qr svg{display:block;width:100%;height:auto}
  p{font-size:clamp(14px,1.8vw,28px);opacity:.85;margin:2vh 0 0;word-break:break-all}
  .small{font-size:14px;opacity:.6;margin-top:3vh}
  a{color:#8ab4ff}
</style></head><body>
  <h1>🎵 Scan to request a song</h1>
  <div class="qr">${pageSvg}</div>
  <p>${base}</p>
  <p class="small">Guests must be on the same WiFi as this laptop.</p>
  ${others}
</body></html>`);
});

// ---------- start ----------

guest.listen(GUEST_PORT, '0.0.0.0', () => console.log(`Guest page:  http://localhost:${GUEST_PORT}  (LAN: ${lanUrl()})`));
dj.listen(DJ_PORT, '127.0.0.1', () => {
  console.log(`DJ panel:    http://localhost:${DJ_PORT}`);
  console.log(`QR code:     http://localhost:${DJ_PORT}/qr`);
  console.log(`Downloads:   ${OUT_DIR}`);
  if (process.env.OPEN_BROWSER) {
    exec(`start "" "http://localhost:${DJ_PORT}"`);
    exec(`start "" "http://localhost:${DJ_PORT}/qr"`);
  }
  processQueue();
});
