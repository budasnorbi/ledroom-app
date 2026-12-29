// LED show generator: analyses a song and writes a show for it into LEDroom.
//   node tools/show-gen/run.mjs <songId> [--write] [--strip "WLED-Room"]
//   node tools/show-gen/run.mjs <songId> --write --if-empty   not over a show the song has
//   node tools/show-gen/run.mjs <songId> --reuse   skips the analysis when an earlier run's is there
//   node tools/show-gen/run.mjs <songId> --write --again   another show: other effects than the song's last
//                                                          ones, the parts the DJ changed or picked stay
//   node tools/show-gen/run.mjs <songId> --write --marked   other looks only where the DJ marked it as off
//   node tools/show-gen/run.mjs <songId> --arrangement   only where the look would change: a plain color a part
//   node tools/show-gen/run.mjs <songId> --write --arranged   the full show on the arrangement in LEDroom, with
//                                                             its edges as the DJ left them
//   node tools/show-gen/run.mjs <songId> --analyse   only the analysis, for the app's curves from the music
//   node tools/show-gen/run.mjs <songId> --marks   prints the moments the DJ marked as off (M key)
//   node tools/show-gen/run.mjs --remake [songId ...]   makes every generated show the DJ has not
//                                                       edited again (or only these), after a backup;
//                                                       with --arrangement as plain colors
//   node tools/show-gen/run.mjs --report   checks every show in LEDroom and lists the weakest first
// Without --write it only prints the plan. Needs ffmpeg, and the Python venv from
// tools/show-gen/README.md (.venv-showgen, or SHOW_GEN_PYTHON for another one).
import { execFile, execFileSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";
import { writeReport } from "./report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const args = process.argv.slice(2);
const remake = args.includes("--remake");
const ids = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--strip");
const report = args.includes("--report");
const arrangement = args.includes("--arrangement");
const songId = remake ? "remake" : report ? "report" : ids[0]; // their own work folders
const write = args.includes("--write");
const only = args.filter((a) =>
  ["--if-empty", "--if-untouched", "--again", "--marked", "--arranged"].includes(a)
);
const stripName = args.includes("--strip") ? args[args.indexOf("--strip") + 1] : undefined;
if (!songId)
  throw new Error("Usage: node tools/show-gen/run.mjs <songId> [--write] [--strip name]");

const venvPython = path.join(
  repo,
  ".venv-showgen",
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python"
);
const python = process.env.SHOW_GEN_PYTHON ?? venvPython;
if (!fs.existsSync(python)) throw new Error(`No Python at ${python}: set it up (README.md)`);
// set when LEDroom starts this: it may run on another data folder than the usual one
const userData =
  process.env.LEDROOM_USER_DATA ??
  (process.platform === "win32"
    ? path.join(process.env.APPDATA, "LEDroom")
    : path.join(os.homedir(), "Library", "Application Support", "LEDroom"));
const timelineDb = path.join(userData, "ledroom-timeline.db");
const work = path.join(os.tmpdir(), "ledroom-show-gen", songId);
fs.mkdirSync(work, { recursive: true });

// two runs of one song (a terminal's and LEDroom's own) would delete each other's stems. A lock is
// left behind when its run is killed: it counts for an hour at most, its number may be another's by then
const lock = path.join(work, "run.lock");
const lockedBy = () => {
  try {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (Date.now() - fs.statSync(lock).mtimeMs > 60 * 60_000) return undefined;
    process.kill(pid, 0);
    return pid || undefined;
  } catch {
    return undefined;
  }
};
if (!args.includes("--marks")) {
  const pid = lockedBy();
  if (pid)
    throw new Error(`Already running for ${songId} (process ${pid}): try again when it is done`);
  fs.writeFileSync(lock, `${process.pid}`);
  process.on("exit", () => fs.rmSync(lock, { force: true }));
}

const run = (cmd, argv, env = {}) =>
  execFileSync(cmd, argv, {
    cwd: repo,
    // UTF-8 mode: song paths can hold any letter, and Windows consoles default to cp1252
    env: { ...process.env, TQDM_DISABLE: "1", PYTHONWARNINGS: "ignore", PYTHONUTF8: "1", ...env },
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true, // started by LEDroom, Python would open a console window over it
    maxBuffer: 1 << 28
  }).toString();
const electron = path.join(
  repo,
  "node_modules",
  "electron",
  "dist",
  process.platform === "win32" ? "electron.exe" : "Electron.app/Contents/MacOS/Electron"
);
const nodeEnv = { ELECTRON_RUN_AS_NODE: "1", NODE_PATH: path.join(repo, "node_modules") };
const asNode = (script, argv) => run(electron, [script, ...argv], nodeEnv);

// the TypeScript steps reuse the app's own code, bundled for Electron's Node (esbuild
// comes with the build tools, in pnpm's store)
const pnpmStore = path.join(repo, "node_modules", ".pnpm");
const esbuildDir = fs.readdirSync(pnpmStore).find((d) => d.startsWith("esbuild@"));
if (!esbuildDir) throw new Error("esbuild not found in node_modules/.pnpm (pnpm install)");
for (const name of ["analyse", "db", "light"]) {
  run(process.execPath, [
    path.join(pnpmStore, esbuildDir, "node_modules", "esbuild", "bin", "esbuild"),
    path.join(here, `${name}.ts`),
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--packages=external",
    "--log-level=error",
    "--tsconfig=tsconfig.node.json",
    `--alias:@backend=${path.join(repo, "src", "backend")}`,
    `--alias:@render=${path.join(repo, "src", "frontend")}`,
    "--define:__REKORDBOX_DB_KEY__=undefined",
    `--outfile=${path.join(work, `${name}.cjs`)}`
  ]);
}

if (remake) {
  const db = (...argv) => asNode(path.join(work, "db.cjs"), [timelineDb, ...argv]);
  const time = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(userData, `ledroom-timeline.before-remake-${time}.db`);
  db("backup", backup);
  console.log(`Backup: ${backup}`);
  const untouched = () => JSON.parse(db("untouched"));
  const songs = untouched().filter((id) => !ids.length || ids.includes(id));
  let made = 0;
  const failed = [];
  const left = ids.filter((id) => !songs.includes(id));
  const passed = stripName ? ["--strip", stripName] : [];
  if (arrangement) passed.push("--arrangement");
  songs.forEach((id, i) => {
    if (!untouched().includes(id)) return void left.push(id); // edited while the songs before it were made
    console.log(`${i + 1}/${songs.length} ${id}`);
    try {
      // --if-untouched: the DJ may edit it during its own minutes of analysis too
      const self = fileURLToPath(import.meta.url);
      const said = run(process.execPath, [
        self,
        id,
        "--reuse",
        "--write",
        "--if-untouched",
        ...passed
      ]);
      if (said.includes("not written")) left.push(id);
      else made++;
    } catch {
      failed.push(id); // its error is printed already
    }
  });
  console.log(`${made} shows made again, failed: ${failed.join(" ") || "none"}`);
  if (left.length)
    console.log(
      `Left alone (edited or approved by the DJ, or no generated show): ${left.join(" ")}`
    );
  process.exit(failed.length ? 1 : 0);
}

if (args.includes("--marks")) {
  process.stdout.write(asNode(path.join(work, "db.cjs"), [timelineDb, "marks", songId]));
  process.exit(0);
}

/** Processes the report's songs, or the effects to measure, are shared out to. */
const PARTS = Math.max(1, Math.min(8, os.availableParallelism() - 2));

const analyseOnly = args.includes("--analyse");

// the strip first: a missing one must not be found out after the minutes of analysis
const catalogOf = (d) =>
  path.join(userData, "wled-catalogs", `${(d.mac ?? d.id).replace(/[^a-zA-Z0-9_-]/g, "")}.json`);
const devices = JSON.parse(asNode(path.join(work, "db.cjs"), [timelineDb, "devices"])).filter(
  (d) => !stripName || d.name === stripName
);
if (!devices.length && !analyseOnly) throw new Error(`No strip ${stripName ?? ""} in LEDroom`);
const device = devices.find((d) => fs.existsSync(catalogOf(d)));
if (!device && !analyseOnly)
  throw new Error(`No effect list of ${devices[0].name} yet: open LEDroom with the strip on`);
const catalog = device && catalogOf(device);

if (report) {
  const shows = path.join(work, "shows.json");
  asNode(path.join(work, "db.cjs"), [timelineDb, "shows", shows]);
  const parts = await Promise.all(
    Array.from({ length: PARTS }, (_, i) =>
      promisify(execFile)(
        electron,
        [path.join(work, "light.cjs"), "report", catalog, shows, path.dirname(work), `${i}`].concat(
          `${PARTS}`
        ),
        { env: { ...process.env, ...nodeEnv }, windowsHide: true, maxBuffer: 1 << 28 }
      )
    )
  );
  writeReport(
    parts.flatMap(({ stdout }) => JSON.parse(stdout)),
    path.join(work, "report.md")
  );
  process.exit(0);
}

/** The analysis the generator needs (deep_analyse.py writes it as `version`): older ones are made again. */
const ANALYSIS = 2;
const song = path.join(work, "song.json");
const deep = path.join(work, "deep.json");
const show = path.join(work, "show.json");
// --reuse: the last run's analysis, for trying generator changes in seconds
// a file cut short when LEDroom quit during its writing counts as missing: else every later run fails on it
const saved = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};
const complete = () => saved(deep)?.version === ANALYSIS;
const beats = (file) => JSON.stringify(saved(file)?.beats);
// always: the grid, phrases or cues may have been corrected in rekordbox since
console.log(`1/4 reading the song from rekordbox`);
const read = `${song}.new`;
asNode(path.join(work, "analyse.cjs"), [songId, read, timelineDb]);
// a song file replaced since. An analysis from before the mark counts as this file's; one that only
// got new tags (Mixed In Key, rekordbox) still sounds the same
const sameAudio = () => {
  const [now, before] = [saved(read), saved(song)];
  const same = (part) => JSON.stringify(part(now)) === JSON.stringify(part(before));
  return !before.audio || same((s) => s.audio) || same((s) => [s.decodedS, s.structure?.loud]);
};
// the analysis measures beat by beat: it is only good for the grid it was made on
const reuse = args.includes("--reuse") && complete() && beats(read) === beats(song) && sameAudio();
// before the new grid takes its place: stopped in between, the old grid's analysis passed for its own
if (!reuse) fs.rmSync(deep, { force: true });
fs.renameSync(read, song);
if (reuse) {
  console.log(`2/4 the last analysis reused`);
} else {
  console.log(`2/4 allin1, stems, bands and hits (a minute or two)`);
  run(python, [path.join(here, "deep_analyse.py"), song, deep, work]);
  if (!complete())
    throw new Error("The analysis gave no usable result (very short songs have too few beats)");
}

// kept with the app's data (the work folder is temporary): the curves offered in its editor
const { voice, sound, melody, notes, hits, gridOffsetMs, stemDb } = saved(deep).facts;
const patterns = path.join(userData, "song-patterns", `${songId}.json`);
fs.mkdirSync(path.dirname(patterns), { recursive: true });
fs.writeFileSync(
  `${patterns}.tmp`,
  JSON.stringify({
    beats: saved(song).beats.map((b) => b.ms),
    facts: { voice, sound, melody, notes, hits, gridOffsetMs, stemDb }
  })
);
fs.renameSync(`${patterns}.tmp`, patterns);
if (analyseOnly) process.exit(0);

// every song's show unique: the effects other songs already use are picked last
const used = path.join(work, "used.json");
fs.writeFileSync(used, asNode(path.join(work, "db.cjs"), [timelineDb, "used", songId, ...only]));
// the library's songs by energy, so a song's colors are chosen against the others
const libraryFile = path.join(userData, "show-gen-library.json");
const library = saved(libraryFile) ?? {}; // damaged: starts again, every later run would fail on it
library[songId] = JSON.parse(fs.readFileSync(deep, "utf8")).facts.energy;
// renamed into place: a run stopped halfway must not leave a broken file for all songs
const libraryPart = `${libraryFile}.${songId}.tmp`; // its own: another song's run may write too
fs.writeFileSync(libraryPart, JSON.stringify(library));
fs.renameSync(libraryPart, libraryFile);
// how much light each effect gives and whether it moves: what the looks are picked by
const light = path.join(work, "light.cjs");
const { effects, fxdata } = saved(catalog);
// the same for every song until the firmware or the app's drawing changes: kept, it takes half a minute
const state = createHash("sha1")
  .update(JSON.stringify([effects, fxdata]))
  .update(fs.readFileSync(light));
const profiles = path.join(path.dirname(work), `profiles-${state.digest("hex")}.json`);
if (!saved(profiles)) {
  const parts = await Promise.all(
    Array.from({ length: PARTS }, async (_, i) => {
      const part = path.join(work, `profiles-${i}.json`);
      await promisify(execFile)(electron, [light, "profiles", catalog, part, `${i}`, `${PARTS}`], {
        env: { ...process.env, ...nodeEnv },
        windowsHide: true
      });
      const looks = JSON.parse(fs.readFileSync(part, "utf8"));
      fs.rmSync(part);
      return looks;
    })
  );
  const part = `${profiles}.${process.pid}.tmp`; // renamed when whole: other songs read it too
  fs.writeFileSync(part, JSON.stringify(Object.assign({}, ...parts)));
  fs.renameSync(part, profiles);
}
console.log(`3/4 the show for ${device.name}`);
const fxNames = JSON.parse(fs.readFileSync(catalog, "utf8")).effects;
// looks the timing check finds peaking between the beats (in the song's real colors, which the
// profiles cannot foresee) are left out and the show made again, up to 8 times; a build that
// outshines its drop is turned down
const avoid = new Set();
let build = 1;
let plan;
let check;
for (let attempt = 1; ; attempt++) {
  plan = run(
    python,
    [
      path.join(here, "make_show.py"),
      song,
      deep,
      catalog,
      device.id,
      show,
      used,
      profiles,
      libraryFile
    ],
    {
      SHOW_GEN_AVOID: [...avoid].join("|"),
      SHOW_GEN_BUILD: `${build}`,
      SHOW_GEN_ARRANGEMENT: arrangement ? "1" : ""
    }
  );
  check = JSON.parse(asNode(light, ["check", catalog, song, show, deep]));
  if (arrangement) break; // no looks yet to pick others for
  const late = check.findings
    .map((f) => f.match(/"[^"]*?: ([^"]+)" peaks off the kick/)?.[1])
    .filter(Boolean)
    .map((label) => (fxNames.includes(`Fest ${label}`) ? `Fest ${label}` : label)) // WLED has a Gradient too
    .filter((name) => fxNames.includes(name) && !avoid.has(name));
  const dim = check.summary.dimDrops > 0 && build > 0.6;
  if ((!late.length && !dim) || attempt === 8) break;
  late.forEach((name) => avoid.add(name));
  if (late.length)
    console.log(`  between the beats: ${[...new Set(late)].join(", ")}; made again without them`);
  if (dim) {
    build *= 0.85;
    console.log(`  a drop no brighter than its build; made again with dimmer builds`);
  }
}
console.log(plan);
console.log(`Light per phrase:\n${asNode(light, ["show", catalog, song, show])}`);
fs.writeFileSync(path.join(work, "check.json"), JSON.stringify(check));
console.log(
  `Timing check: ${JSON.stringify(check.summary)}\n${check.findings.map((f) => `  ${f}`).join("\n")}`
);

if (write) {
  console.log(
    `4/4 ${asNode(path.join(work, "db.cjs"), [timelineDb, "write", show, ...only]).trim()}`
  );
} else {
  console.log(`4/4 not written (add --write). Plan and reasons: ${show}`);
}
