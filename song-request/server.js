// Party song request server, as a library LEDroom runs (Song Requests tab).
// Guest app: the request page phones open from the QR code (port `guestPort`,
// all interfaces, optionally published by a tunnel). The DJ side is not an HTTP
// app any more: LEDroom calls the functions returned by createSongRequestServer.

const express = require('express');
const QRCode = require('qrcode');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseInput, getMeta, SEARCH_SOURCES } = require('./sources');
const { guestLang, translate } = require('./i18n');

const SOURCE_NAMES = { youtube: 'YouTube', soundcloud: 'SoundCloud', spotify: 'Spotify', apple: 'Apple Music' };
const RATE_WINDOW_MS = 10 * 60 * 1000;
const NIGHT_MS = 12 * 3600 * 1000; // a library song can be asked for once per night (more asks = votes)
const COOKIE = 'party_key';
const DEVICE_COOKIE = 'party_dev';
const IP_CAP = 30; // accepted requests per IP per window, across all phones behind it
const DEVICE_IDS_PER_IP = 40; // new device IDs per IP per window (a carrier IP may be many phones)
const VOTES_PER_IP = 5; // votes per song from one IP (stops one phone with fresh cookies stuffing votes)
const AUDIO_EXT = /\.(m4a|mp3|aac|wav|flac|aiff?|ogg|opus|webm)$/i;
// yt-dlp's work files: "<name> [tag].m4a.part", "<name> [tag].temp.m4a" (ffmpeg), "*.ytdl"
const WORK_FILE = /\]\.(temp\.|f\d+\.)|\.(part|ytdl)$|\.part-Frag/i;

const lockedPage = (req) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Song requests</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;
font-family:system-ui,sans-serif;background:linear-gradient(160deg,#2a0845,#6441a5);color:#fff;padding:24px}</style>
</head><body><div><h1>🔒</h1><p>${translate('Scan the QR code at the party to request a song.', guestLang(req))}</p></div></body></html>`;

/** Defaults of every setting (see index.d.ts SongRequestSettings). */
const DEFAULT_SETTINGS = {
  outDir: process.platform === 'win32' ? 'D:\\Music\\PartyRequests' : path.join(os.homedir(), 'Music', 'PartyRequests'),
  guestPort: 3000,
  tunnel: 'tailscale',
  publicUrl: '',
  guestHost: '',
  maxDurationSec: 600,
  rateMax: 5,
  rateAttempts: 15,
  rateGlobal: 40,
  ratePreview: 40,
  ratePreviewGlobal: 200,
  maxQueued: 20,
  downloadTimeoutSec: 300,
  ytdlp: 'yt-dlp',
  rateLibrary: 5,
  alertOverlay: true,
};

function newPartyKey() {
  return crypto.randomBytes(12).toString('base64url');
}

function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

function prune(list, now, windowMs) {
  return list.filter((t) => now - t < windowMs);
}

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

function titleFromFile(file) {
  return path.basename(file).replace(/ \[[A-Za-z0-9_-]+\]\.[^.]+$/, '');
}

// Kills a download and what it started: yt-dlp runs ffmpeg for the m4a conversion, and killing
// only yt-dlp leaves ffmpeg writing into the download folder.
function killTree(proc) {
  if (!proc.pid || proc.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => proc.kill());
  } else {
    try {
      process.kill(-proc.pid, 'SIGKILL'); // its own process group (spawned detached)
    } catch {
      proc.kill('SIGKILL');
    }
  }
}

function lanIps() {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  // Normal WiFi/LAN ranges first, VPN ranges (e.g. Tailscale 100.x) last.
  const lan = (x) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x);
  return [...ips.filter(lan), ...ips.filter((x) => !lan(x))];
}

/**
 * @param {object} o
 * @param {object} o.settings     SongRequestSettings (missing fields take DEFAULT_SETTINGS)
 * @param {string} o.partyKey     secret key inside the QR code ('' = make one, reported via onPartyKey)
 * @param {(key: string) => void} o.onPartyKey  persist a new key
 * @param {string} o.dataFile     JSON file the request list is kept in
 * @param {string} o.webDist      built guest page (song-request/web/dist)
 * @param {(msg: string) => void} [o.log]
 */
function createSongRequestServer(o) {
  const s = { ...DEFAULT_SETTINGS, ...o.settings };
  const log = o.log || ((m) => console.log(m));
  const OUT_DIR = String(s.outDir).replace(/^~(?=$|[\/\\])/, os.homedir());
  const PUBLIC_URL = String(s.publicUrl || '').trim().replace(/\/+$/, '') || null;
  const MAX_DURATION_SEC = Number(s.maxDurationSec);
  // A hung download (stalled network, yt-dlp waiting) would otherwise freeze the serial queue forever.
  const DOWNLOAD_TIMEOUT_MS = Number(s.downloadTimeoutSec) * 1000;
  const RATE = {
    max: Number(s.rateMax),                     // new songs per guest per window
    maxAttempts: Number(s.rateAttempts),        // any submit per guest per window
    globalMax: Number(s.rateGlobal),            // new songs for the whole party per window
    previewMax: Number(s.ratePreview),          // previews per guest per window
    previewGlobalMax: Number(s.ratePreviewGlobal), // previews for the whole party
    library: Number(s.rateLibrary),             // songs from the DJ's library per guest per window
  };
  const onRequest = o.onRequest || (() => undefined);

  // The song of a request is known (LEDroom adds it to tonight's Spotify playlist): at once for
  // Spotify / Apple Music links and library picks, after the download for YouTube / SoundCloud
  // (the title comes from yt-dlp). Once per request and run.
  const readySent = new Set();
  // The request's audio file exists (a library pick's own file, a finished download): LEDroom adds
  // it to the rekordbox request playlist through StemMixer.
  function fileReady(r) {
    if (!o.onFile || !r.file) return;
    try {
      o.onFile({ id: r.id, file: r.file });
    } catch (e) {
      log(`[warn] onFile failed: ${e.message}`);
    }
  }

  function ready(r) {
    if (!o.onReady || readySent.has(r.id) || !r.title) return;
    readySent.add(r.id);
    try {
      o.onReady({
        id: r.id,
        source: r.source,
        tag: r.tag,
        title: r.title,
        artists: r.artists && r.artists.length ? r.artists : r.uploader ? [r.uploader] : [],
        durationSec: r.durationSec || null,
        key: r.key || null,
      });
    } catch (e) {
      log(`[warn] onReady failed: ${e.message}`);
    }
  }
  const MAX_QUEUED = Number(s.maxQueued);
  const GUEST_PORT = Number(s.guestPort);
  const GUEST_HOST = s.guestHost || null;
  const webDist = o.webDist;

  let partyKey = String(o.partyKey || '').trim();
  if (!partyKey) {
    partyKey = newPartyKey();
    o.onPartyKey(partyKey);
  }
  function keyOk(k) {
    const a = Buffer.from(String(k || ''));
    const b = Buffer.from(partyKey);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // ---------- state ----------

  /** @type {Array<import('./index').SongRequest & {ip: string, durationSec?: number, hidden?: boolean}>} */
  let requests = [];
  try {
    requests = JSON.parse(fs.readFileSync(o.dataFile, 'utf8'));
    for (const r of requests) {
      // Anything interrupted by a crash/restart goes back to the queue.
      if (r.status === 'downloading') r.status = 'queued';
      // Older versions only knew YouTube and stored the video ID as `videoId`.
      if (!r.tag && r.videoId) Object.assign(r, { source: 'youtube', tag: r.videoId });
    }
  } catch { /* first run */ }
  let nextId = requests.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  // Guests' IPs and device IDs are only needed during the night (limits, votes): requests older
  // than that keep the song, not who asked.
  function scrubOld() {
    const now = Date.now();
    let changed = false;
    for (const r of requests) {
      if (now - Date.parse(r.createdAt) < NIGHT_MS) continue;
      if (r.ip !== undefined || r.guest !== undefined || r.voters !== undefined || r.voterIps !== undefined) {
        delete r.ip;
        delete r.guest;
        delete r.voters;
        delete r.voterIps;
        changed = true;
      }
    }
    return changed;
  }
  if (scrubOld()) save();

  let paused = !!o.paused;
  let party = String(o.party || '').trim();

  // Synchronous: async writes can finish out of order (an older list overwriting a newer one),
  // and a restart must find the stopped instance's last state on disk. The file is small.
  function save() {
    try {
      fs.mkdirSync(path.dirname(o.dataFile), { recursive: true });
      fs.writeFileSync(o.dataFile, JSON.stringify(requests, null, 2));
    } catch (e) {
      log(`[warn] request list not saved: ${e.message}`);
    }
  }

  /** Files are saved as "<title> [<tag>].<ext>" (see sources.js), so the tag identifies a song. */
  function findExistingFile(tag) {
    try {
      const hit = fs
        .readdirSync(OUT_DIR)
        .find((f) => f.includes(`[${tag}].`) && AUDIO_EXT.test(f) && !WORK_FILE.test(f));
      return hit ? path.join(OUT_DIR, hit) : null;
    } catch {
      return null;
    }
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
      '--print', 'before_dl:DURATION %(duration)s',
      '--print', 'before_dl:UPLOADER %(artist,creator,uploader)s',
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
  let stopped = false;
  let currentProc = null;
  let cleanup = Promise.resolve(); // removal of an unfinished download's files

  // Files an unfinished download left (killed, timed out, failed): the half-written song and
  // yt-dlp's work files. A file that is only half converted would otherwise count as
  // "already downloaded" later. Retried briefly: ffmpeg may still hold a file while it dies.
  async function removeUnfinished(tag) {
    for (let attempt = 0; attempt < 20; attempt++) {
      let left = [];
      try {
        left = fs.readdirSync(OUT_DIR).filter((f) => f.includes(`[${tag}].`));
      } catch {
        return;
      }
      for (const f of left) {
        try {
          fs.unlinkSync(path.join(OUT_DIR, f));
        } catch {
          /* still open: next attempt */
        }
      }
      if (!fs.readdirSync(OUT_DIR).some((f) => f.includes(`[${tag}].`))) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    log(`[warn] could not remove the unfinished download of ${tag} from ${OUT_DIR}`);
  }

  function processQueue() {
    if (busy || stopped) return;
    const job = requests.find((r) => r.status === 'queued');
    if (!job) return;

    // The file may have appeared since the request was queued (e.g. restart after a crash).
    const existing = findExistingFile(job.tag);
    if (existing) {
      Object.assign(job, { status: 'done', file: existing, title: job.title || titleFromFile(existing), skipped: true });
      log(`[skip] #${job.id} already downloaded: ${existing}`);
      save();
      ready(job);
      fileReady(job);
      return processQueue();
    }

    busy = true;
    job.status = 'downloading';
    save();

    const proc = spawn(s.ytdlp || 'yt-dlp', downloadArgs(job), {
      windowsHide: true,
      // own process group on macOS/Linux, so killTree reaches ffmpeg too
      detached: process.platform !== 'win32',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    currentProc = proc;
    // Decode as a stream: joining raw chunks breaks accented characters split across two chunks.
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    const killTimer = setTimeout(() => {
      killTree(proc);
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
      // for the Spotify lookup of a YouTube / SoundCloud song (not saved: only needed once)
      const dur = stdout.match(/^DURATION (\d+(?:\.\d+)?)$/m);
      if (dur && !job.durationSec) job.durationSec = Math.round(Number(dur[1]));
      const u = stdout.match(/^UPLOADER (.+)$/m);
      if (u && !job.uploader && u[1].trim() !== 'NA') job.uploader = u[1].trim();
    });
    proc.stderr.on('data', (d) => (stderr += d));

    let finished = false;
    const finish = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(killTimer);
      currentProc = null;
      const f = stdout.match(/^FILE (.+)$/m);
      if (stopped && !f) {
        job.status = 'queued'; // server stopped mid-download: try again on the next start
      } else if (!err && f) {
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
      log(`[${job.status}] #${job.id} ${job.title || job.url}${job.error ? ` ${job.error}` : ''}`);
      save();
      if (job.status === 'done') {
        ready(job);
        fileReady(job);
      }
      const next = () => {
        busy = false;
        processQueue();
      };
      if (job.status === 'done') return next();
      // the next download waits until the files of this one are gone (a retry of the same song
      // would otherwise lose its fresh files to the cleanup)
      cleanup = removeUnfinished(job.tag).then(next);
    };

    proc.on('error', (e) => finish(e.code === 'ENOENT' ? 'yt-dlp not found (install it, see the Song Requests tab)' : e.message));
    proc.on('close', () => finish(null));
  }

  // ---------- guest app ----------

  const guest = express();
  guest.set('trust proxy', false);
  guest.disable('x-powered-by');
  guest.use(express.json({ limit: '4kb' }));

  // Replies in the guest's language: Hungarian phones get Hungarian messages (see i18n.js).
  guest.use((req, res, next) => {
    const lang = guestLang(req);
    if (lang === 'en') return next();
    const json = res.json.bind(res);
    res.json = (body) => {
      if (body && typeof body === 'object') {
        if (body.error) body = { ...body, error: translate(body.error, lang) };
        if (body.message) body = { ...body, message: translate(body.message, lang) };
      }
      return json(body);
    };
    next();
  });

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
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
    if (!warnedNoForwardedIp) {
      warnedNoForwardedIp = true;
      log('[warn] tunnel sends no client IP header: per-guest rate limits are shared by everyone');
    }
    return socketIp(req);
  }

  // Device IDs are signed by this server ("<id>.<mac>"), so a guest can't make up IDs to stuff
  // votes or dodge limits; a new ID comes only from the server, and only DEVICE_IDS_PER_IP per IP
  // per window (clearing cookies in a loop stops there, a carrier IP with many phones still works).
  // keyed by the QR key: survives a server restart (settings saved) and ends with a new QR key
  const deviceMac = (id) => crypto.createHmac('sha256', partyKey).update(id).digest('base64url').slice(0, 16);
  const issuedIds = new Map(); // ip -> timestamps of device IDs handed out

  function deviceOf(req) {
    const m = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{16})$/.exec(readCookie(req, DEVICE_COOKIE) || '');
    if (!m) return null;
    const a = Buffer.from(m[2]);
    const b = Buffer.from(deviceMac(m[1]));
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? m[1] : null;
  }

  /** A new signed device ID for this IP, or null when it got too many lately. */
  function newDeviceId(req) {
    const ip = clientIp(req);
    const now = Date.now();
    const list = prune(issuedIds.get(ip) || [], now, RATE_WINDOW_MS);
    if (list.length >= DEVICE_IDS_PER_IP) return null;
    list.push(now);
    issuedIds.set(ip, list);
    const id = crypto.randomBytes(12).toString('base64url');
    return `${id}.${deviceMac(id)}`;
  }

  /**
   * Who a guest is for limits and votes: the phone's device cookie, else (no cookie yet, cookies
   * blocked) the IP. Clearing cookies gets a guest a new ID, so ipCapped() still bounds one network.
   */
  function guestId(req) {
    const d = deviceOf(req);
    return d ? `d:${d}` : `ip:${clientIp(req)}`;
  }

  /** Requests from one IP per window, whatever the cookies say (a carrier IP is many phones: generous). */
  function ipCapped(ip, now) {
    return (
      requests.filter((r) => r.ip === ip && !r.skipped && now - Date.parse(r.createdAt) < RATE_WINDOW_MS).length >=
      IP_CAP
    );
  }
  const ipCappedError = { error: 'Lots of requests from your network right now, try again in a few minutes.' };

  // Gate: the QR code links to /?k=<key>. First visit stores the key in a cookie and redirects to a
  // clean URL (so screenshots of the page don't leak it). No valid key => locked page / 403.
  guest.use((req, res, next) => {
    const https = viaTunnel(req) && req.headers['x-forwarded-proto'] === 'https';
    const cookieAttrs = `Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${https ? '; Secure' : ''}`;
    // The phone's own ID (limits and votes): many phones on mobile data share one carrier IP.
    const deviceCookie = () => {
      if (deviceOf(req)) return [];
      const id = newDeviceId(req);
      return id ? [`${DEVICE_COOKIE}=${id}; ${cookieAttrs}`] : [];
    };
    if (req.query.k !== undefined) {
      if (!keyOk(req.query.k)) return res.status(403).send(lockedPage(req));
      res.setHeader('Set-Cookie', [`${COOKIE}=${encodeURIComponent(partyKey)}; ${cookieAttrs}`, ...deviceCookie()]);
      return res.redirect(302, '/');
    }
    if (keyOk(readCookie(req, COOKIE))) {
      const dev = deviceCookie();
      if (dev.length) res.setHeader('Set-Cookie', dev);
      return next();
    }
    if (req.path.startsWith('/api/')) {
      return res.status(403).json({ error: 'Scan the QR code at the party to request a song.' });
    }
    res.status(403).send(lockedPage(req));
  });

  guest.use(express.static(webDist, { index: 'index.html' }));

  // What the page shows around the box: the party's name, and whether requests are paused.
  guest.get('/api/info', (req, res) => res.json({ party, paused }));

  // Paused by the DJ: the page stays up, nothing new is searched or sent.
  const pausedError = { error: 'Requests are paused right now.', paused: true };
  guest.use(['/api/request', '/api/preview', '/api/catalog'], (req, res, next) =>
    paused ? res.status(423).json(pausedError) : next()
  );

  const hits = new Map();        // ip -> timestamps of attempts
  let globalHits = [];           // timestamps of all accepted requests
  const previewHits = new Map(); // ip -> timestamps of previews
  let previewGlobalHits = [];    // timestamps of all previews

  // Guests whose last attempt left the window: forget them, so the maps don't grow all night.
  function pruneMaps() {
    const now = Date.now();
    for (const map of [hits, previewHits, catalogHits, issuedIds]) {
      for (const [ip, list] of map) {
        const kept = prune(list, now, RATE_WINDOW_MS);
        if (kept.length) map.set(ip, kept);
        else map.delete(ip);
      }
    }
  }
  const pruneTimer = setInterval(() => {
    pruneMaps();
    if (scrubOld()) save();
  }, RATE_WINDOW_MS);
  pruneTimer.unref();

  function activeRequest(tag) {
    return requests.find((r) => r.tag === tag && r.status !== 'failed');
  }

  // Preview (title + thumbnail) before sending, via oEmbed / Spotify embed data / iTunes lookup. Cached, no download.
  guest.get('/api/preview', async (req, res) => {
    // Each preview can trigger an outbound lookup, so cap it like requests: a guest with the key can't
    // loop it to hammer YouTube/Spotify/etc from this laptop's IP.
    const who = guestId(req);
    const now = Date.now();
    const mine = prune(previewHits.get(who) || [], now, RATE_WINDOW_MS);
    mine.push(now);
    previewHits.set(who, mine);
    previewGlobalHits = prune(previewGlobalHits, now, RATE_WINDOW_MS);
    if (mine.length > RATE.previewMax || previewGlobalHits.length >= RATE.previewGlobalMax) {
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

  guest.post('/api/request', async (req, res) => {
    const ip = clientIp(req);
    const who = guestId(req);
    const now = Date.now();

    // Per-guest limits: every attempt counts toward maxAttempts (stops link spamming / guessing),
    // accepted new songs count toward max.
    const attempts = prune(hits.get(who) || [], now, RATE_WINDOW_MS);
    attempts.push(now);
    hits.set(who, attempts);
    if (attempts.length > RATE.maxAttempts) {
      return res.status(429).json({ error: 'Slow down! Too many tries, wait a few minutes.' });
    }
    // Library songs cost no download: they have their own limit (rateLibrary).
    if (req.body && req.body.trackId !== undefined) {
      return requestFromLibrary(res, String(req.body.trackId).slice(0, 40), ip, who, now);
    }
    if (ipCapped(ip, now)) return res.status(429).json(ipCappedError);

    const accepted = requests.filter(
      (r) =>
        guestOf(r) === who && !r.skipped && r.source !== 'library' && now - Date.parse(r.createdAt) < RATE_WINDOW_MS
    ).length;
    if (accepted >= RATE.max) {
      return res.status(429).json({
        error: `You already requested ${RATE.max} songs, give the others a chance! Try again in a few minutes.`,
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

    // A song the DJ already has: a library pick instead of a download (votes, played tonight).
    const owned = await ownedTrack(song, meta);
    if (owned) return requestFromLibrary(res, owned, ip, who, now);

    // Party-wide limits (protect bandwidth / disk even if many guests spam at once).
    globalHits = prune(globalHits, now, RATE_WINDOW_MS);
    if (globalHits.length >= RATE.globalMax) {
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
      guest: who,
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
    log(`[request] #${r.id} ${r.url}${r.skipped ? ' (already downloaded)' : ''}`);
    onRequest({ id: r.id, source: r.source, title: r.title || r.url, artists: r.artists || [], votes: 1 });
    if (searched || r.skipped) ready(r);
    if (r.skipped) fileReady(r);
    processQueue();
    res.json({ ok: true, message: r.skipped ? 'The DJ already has this one!' : 'Got it! The DJ has your song.' });
  });

  // ---------- the DJ's library (catalog) ----------

  const catalog = o.catalog || null;
  const catalogHits = new Map(); // ip -> timestamps of catalog searches
  const CATALOG_MAX = 300;       // searches per guest per window (the page searches as the guest types)
  const CATALOG_MIN_CHARS = 2;   // a search starts at 2 characters ("U2")

  guest.get('/api/catalog', async (req, res) => {
    if (!catalog) return res.status(404).json({ error: 'The DJ has not shared a library.' });
    const who = guestId(req);
    const now = Date.now();
    const mine = prune(catalogHits.get(who) || [], now, RATE_WINDOW_MS);
    mine.push(now);
    catalogHits.set(who, mine);
    if (mine.length > CATALOG_MAX) return res.status(429).json({ error: 'Slow down a moment, then try again.' });
    // same minimum as the guest page (MIN_SEARCH_CHARS): shorter = the default list
    let q = String(req.query.q || '').trim().slice(0, 100);
    if (q.length < CATALOG_MIN_CHARS) q = '';
    const offset = Math.max(0, Math.min(100000, Number(req.query.offset) || 0));
    const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 30));
    try {
      res.json(await catalog.search(q, offset, limit));
    } catch (e) {
      log(`[warn] catalog search failed: ${e.message}`);
      res.status(503).json({ error: "The DJ's library is not available right now." });
    }
  });

  /** The guest a request came from (older requests only know the IP). */
  function guestOf(r) {
    return r.guest || `ip:${r.ip}`;
  }

  /**
   * The library track a pasted link is, when LEDroom is sure (title, artist and length match), so
   * it becomes a library pick instead of a download. Null without a catalog or on any doubt.
   */
  async function ownedTrack(song, meta) {
    if (!catalog || !catalog.match) return null;
    try {
      const m = meta.title ? meta : await getMeta(song);
      if (!m || !m.title) return null;
      return await catalog.match({
        source: song.source,
        title: m.title,
        artists: m.artists && m.artists.length ? m.artists : m.author ? [m.author] : [],
        durationSec: m.durationSec || null,
      });
    } catch (e) {
      log(`[warn] library match failed: ${e.message}`);
      return null;
    }
  }

  // A song from the DJ's own collection: nothing to download, it goes on the list as done.
  async function requestFromLibrary(res, id, ip, who, now) {
    if (!catalog) return res.status(404).json({ error: 'The DJ has not shared a library.' });
    let track;
    try {
      track = await catalog.get(id);
    } catch (e) {
      log(`[warn] catalog lookup failed: ${e.message}`);
      return res.status(503).json({ error: "The DJ's library is not available right now." });
    }
    if (!track) return res.status(404).json({ error: "That song isn't in the DJ's library." });
    if (track.played) return res.status(409).json({ error: 'The DJ already played that one tonight!' });
    const tag = `rb-${id}`;

    // Asked for again tonight (the list is kept across parties; a hidden request is done with):
    // one more vote, once per guest.
    const dup = requests.find((r) => r.tag === tag && !r.hidden && now - Date.parse(r.createdAt) < NIGHT_MS);
    if (dup) {
      dup.voters = dup.voters || [guestOf(dup)];
      dup.voterIps = dup.voterIps || (dup.ip ? [dup.ip] : []);
      // one network can't push a song up alone: at most VOTES_PER_IP votes per song from one IP
      const fromIp = dup.voterIps.filter((x) => x === ip).length;
      if (dup.voters.includes(who) || fromIp >= VOTES_PER_IP) {
        return res.json({ ok: true, duplicate: true, message: 'You already asked for this one!' });
      }
      dup.voters.push(who);
      dup.voterIps.push(ip);
      dup.votes = dup.voters.length;
      dup.votedAt = new Date(now).toISOString();
      save();
      log(`[vote] #${dup.id} ${dup.title} x${dup.votes}`);
      // no alert for votes (only new requests pop up over rekordbox); LEDroom reorders the playlist
      if (o.onVote) o.onVote({ id: dup.id, votes: dup.votes });
      return res.json({
        ok: true,
        duplicate: true,
        message: `Others want it too: ${dup.votes} requests now. The DJ sees that!`,
      });
    }

    const mine = requests.filter(
      (r) => r.source === 'library' && guestOf(r) === who && now - Date.parse(r.createdAt) < RATE_WINDOW_MS
    ).length;
    if (mine >= RATE.library) {
      return res.status(429).json({
        error: `You already picked ${RATE.library} songs, give the others a chance! Try again in a few minutes.`,
      });
    }
    if (ipCapped(ip, now)) return res.status(429).json(ipCappedError);
    globalHits = prune(globalHits, now, RATE_WINDOW_MS);
    if (globalHits.length >= RATE.globalMax) {
      return res.status(429).json({ error: 'The DJ is swamped right now, try again in a few minutes.' });
    }
    globalHits.push(now);
    const r = {
      id: nextId++,
      source: 'library',
      tag,
      url: '',
      title: track.title,
      artists: track.artist ? [track.artist] : [],
      key: track.key,
      bpm: track.bpm,
      file: track.file,
      ip,
      guest: who,
      createdAt: new Date().toISOString(),
      status: 'done',
    };
    requests.push(r);
    save();
    log(`[request] #${r.id} from the library: ${track.artist ? `${track.artist} - ` : ''}${track.title}`);
    onRequest({ id: r.id, source: r.source, title: r.title, artists: r.artists, votes: 1 });
    ready(r);
    fileReady(r);
    res.json({ ok: true, message: 'Got it! The DJ has your song.' });
  }

  // ---------- DJ functions (called by LEDroom) ----------

  function lanUrl(ip) {
    return `http://${ip || GUEST_HOST || lanIps()[0] || 'localhost'}:${GUEST_PORT}`;
  }

  /** Requests the DJ has not hidden, newest first (the guest IP stays private). */
  function listRequests() {
    return {
      outDir: OUT_DIR,
      requests: requests
        .filter((r) => !r.hidden)
        .slice()
        .reverse()
        .map(
          ({ ip: _ip, guest: _g, hidden: _hidden, durationSec: _d, videoId: _v, voters: _voters, voterIps: _vi, uploader: _u, ...r }) => r
        ),
    };
  }

  function hide(id) {
    const r = requests.find((x) => x.id === id);
    if (r) { r.hidden = true; save(); }
  }

  function setPaused(on) {
    paused = !!on;
    log(paused ? '[paused] requests paused' : '[paused] requests open again');
  }

  function setParty(name) {
    party = String(name || '').trim();
  }

  /** What became of the request on Spotify (shown in the DJ's list). */
  /** What became of the request in the rekordbox playlist (shown in the DJ's list). */
  function setRekordbox(id, info) {
    const r = requests.find((x) => x.id === id);
    if (r) { r.rekordbox = info; save(); }
  }

  function setSpotify(id, info) {
    const r = requests.find((x) => x.id === id);
    if (r) { r.spotify = info; save(); }
  }

  function retry(id) {
    const r = requests.find((x) => x.id === id);
    if (r && r.status === 'failed') { r.status = 'queued'; delete r.error; save(); processQueue(); }
  }

  // New key = old QR codes / shared links stop working. Guests must scan the new QR code.
  function rotateKey() {
    partyKey = newPartyKey();
    o.onPartyKey(partyKey);
    log('[key] rotated, old QR codes no longer work');
  }

  // QR code pointing at PUBLIC_URL (works on mobile data) when set; `ip` forces a WiFi-only QR code
  // for that network card instead (e.g. no internet at the venue).
  async function qr(ipArg) {
    const ips = lanIps();
    const ip = ipArg && ips.includes(ipArg) ? ipArg : null;
    const isPublic = !!PUBLIC_URL && !ip;
    const base = isPublic ? PUBLIC_URL : lanUrl(ip);
    const svg = await QRCode.toString(`${base}/?k=${partyKey}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return {
      url: base,
      svg,
      isPublic,
      selectedIp: ip,
      options: [
        ...(PUBLIC_URL ? [{ label: 'Internet (no WiFi needed)', ip: null }] : []),
        ...ips.map((x) => ({ label: `WiFi ${x}`, ip: x })),
      ],
    };
  }

  // Older versions could store titles/paths with broken accents (U+FFFD). The file on disk has the
  // right name, so take title and path from it.
  function repairBrokenNames() {
    let fixed = 0;
    for (const r of requests) {
      if (!/�/.test(`${r.title || ''}${r.file || ''}`)) continue;
      const existing = findExistingFile(r.tag);
      if (!existing) continue;
      r.file = existing;
      if (!r.title || /�/.test(r.title)) r.title = titleFromFile(existing);
      fixed++;
    }
    if (fixed) {
      log(`[repair] fixed ${fixed} broken song name(s)`);
      save();
    }
  }

  // ---------- start / stop ----------

  let server = null;
  const sockets = new Set();

  function start() {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    if (!fs.existsSync(path.join(webDist, 'index.html'))) {
      log(`[warn] guest page not built (${webDist}): run \`pnpm --filter song-request-web build\``);
    }
    repairBrokenNames();
    return new Promise((resolve, reject) => {
      const srv = guest.listen(GUEST_PORT, '0.0.0.0');
      srv.once('error', reject);
      srv.once('listening', () => {
        server = srv;
        srv.on('connection', (sock) => {
          sockets.add(sock);
          sock.on('close', () => sockets.delete(sock));
        });
        log(`guest page on port ${GUEST_PORT} (WiFi: ${lanUrl()})${PUBLIC_URL ? `, public: ${PUBLIC_URL}` : ''}; downloads to ${OUT_DIR}`);
        processQueue();
        resolve();
      });
    });
  }

  // Resolves once the guest port is closed and a running download has exited (its job is back
  // in the queue and saved), so a new instance started right after never downloads the same song.
  function stop() {
    stopped = true;
    clearInterval(pruneTimer);
    const proc = currentProc;
    const procDone = proc
      ? new Promise((resolve) => {
          proc.once('close', resolve);
          setTimeout(resolve, 5000); // never hang a stop on a stuck process
          killTree(proc);
        })
      : Promise.resolve();
    const srv = server;
    server = null;
    const closed = srv
      ? new Promise((resolve) => {
          srv.close(() => resolve());
          for (const sock of sockets) sock.destroy(); // keep-alive connections would hold close() open
        })
      : Promise.resolve();
    // after the process: then its files are released and removed before a new instance starts
    return Promise.all([procDone, closed])
      .then(() => cleanup)
      .then(() => undefined);
  }

  return {
    start,
    stop,
    listRequests,
    hide,
    retry,
    setSpotify,
    setRekordbox,
    setPaused,
    setParty,
    isPaused: () => paused,
    rotateKey,
    qr,
    lanUrl: () => lanUrl(),
    outDir: OUT_DIR,
  };
}

module.exports = { createSongRequestServer, DEFAULT_SETTINGS };
