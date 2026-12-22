// LED show generator: analyses a song and writes a show for it into LEDroom.
//   node tools/show-gen/run.mjs <songId> [--write] [--strip "WLED-Room"]
// Without --write it only prints the plan. Needs ffmpeg, and the Python venv from
// tools/show-gen/README.md (.venv-showgen, or SHOW_GEN_PYTHON for another one).
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const args = process.argv.slice(2);
const songId = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--strip");
const write = args.includes("--write");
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
const userData =
  process.platform === "win32"
    ? path.join(process.env.APPDATA, "LEDroom")
    : path.join(os.homedir(), "Library", "Application Support", "LEDroom");
const timelineDb = path.join(userData, "ledroom-timeline.db");
const work = path.join(os.tmpdir(), "ledroom-show-gen", songId);
fs.mkdirSync(work, { recursive: true });

const run = (cmd, argv, env = {}) =>
  execFileSync(cmd, argv, {
    cwd: repo,
    // UTF-8 mode: song paths can hold any letter, and Windows consoles default to cp1252
    env: { ...process.env, TQDM_DISABLE: "1", PYTHONWARNINGS: "ignore", PYTHONUTF8: "1", ...env },
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 1 << 28
  }).toString();
const electron = path.join(
  repo,
  "node_modules",
  "electron",
  "dist",
  process.platform === "win32" ? "electron.exe" : "Electron.app/Contents/MacOS/Electron"
);
const asNode = (script, argv) =>
  run(electron, [script, ...argv], {
    ELECTRON_RUN_AS_NODE: "1",
    NODE_PATH: path.join(repo, "node_modules")
  });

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

const song = path.join(work, "song.json");
const deep = path.join(work, "deep.json");
const show = path.join(work, "show.json");
console.log(`1/4 reading the song from rekordbox`);
asNode(path.join(work, "analyse.cjs"), [songId, song]);
console.log(`2/4 allin1, stems, bands and hits (a minute or two)`);
run(python, [path.join(here, "deep_analyse.py"), song, deep, work]);

const devices = JSON.parse(asNode(path.join(work, "db.cjs"), [timelineDb, "devices"]));
const device = stripName ? devices.find((d) => d.name === stripName) : devices[0];
if (!device) throw new Error(`No strip ${stripName ?? ""} in LEDroom`);
const catalog = path.join(
  userData,
  "wled-catalogs",
  `${(device.mac ?? device.id).replace(/[^a-zA-Z0-9_-]/g, "")}.json`
);
// every song's show unique: the effects other songs already use are picked last
const used = path.join(work, "used.json");
fs.writeFileSync(used, asNode(path.join(work, "db.cjs"), [timelineDb, "used", songId]));
// the library's songs by energy, so a song's colors are chosen against the others
const libraryFile = path.join(userData, "show-gen-library.json");
const library = fs.existsSync(libraryFile) ? JSON.parse(fs.readFileSync(libraryFile, "utf8")) : {};
library[songId] = JSON.parse(fs.readFileSync(deep, "utf8")).facts.energy;
fs.writeFileSync(libraryFile, JSON.stringify(library));
// how much light each effect gives and whether it moves: what the looks are picked by
const light = path.join(work, "light.cjs");
const profiles = path.join(work, "profiles.json");
asNode(light, ["profiles", catalog, profiles]);
console.log(`3/4 the show for ${device.name}`);
console.log(
  run(python, [
    path.join(here, "make_show.py"),
    song,
    deep,
    catalog,
    device.id,
    show,
    used,
    profiles,
    libraryFile
  ])
);
console.log(`Light per phrase:\n${asNode(light, ["show", catalog, song, show])}`);
const check = JSON.parse(asNode(light, ["check", catalog, song, show, deep]));
fs.writeFileSync(path.join(work, "check.json"), JSON.stringify(check));
console.log(`Timing check: ${JSON.stringify(check.summary)}\n${check.findings.map((f) => `  ${f}`).join("\n")}`);

if (write) {
  console.log(`4/4 ${asNode(path.join(work, "db.cjs"), [timelineDb, "write", show]).trim()}`);
} else {
  console.log(`4/4 not written (add --write). Plan and reasons: ${show}`);
}
