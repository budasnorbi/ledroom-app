// Versions of a song's regions to choose from (an experiment): one HTML page, LEDroom's show stays as it is.
//   node tools/show-gen/versions/build.mjs <songId> <out.html> [--all]
// <songId>.json next to this file holds the versions and the persona's ranking; --all shows also
// those the persona left out, named. The song must be analysed (run.mjs) on this computer.
import { execFileSync } from "child_process";
import fs from "fs";
import { DatabaseSync } from "node:sqlite";
import os from "os";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..", "..", "..");
const [songId, out] = process.argv.slice(2);
if (!songId || !out) throw new Error("Usage: build.mjs <songId> <out.html> [--all]");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const spec = read(path.join(here, `${songId}.json`));
const song = read(path.join(os.tmpdir(), "ledroom-show-gen", songId, "song.json"));

const userData = path.join(process.env.APPDATA, "LEDroom");
const db = new DatabaseSync(path.join(userData, "ledroom-timeline.db"), { readOnly: true });
const setting = (key) =>
  JSON.parse(db.prepare("SELECT data FROM app_settings WHERE key = ?").get(key)?.data ?? "null");
// the strip the regions' numbers refer to: the active stage's first
const stages = setting("stages");
const strip = stages.stages.find((s) => s.id === stages.activeId).deviceIds[0];
const { mac } = db.prepare("SELECT mac FROM devices WHERE id = ?").get(strip);
const { palette } = JSON.parse(
  db.prepare("SELECT data FROM song_settings WHERE songId = ?").get(songId).data
);
const regions = db
  .prepare("SELECT * FROM regions WHERE songId = ? ORDER BY startMs")
  .all(songId)
  .map((r) => ({
    id: r.id,
    label: r.label,
    startMs: r.startMs,
    endMs: r.endMs,
    layer: r.layer,
    hidden: !!r.hidden,
    effect: JSON.parse(r.effect),
    automation: r.automation ? JSON.parse(r.automation) : undefined
  }));

const store = path.join(repo, "node_modules", ".pnpm");
const esbuild = fs.readdirSync(store).find((d) => d.startsWith("esbuild@"));
const script = execFileSync(
  process.execPath,
  [
    path.join(store, esbuild, "node_modules", "esbuild", "bin", "esbuild"),
    path.join(here, "versions.ts"),
    "--bundle",
    "--format=iife",
    "--log-level=error",
    "--tsconfig=tsconfig.node.json",
    `--alias:@backend=${path.join(repo, "src", "backend")}`,
    `--alias:@render=${path.join(repo, "src", "frontend")}`
  ],
  { cwd: repo, maxBuffer: 1 << 28 }
).toString();
const data = {
  songId,
  title: song.title,
  audio: pathToFileURL(song.path).href,
  bpm: song.bpm,
  beats: song.beats.map((b) => b.ms),
  palette,
  catalog: read(path.join(userData, "wled-catalogs", `${mac}.json`)),
  regions,
  all: process.argv.includes("--all"),
  persona: spec.persona,
  palettes: spec.palettes,
  versions: spec.regions
};
const safe = (s) => s.replace(/<\/script/gi, "<\\/script");
const css = `
:root{color-scheme:dark}
body{margin:0 auto;max-width:1100px;padding:24px;background:#1c1d1f;color:#e4e5e7;font:15px/1.5 Roboto,"Segoe UI",sans-serif}
h1{font-size:22px;margin:0}h2{font-size:17px;margin:0}header p{max-width:70ch;color:#b4b6ba}
.bar{position:sticky;top:0;z-index:1;display:flex;gap:16px;align-items:center;justify-content:space-between;padding:12px 0;background:#1c1d1f}
section{padding:20px 0;border-top:1px solid #3a3c40}
.title,.foot{display:flex;gap:12px;align-items:center}.title span{color:#a3a5aa}
.versions{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px;margin:16px 0}
.version{padding:10px;border-radius:6px;background:#26282b;outline:2px solid transparent}
.version.picked{outline-color:#e8813a}
.version p{margin:8px 0 0;font-size:14px;color:#c6c8cc;min-height:1.5em}
canvas{display:block;width:100%;background:#000}.strip{height:26px;margin-bottom:6px;image-rendering:pixelated}.map{height:150px;margin-bottom:10px}
button{font:inherit;color:inherit;background:#3a3c40;border:0;border-radius:4px;padding:6px 14px;cursor:pointer}
button:hover{background:#4a4d52}button[aria-pressed=true]{background:#e8813a;color:#17181a}
button:focus-visible,input:focus-visible{outline:2px solid #e8813a;outline-offset:2px}
input{flex:1;min-width:0;font:inherit;color:inherit;background:#26282b;border:1px solid #4a4d52;border-radius:4px;padding:6px 10px}
input::placeholder{color:#a3a5aa}`;
fs.writeFileSync(
  out,
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Versions</title><style>${css}</style><body><script>const DATA=${safe(JSON.stringify(data))}</script><script>${safe(script)}</script></body></html>`
);
console.log(out);
