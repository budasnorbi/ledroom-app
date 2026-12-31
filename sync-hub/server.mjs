/**
 * The hub LEDroom's computers sync their shows through (docker-compose.yml, readme.md). It keeps
 * documents by key without looking into them; every save is a new version with a higher number.
 *   node server.mjs                 serves (SYNC_PASSWORD, PORT, DATA)
 *   node server.mjs versions [key]  lists the versions kept, newest first
 *   node server.mjs restore <rev>   makes that version the newest: every computer takes it
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const MAX_BYTES = 20 * 1024 * 1024;
/** A file: the biggest is the rekordbox database. */
const MAX_FILE_BYTES = 500 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
/** The document that names files, by their hashes. */
const LIBRARY_KEY = "rekordbox";
/** For one request, body and all: the biggest file over a slow connection (Node's own: 5 minutes). */
const REQUEST_MS = 15 * 60_000;
/** Kept of each document: the newest versions, and each computer's last one of a day. */
const KEEP_NEWEST = 10;
const KEEP_DAILY = 30;
const DAY_MS = 86_400_000;

const hash = (text) => createHash("sha256").update(text).digest();

export function openHub(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS versions (
      rev    INTEGER PRIMARY KEY AUTOINCREMENT,
      key    TEXT NOT NULL,
      at     INTEGER NOT NULL,
      source TEXT NOT NULL,
      body   BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS versions_key ON versions (key, rev);
    CREATE TABLE IF NOT EXISTS hub (id TEXT NOT NULL);
  `);
  if (!db.prepare("SELECT id FROM hub").get())
    db.prepare("INSERT INTO hub (id) VALUES (?)").run(randomUUID());
  return db;
}

export function restoreVersion(db, rev) {
  return db
    .prepare(
      "INSERT INTO versions (key, at, source, body) SELECT key, ?, 'restored', body FROM versions WHERE rev = ?"
    )
    .run(Date.now(), rev).changes;
}

async function readBody(req, max = MAX_BYTES) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > max) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** The files of the rekordbox library, each named after its content (SHA-256). */
function fileStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const at = (hash) => path.join(dir, hash);
  return {
    at,
    save(hash, data) {
      if (createHash("sha256").update(data).digest("hex") !== hash) return false;
      // under its name only once whole
      const part = `${at(hash)}.${randomUUID()}.part`;
      fs.writeFileSync(part, data, { flush: true });
      fs.renameSync(part, at(hash));
      return true;
    },
    /**
     * Gives which of `hashes` (the next version's) are missing. Drops what neither they nor
     * `current` name (a day old: not one of an upload under way). Those of `hashes` count as new
     * from here on: another computer may ask before the version that names them arrives.
     */
    keep(hashes, current) {
      const used = new Set([...hashes, ...current]);
      const here = new Set(fs.readdirSync(dir));
      for (const name of here)
        if (!used.has(name) && Date.now() - fs.statSync(at(name)).mtimeMs > DAY_MS)
          fs.rmSync(at(name));
      const now = new Date();
      return [...new Set(hashes)].filter((hash) => {
        if (here.has(hash)) fs.utimesSync(at(hash), now, now);
        return !here.has(hash);
      });
    }
  };
}

export function createHub(db, password, filesDir) {
  if (!password || password.length < 8) throw new Error("SYNC_PASSWORD needs 8 characters or more");
  const files = fileStore(filesDir);
  const wanted = hash(`Bearer ${password}`);
  const { id } = db.prepare("SELECT id FROM hub").get();
  const newest = db.prepare(
    "SELECT rev, body FROM versions WHERE key = ? ORDER BY rev DESC LIMIT 1"
  );
  const last = db.prepare("SELECT rev, at, source FROM versions ORDER BY rev DESC LIMIT 1");
  const all = db.prepare("SELECT key, MAX(rev) AS rev FROM versions GROUP BY key");
  const add = db.prepare("INSERT INTO versions (key, at, source, body) VALUES (?, ?, ?, ?)");
  const prune = db.prepare(`
    DELETE FROM versions WHERE key = :key
      AND rev NOT IN (SELECT rev FROM versions WHERE key = :key ORDER BY rev DESC LIMIT ${KEEP_NEWEST})
      AND rev NOT IN (SELECT MAX(rev) FROM versions WHERE key = :key
                      GROUP BY at / ${DAY_MS}, source ORDER BY 1 DESC LIMIT ${KEEP_DAILY})`);

  /** The files of the version the other computers get until the next one is whole. */
  const currentFiles = () => {
    const doc = newest.get(LIBRARY_KEY);
    return doc
      ? (gunzipSync(doc.body)
          .toString()
          .match(/[0-9a-f]{64}/g) ?? [])
      : [];
  };

  const handle = async (req, res) => {
    const send = (status, body = {}) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (!timingSafeEqual(hash(req.headers.authorization ?? ""), wanted)) return send(401);
    const url = new URL(req.url, "http://hub");
    if (req.method === "GET" && url.pathname === "/docs") {
      const latest = last.get() ?? null;
      const etag = `"${id}-${latest?.rev ?? 0}"`;
      if (req.headers["if-none-match"] === etag) return res.writeHead(304, { etag }).end();
      res.setHeader("etag", etag);
      return send(200, {
        hub: id,
        last: latest,
        docs: Object.fromEntries(all.all().map((d) => [d.key, d.rev]))
      });
    }
    if (req.method === "POST" && url.pathname === "/files") {
      const hashes = JSON.parse((await readBody(req)) ?? "null");
      if (!Array.isArray(hashes) || !hashes.every((h) => SHA256.test(h))) return send(400);
      return send(200, files.keep(hashes, currentFiles()));
    }
    if (url.pathname.startsWith("/files/")) {
      const name = url.pathname.slice("/files/".length);
      if (!SHA256.test(name)) return send(404);
      if (req.method === "GET") {
        if (!fs.existsSync(files.at(name))) return send(404);
        return fs
          .createReadStream(files.at(name))
          .on("error", () => res.destroy())
          .pipe(res);
      }
      if (req.method !== "PUT") return send(405);
      const data = await readBody(req, MAX_FILE_BYTES);
      if (!data) return send(413);
      return files.save(name, data) ? send(200) : send(400);
    }
    if (!url.pathname.startsWith("/docs/")) return send(404);
    const key = decodeURIComponent(url.pathname.slice("/docs/".length));
    if (req.method === "GET") {
      const doc = newest.get(key);
      if (!doc) return send(404);
      return res
        .writeHead(200, {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "x-rev": doc.rev
        })
        .end(doc.body);
    }
    if (req.method !== "PUT") return send(405);
    // kept and given back as it comes: gzipped JSON
    if (req.headers["content-encoding"] !== "gzip") return send(415);
    const body = await readBody(req);
    if (!body) return send(413);
    // nothing is awaited from here on: no other save comes in between
    if (Number(url.searchParams.get("base")) !== (newest.get(key)?.rev ?? 0)) return send(409);
    const source = String(url.searchParams.get("source") ?? "").slice(0, 100);
    const { lastInsertRowid } = add.run(key, Date.now(), source, body);
    prune.run({ key });
    return send(200, { rev: Number(lastInsertRowid) });
  };
  return createServer({ requestTimeout: REQUEST_MS }, (req, res) => {
    handle(req, res).catch((error) => {
      console.error(error);
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    });
  });
}

function main() {
  const file = process.env.DATA ?? "/data/sync.db";
  const db = openHub(file);
  const [command, arg] = process.argv.slice(2);
  if (command === "versions") {
    const rows = db
      .prepare(
        "SELECT rev, key, at, source FROM versions WHERE ?1 IS NULL OR key = ?1 ORDER BY rev DESC"
      )
      .all(arg ?? null);
    for (const { rev, key, at, source } of rows)
      console.log(`${rev}\t${new Date(at).toISOString()}\t${source}\t${key}`);
  } else if (command === "restore") {
    console.log(restoreVersion(db, Number(arg)) ? "Restored" : `No version ${arg}`);
  } else {
    const port = Number(process.env.PORT ?? 8787);
    createHub(db, process.env.SYNC_PASSWORD, path.join(path.dirname(file), "files")).listen(
      port,
      () => console.log(`LEDroom sync hub on port ${port}`)
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
