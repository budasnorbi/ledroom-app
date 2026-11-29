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
const { parseInput, getMeta, SEARCH_SOURCES } = require('./sources');

const SOURCE_NAMES = { youtube: 'YouTube', soundcloud: 'SoundCloud', spotify: 'Spotify', apple: 'Apple Music' };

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
// A hung download (stalled network, yt-dlp waiting) would otherwise freeze the serial queue forever.
const DOWNLOAD_TIMEOUT_MS = Number(process.env.DOWNLOAD_TIMEOUT_SEC || 300) * 1000;
const RATE_LIMIT = {
  windowMs: 10 * 60 * 1000,
  max: Number(process.env.RATE_MAX || 5),               // new songs per guest per window
  maxAttempts: Number(process.env.RATE_ATTEMPTS || 15), // any submit per guest per window
  globalMax: Number(process.env.RATE_GLOBAL || 40),     // new songs for the whole party per window
  previewMax: Number(process.env.RATE_PREVIEW || 40),   // previews per guest per window
  previewGlobalMax: Number(process.env.RATE_PREVIEW_GLOBAL || 200), // previews for the whole party
};
const MAX_QUEUED = Number(process.env.MAX_QUEUED || 20);
const DB_FILE = path.join(__dirname, 'requests.json');
const COOKIE = 'party_key';

const GUEST_HOST = process.env.GUEST_HOST || null; // force the IP shown in the QR code
// Public HTTPS address (Tailscale Funnel / Cloudflare Tunnel). When set, the QR code points here
// and guests need no WiFi. start.ps1 fills it in from Tailscale automatically.
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || null;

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

/**
 * @type {Array<{id:number, source:'youtube'|'soundcloud'|'spotify'|'apple', tag:string, url:string, ip:string,
 *   createdAt:string, status:string, title?:string, artists?:string[], durationSec?:number,
 *   file?:string, error?:string, hidden?:boolean, skipped?:boolean}>}
 */
let requests = [];
try {
  requests = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  for (const r of requests) {
    // Anything interrupted by a crash/restart goes back to the queue.
    if (r.status === 'downloading') r.status = 'queued';
    // Older versions only knew YouTube and stored the video ID as `videoId`.
    if (!r.tag && r.videoId) Object.assign(r, { source: 'youtube', tag: r.videoId });
  }
} catch { /* first run */ }
let nextId = requests.reduce((m, r) => Math.max(m, r.id), 0) + 1;

function save() {
  fs.writeFile(DB_FILE, JSON.stringify(requests, null, 2), () => {});
}

// ---------- already-downloaded check ----------

const AUDIO_EXT = /\.(m4a|mp3|aac|wav|flac|aiff?|ogg|opus|webm)$/i;

/** Files are saved as "<title> [<tag>].<ext>" (see sources.js), so the tag identifies a song. */
function findExistingFile(tag) {
  try {
    const hit = fs.readdirSync(OUT_DIR).find((f) => f.includes(`[${tag}].`) && AUDIO_EXT.test(f));
    return hit ? path.join(OUT_DIR, hit) : null;
  } catch {
    return null;
  }
}

function titleFromFile(file) {
  return path.basename(file).replace(/ \[[A-Za-z0-9_-]+\]\.[^.]+$/, '');
}

// ---------- yt-dlp arguments ----------

// Literal text inside a yt-dlp output template or --parse-metadata argument.
function ytdlpLiteral(text) {
  return String(text).replace(/%/g, '%%');
}

// Safe Windows file name part (yt-dlp only sanitizes %(fields)s, not literal text in the template).
function safeFileName(text) {
  const s = String(text)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, '');
  return s || 'song';
}

/** yt-dlp arguments for one request. */
function downloadArgs(job) {
  const common = [
    '--no-simulate',
    '-f', 'bestaudio[ext=m4a]/bestaudio',
    '-x', '--audio-format', 'm4a',
    '--embed-metadata',
    '--max-filesize', '40M',
    '--socket-timeout', '30',
    '--windows-filenames',
    '--print', 'before_dl:TITLE %(title)s',
    '--print', 'after_move:FILE %(filepath)s',
  ];

  if (SEARCH_SOURCES.has(job.source)) {
    // Spotify / Apple Music audio is DRM-protected: search YouTube for "Artist - Title" and take the
    // first result whose length is close to the original (skips live versions, extended mixes, loops...).
    const artist = (job.artists || []).join(', ');
    const name = artist ? `${artist} - ${job.title}` : job.title;
    const filter = [`duration<${MAX_DURATION_SEC}`];
    if (job.durationSec) {
      const slack = Math.max(20, Math.round(job.durationSec * 0.15));
      filter.push(`duration>${job.durationSec - slack}`, `duration<${job.durationSec + slack}`);
    }
    // Tag the file with the original title/artist instead of the YouTube video's.
    // --parse-metadata FROM:TO, FROM = "#<literal>" (template, colons escaped), TO = regex.
    const setMeta = (field, value) =>
      ['--parse-metadata', `#${ytdlpLiteral(value).replace(/:/g, '\\:')}:#(?P<${field}>.+)`];
    return [
      ...common,
      '--match-filter', filter.join(' & '),
      '--max-downloads', '1',
      ...setMeta('title', job.title),
      ...(artist ? setMeta('artist', artist) : []),
      '-o', path.join(OUT_DIR, `${ytdlpLiteral(safeFileName(name))} [${job.tag}].%(ext)s`),
      `ytsearch10:${name}`,
    ];
  }

  return [
    ...common,
    '--no-playlist',
    '--match-filter', `duration<${MAX_DURATION_SEC}`,
    '-o', path.join(OUT_DIR, `%(title).80s [${job.tag}].%(ext)s`),
    job.source === 'youtube' ? `https://www.youtube.com/watch?v=${job.tag}` : job.url,
  ];
}

// ---------- download worker ----------

let busy = false;

function processQueue() {
  if (busy) return;
  const job = requests.find((r) => r.status === 'queued');
  if (!job) return;

  // The file may have appeared since the request was queued (e.g. restart after a crash).
  const existing = findExistingFile(job.tag);
  if (existing) {
    Object.assign(job, { status: 'done', file: existing, title: job.title || titleFromFile(existing), skipped: true });
    console.log(`[skip] #${job.id} already downloaded: ${existing}`);
    save();
    return processQueue();
  }

  busy = true;
  job.status = 'downloading';
  save();

  const proc = spawn(YTDLP, downloadArgs(job), { windowsHide: true });
  const killTimer = setTimeout(() => {
    proc.kill();                                  // SIGKILL on Windows; 'close' then runs finish()
    setTimeout(() => proc.kill('SIGKILL'), 3000); // in case it ignores the first signal
    finish('download timed out');
  }, DOWNLOAD_TIMEOUT_MS);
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
    clearTimeout(killTimer);
    const f = stdout.match(/^FILE (.+)$/m);
    if (!err && f) {
      job.status = 'done';
      job.file = f[1].trim();
    } else {
      job.status = 'failed';
      const all = stdout + stderr;
      if (err) job.error = err;
      else if (SEARCH_SOURCES.has(job.source) && !/ERROR/.test(stderr)) job.error = 'no matching song found on YouTube';
      else if (/does not pass filter/i.test(all)) job.error = `longer than ${MAX_DURATION_SEC / 60} min`;
      else if (/larger than max/i.test(all)) job.error = 'file too large';
      else job.error = stderr.split(/\r?\n/).filter((l) => /ERROR/.test(l)).pop() || 'download failed';
    }
    console.log(`[${job.status}] #${job.id} ${job.title || job.url}${job.error || ''}`);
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
// DEBUG_TUNNEL=1 logs every request that comes through the tunnel (to check the guest IP header).
guest.use((req, res, next) => {
  if (process.env.DEBUG_TUNNEL && viaTunnel(req)) {
    const raw = req.headers['cf-connecting-ip'] ? `CF-Connecting-IP ${req.headers['cf-connecting-ip']}` : `X-Forwarded-For ${req.headers['x-forwarded-for']}`;
    console.log(`[tunnel] ${req.method} ${req.path} guest IP ${clientIp(req)} (${raw})`);
  }
  if (req.query.k !== undefined) {
    if (!keyOk(req.query.k)) return res.status(403).send(LOCKED_PAGE);
    const https = viaTunnel(req) && req.headers['x-forwarded-proto'] === 'https';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE}=${encodeURIComponent(partyKey)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${https ? '; Secure' : ''}`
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
const previewHits = new Map(); // ip -> timestamps of previews
let previewGlobalHits = [];      // timestamps of all previews

function socketIp(req) {
  return (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

// The HTTPS tunnel (Tailscale Funnel / Cloudflare Tunnel) runs on this laptop and connects from
// 127.0.0.1, so only then are its forwarded headers trusted. Guests on the WiFi connect directly.
function viaTunnel(req) {
  const ip = socketIp(req);
  return ip === '127.0.0.1' || ip === '::1';
}

let warnedNoForwardedIp = false;
function clientIp(req) {
  if (!viaTunnel(req)) return socketIp(req);
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  // Proxies append the address they saw, so the last entry is the one the tunnel added.
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (xff.length) return xff[xff.length - 1];
  if (!warnedNoForwardedIp) {
    warnedNoForwardedIp = true;
    console.warn('[warn] tunnel sends no client IP header: per-guest rate limits are shared by everyone');
  }
  return socketIp(req);
}

function activeRequest(tag) {
  return requests.find((r) => r.tag === tag && r.status !== 'failed');
}

// Preview (title + thumbnail) before sending, via oEmbed / Spotify embed data / iTunes lookup. Cached, no download.
guest.get('/api/preview', async (req, res) => {
  // Each preview can trigger an outbound lookup, so cap it like requests: a guest with the key can't
  // loop it to hammer YouTube/Spotify/etc from this laptop's IP.
  const ip = clientIp(req);
  const now = Date.now();
  const mine = prune(previewHits.get(ip) || [], now, RATE_LIMIT.windowMs);
  mine.push(now);
  previewHits.set(ip, mine);
  previewGlobalHits = prune(previewGlobalHits, now, RATE_LIMIT.windowMs);
  if (mine.length > RATE_LIMIT.previewMax || previewGlobalHits.length >= RATE_LIMIT.previewGlobalMax) {
    return res.status(429).json({ error: 'Slow down a moment, then try again.' });
  }
  previewGlobalHits.push(now);

  const song = await parseInput(req.query.url);
  if (song.error) return res.status(400).json({ error: song.error });
  const meta = await getMeta(song);
  if (meta.notFound) return res.status(404).json({ error: "Can't find that song. Is it private or deleted?" });
  res.json({
    source: song.source,
    url: song.url,
    tag: song.tag,
    title: meta.title || null,
    author: meta.author || null,
    thumb: meta.thumb || null,
    tooLong: !!(meta.durationSec && meta.durationSec >= MAX_DURATION_SEC),
    alreadyRequested: !!activeRequest(song.tag),
  });
});

function prune(list, now, windowMs) {
  return list.filter((t) => now - t < windowMs);
}

guest.post('/api/request', async (req, res) => {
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

  const song = await parseInput(req.body && req.body.url);
  if (song.error) return res.status(400).json({ error: song.error });

  // Skip songs already requested (queued / downloading / done).
  const dup = activeRequest(song.tag);
  if (dup) {
    const msg = dup.status === 'done' ? 'The DJ already has this one!' : 'Already on the list!';
    return res.json({ ok: true, duplicate: true, message: msg });
  }

  // Spotify / Apple Music songs are looked up on YouTube by title + artist, so those are needed up front.
  let meta = {};
  const searched = SEARCH_SOURCES.has(song.source);
  if (searched) {
    const name = SOURCE_NAMES[song.source];
    meta = await getMeta(song);
    if (meta.notFound) return res.status(404).json({ error: `Can't find that song on ${name}.` });
    if (!meta.title) return res.status(503).json({ error: `Couldn't reach ${name}, try again in a moment.` });
    if (meta.durationSec && meta.durationSec >= MAX_DURATION_SEC) {
      return res.status(400).json({ error: `That song is longer than ${MAX_DURATION_SEC / 60} minutes.` });
    }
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
    source: song.source,
    tag: song.tag,
    url: song.url,
    ...(searched ? { title: meta.title, artists: meta.artists, durationSec: meta.durationSec } : {}),
    ip,
    createdAt: new Date().toISOString(),
    status: 'queued',
  };

  // Skip the download if the file is already in the folder (e.g. from an earlier run).
  const existing = findExistingFile(song.tag);
  if (existing) {
    r.status = 'done';
    r.file = existing;
    r.title = r.title || titleFromFile(existing);
    r.skipped = true;
  }
  // A previously failed request for the same song gets replaced by the new one.
  requests = requests.filter((x) => !(x.tag === song.tag && x.status === 'failed'));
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

// Points at PUBLIC_URL (works on mobile data) when set. /qr?ip=192.168.x.x forces a WiFi-only QR code
// for that network card instead (e.g. no internet at the venue).
dj.get('/qr', async (req, res) => {
  const ips = lanIps();
  const ip = ips.includes(req.query.ip) ? req.query.ip : null;
  const isPublic = PUBLIC_URL && !ip;
  const base = isPublic ? PUBLIC_URL : lanUrl(ip);
  const pageSvg = await QRCode.toString(`${base}/?k=${partyKey}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  const links = [
    ...(PUBLIC_URL ? [`<a href="/qr">Internet (no WiFi needed)</a>`] : []),
    ...ips.map((x) => `<a href="/qr?ip=${x}">WiFi ${x}</a>`),
  ];
  const others = links.length > 1 ? `<p class="small">Other QR codes: ${links.join(' · ')}</p>` : '';
  const note = isPublic
    ? 'Works on mobile data or any WiFi. Just point the phone camera at the code.'
    : 'Guests must be on the same WiFi as this laptop.';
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
  <p class="small">${note}</p>
  ${others}
</body></html>`);
});

// ---------- start ----------

guest.listen(GUEST_PORT, '0.0.0.0', () => {
  console.log(`Guest page:  http://localhost:${GUEST_PORT}  (LAN: ${lanUrl()})`);
  if (PUBLIC_URL) console.log(`Public page: ${PUBLIC_URL}`);
});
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
