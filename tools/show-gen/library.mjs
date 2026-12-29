// Analyses the whole library on another computer (a NAS with NVIDIA cards and Docker), once:
//   node tools/show-gen/library.mjs pack <folder> [songId ...]   the songs and the analysis, to copy there
//     --songs-there: that computer has the songs already (MUSIC in its .env), pack only what is known of them
//   docker compose up --build                                    there, in that folder
//   node tools/show-gen/library.mjs unpack <folder> <stems>      the analyses into LEDroom, the stems to <stems>
// <folder> can be a network share. Each step goes on where it was stopped.
import { execFile, execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const songsThere = process.argv.includes("--songs-there");
const [command, folder, ...rest] = process.argv.slice(2).filter((a) => a !== "--songs-there");
if (!["pack", "unpack"].includes(command) || !folder || (command === "unpack" && !rest[0]))
  throw new Error(
    "Usage: library.mjs pack <folder> [--songs-there] [songId ...] | unpack <folder> <stems folder>"
  );
/** Songs at once: each decodes a whole song. */
const AT_ONCE = 3;
const ANALYSIS_FILES = ["deep_analyse.py", "music_facts.py", "natten_shim.py"];
const STEMS = ["vocals", "drums", "bass", "other"].map((name) => `${name}.flac`);
const exec = promisify(execFile);
const read = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};
const size = (file) => fs.statSync(file, { throwIfNoEntry: false })?.size;
/** Renamed into place: a copy cut short must not pass for a whole one. */
const copy = async (from, to) => {
  if (size(from) === size(to)) return;
  await fs.promises.copyFile(from, `${to}.part`);
  await fs.promises.rename(`${to}.part`, to);
};
/** The last line of a failed run that says why. */
const reason = (e) =>
  `${e.stderr || e.message}`.split("\n").findLast((l) => /Error/.test(l)) ?? e.message;

async function each(ids, work) {
  const failed = [];
  const queue = [...ids];
  let done = 0;
  const lane = async () => {
    for (let id; (id = queue.shift());) {
      try {
        await work(id);
      } catch (e) {
        failed.push(`${id}: ${reason(e)}`);
      }
      if (++done % 25 === 0 || done === ids.length) console.log(`${done}/${ids.length}`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lane));
  if (failed.length) console.log(`${failed.length} left out:\n  ${failed.join("\n  ")}`);
}

async function pack(only) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-pack-"));
  process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));
  const store = path.join(repo, "node_modules/.pnpm");
  const esbuild = fs.readdirSync(store).find((d) => d.startsWith("esbuild@"));
  const script = path.join(work, "analyse.cjs");
  execFileSync(
    process.execPath,
    [
      path.join(store, esbuild, "node_modules/esbuild/bin/esbuild"),
      path.join(here, "analyse.ts"),
      "--bundle",
      "--platform=node",
      "--format=cjs",
      "--packages=external",
      "--log-level=error",
      "--tsconfig=tsconfig.node.json",
      `--alias:@backend=${path.join(repo, "src/backend")}`,
      `--alias:@render=${path.join(repo, "src/frontend")}`,
      "--define:__REKORDBOX_DB_KEY__=undefined",
      `--outfile=${script}`
    ],
    { cwd: repo, stdio: "inherit" }
  );
  const electron = path.join(repo, "node_modules/electron/dist/electron.exe");
  const timelineDb = path.join(process.env.APPDATA, "LEDroom", "ledroom-timeline.db");
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    NODE_PATH: path.join(repo, "node_modules")
  };
  const song = (...args) =>
    exec(electron, [script, ...args], { cwd: repo, env, windowsHide: true, maxBuffer: 1 << 28 });

  fs.mkdirSync(path.join(folder, "songs"), { recursive: true });
  const nas = path.join(here, "nas");
  for (const file of [
    ...ANALYSIS_FILES.map((name) => path.join(here, name)),
    ...fs.readdirSync(nas).map((name) => path.join(nas, name))
  ])
    // Windows line ends stop a shell script
    fs.writeFileSync(
      path.join(folder, path.basename(file)),
      fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n")
    );
  const ids = only.length ? only : JSON.parse((await song("--list", timelineDb)).stdout);
  console.log(`Packing ${ids.length} songs into ${folder}`);
  await each(ids, async (id) => {
    const to = path.join(folder, "songs", id);
    const described = path.join(work, `${id}.json`);
    await song(id, described, timelineDb);
    const from = read(described).path;
    fs.mkdirSync(to, { recursive: true });
    if (songsThere)
      fs.writeFileSync(
        path.join(to, "source.json"),
        JSON.stringify({
          folder: path.basename(path.dirname(from)),
          name: path.basename(from),
          size: size(from)
        })
      );
    else await copy(from, path.join(to, `audio${path.extname(from).toLowerCase()}`));
    // last: the other computer takes a song once this is there
    await copy(described, path.join(to, "song.json"));
    fs.rmSync(described);
  });
  console.log(`Packed. On the other computer, in that folder: docker compose up --build`);
}

async function unpack(stems) {
  const results = path.join(folder, "results");
  const ids = fs.readdirSync(results).filter((id) => !id.endsWith(".part"));
  fs.mkdirSync(stems, { recursive: true });
  let need = 0;
  for (const id of ids)
    for (const stem of STEMS)
      if (size(path.join(results, id, stem)) !== size(path.join(stems, id, stem)))
        need += size(path.join(results, id, stem)) ?? 0;
  const { bavail, bsize } = fs.statfsSync(stems);
  const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
  if (need > bavail * bsize - 5e9)
    throw new Error(`The stems need ${gb(need)}, ${stems} has ${gb(bavail * bsize)} free`);
  console.log(`Taking over ${ids.length} songs, ${gb(need)} of stems`);
  const energy = {};
  await each(ids, async (id) => {
    fs.mkdirSync(path.join(stems, id), { recursive: true });
    for (const stem of STEMS) await copy(path.join(results, id, stem), path.join(stems, id, stem));
    const work = path.join(os.tmpdir(), "ledroom-show-gen", id);
    const deep = path.join(work, "deep.json");
    const made = read(path.join(results, id, "deep.json"));
    energy[id] = made.facts.energy;
    if (read(deep)?.version === made.version) return; // analysed here meanwhile
    if (fs.existsSync(path.join(work, "run.lock")))
      throw new Error("Error: a show is being made for it, unpack again later");
    fs.mkdirSync(work, { recursive: true });
    await copy(path.join(folder, "songs", id, "song.json"), path.join(work, "song.json"));
    await copy(path.join(results, id, "deep.json"), deep);
    // checks it against the song as it is in rekordbox now, and hands its curves to LEDroom
    const args = [path.join(here, "run.mjs"), id, "--analyse", "--reuse"];
    try {
      await exec(process.execPath, args, { cwd: repo, windowsHide: true, maxBuffer: 1 << 28 });
    } catch (e) {
      fs.rmSync(deep, { force: true }); // else it counts as done the next time
      throw e;
    }
  });
  // a show's colors come from its song's energy against these (run.mjs). Once, at the end: the
  // songs above are taken over at the same time and would overwrite each other's
  const file = path.join(process.env.APPDATA, "LEDroom", "show-gen-library.json");
  fs.writeFileSync(`${file}.part`, JSON.stringify({ ...energy, ...read(file) }));
  fs.renameSync(`${file}.part`, file);
}

await (command === "pack" ? pack(rest) : unpack(rest[0]));
