import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "show-run-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const repo = path.join(dir, "repo");
const temp = path.join(dir, "temp");
const work = path.join(temp, "ledroom-show-gen", "7");
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const deepOf = (made: string) =>
  JSON.stringify({
    version: 2,
    made,
    facts: { melody: [], sound: {}, notes: {}, hits: { lead: [] }, energy: [1] }
  });

/** run.mjs in a repo of its own: esbuild, Electron, Python and all steps are Node with stand-ins. */
const run = (args: string[], grid = 0, stopAfterRead = "", audio?: object) =>
  spawnSync(process.execPath, [path.join(repo, "tools/show-gen/run.mjs"), "7", ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      APPDATA: dir,
      HOME: dir,
      TEMP: temp,
      TMP: temp,
      TMPDIR: temp,
      SHOW_GEN_PYTHON: process.execPath,
      GRID: `${grid}`,
      STOP: stopAfterRead,
      AUDIO: JSON.stringify(audio ?? {})
    }
  });

describe.runIf(process.platform === "win32")("tools/show-gen/run.mjs", () => {
  beforeAll(() => {
    for (const file of ["run.mjs", "report.mjs", "library.mjs"])
      write(
        path.join(repo, "tools/show-gen", file),
        fs.readFileSync(path.join("tools/show-gen", file), "utf8")
      );
    const electron = path.join(repo, "node_modules/electron/dist/electron.exe");
    fs.mkdirSync(path.dirname(electron), { recursive: true });
    fs.copyFileSync(process.execPath, electron);
    // the steps: analyse writes the song's grid (STOP: the run is killed right after), db has no strips
    write(
      path.join(repo, "node_modules/.pnpm/esbuild@1/node_modules/esbuild/bin/esbuild"),
      `const out = process.argv.find((a) => a.startsWith("--outfile=")).slice(10);
       require("fs").writeFileSync(out, /analyse.cjs$/.test(out)
         ? 'require("fs").writeFileSync(process.argv[3], JSON.stringify({ beats: [{ ms: +process.env.GRID }], ...JSON.parse(process.env.AUDIO) })); if (process.env.STOP) process.kill(process.ppid)'
         : 'const [, , a, b] = process.argv; if (a === "profiles") { require("fs").writeFileSync(process.argv[4], "{}"); } console.log(JSON.stringify(b === "devices" ? [{ id: "d", name: "S", mac: "m" }] : a === "check" ? { findings: [], summary: {} } : []))');`
    );
    write(path.join(dir, "LEDroom/wled-catalogs/m.json"), '{"effects":[]}');
    write(path.join(repo, "tools/show-gen/make_show.py"), "");
    write(
      path.join(repo, "tools/show-gen/deep_analyse.py"),
      `require("fs").writeFileSync(process.argv[3], ${JSON.stringify(deepOf("GRID"))}.replace("GRID", process.env.GRID))`
    );
  });
  beforeEach(() => fs.rmSync(temp, { recursive: true, force: true }));
  const made = () => JSON.parse(fs.readFileSync(path.join(work, "deep.json"), "utf8")).made;

  it("reuses an analysis on its own grid only, also after a stop right behind the new grid", () => {
    const first = run(["--analyse"], 1);
    expect(first.stderr).toBe("");
    expect(made()).toBe("1");
    expect(run(["--analyse", "--reuse"], 1).stdout).toContain("reused");
    run(["--analyse", "--reuse"], 2, "stop");
    expect(run(["--analyse", "--reuse"], 2).stdout).not.toContain("reused");
    expect(made()).toBe("2");
  });

  it("analyses a song again when its file was replaced on the same grid, not one from before the mark", () => {
    const file = (size: number, decodedS: number) => ({
      audio: { size, mtimeMs: size },
      decodedS,
      structure: { loud: [0.5] }
    });
    const reused = (audio: object) =>
      run(["--analyse", "--reuse"], 1, "", audio).stdout.includes("reused");
    run(["--analyse"], 1); // before the mark
    expect(reused(file(1, 200))).toBe(true);
    expect(reused(file(1, 200))).toBe(true);
    expect(reused(file(2, 200))).toBe(true); // new tags only
    expect(reused(file(3, 201))).toBe(false);
    expect(reused(file(3, 201))).toBe(true);
  });

  it("makes a show although the library's energies are damaged and another song's run writes them", () => {
    const library = path.join(dir, "LEDroom/show-gen-library.json");
    write(library, '{"5": [0.');
    fs.mkdirSync(`${library}.tmp`); // the other run has it open
    const made = run([], 1);
    expect(made.stderr).toBe("");
    expect(made.stdout).toContain("4/4 not written");
    expect(Object.keys(JSON.parse(fs.readFileSync(library, "utf8")))).toEqual(["7"]);
    // the measured looks are kept for the next song
    const kept = fs.readdirSync(path.dirname(work)).filter((f) => f.startsWith("profiles-"));
    expect(kept).toHaveLength(1);
    const { mtimeMs } = fs.statSync(path.join(path.dirname(work), kept[0]));
    run([], 1);
    expect(fs.statSync(path.join(path.dirname(work), kept[0])).mtimeMs).toBe(mtimeMs);
  });

  it("analyses a song again whose analysis is of an older kind", () => {
    run(["--analyse"], 1);
    const deep = path.join(work, "deep.json");
    const { version: _, ...old } = JSON.parse(fs.readFileSync(deep, "utf8"));
    fs.writeFileSync(deep, JSON.stringify(old));
    expect(run(["--analyse", "--reuse"], 1).stdout).not.toContain("reused");
    expect(run(["--analyse", "--reuse"], 1).stdout).toContain("reused");
    // the real script writes the kind run.mjs asks for
    const kind = (file: string, text: RegExp) => fs.readFileSync(file, "utf8").match(text)?.[1];
    expect(kind("tools/show-gen/deep_analyse.py", /"version": (\d+)/)).toBe(
      kind("tools/show-gen/run.mjs", /const ANALYSIS = (\d+)/)
    );
  });

  it("opens no console window for the programs it starts", () => {
    for (const file of ["tools/show-gen/run.mjs", "tools/show-gen/analyse.ts"]) {
      const text = fs.readFileSync(file, "utf8");
      const starts = text.match(/execFile(Sync)?\)?\(/g)!.length;
      expect(text.match(/windowsHide: true/g)).toHaveLength(starts);
    }
  });

  it("takes over an analysis made on another computer, its stems too", () => {
    const nas = path.join(dir, "nas");
    const stems = path.join(dir, "stems");
    write(path.join(nas, "songs/7/song.json"), JSON.stringify({ beats: [{ ms: 1 }] }));
    write(path.join(nas, "results/7/deep.json"), deepOf("nas"));
    for (const stem of ["vocals", "drums", "bass", "other"])
      write(path.join(nas, `results/7/${stem}.flac`), stem);
    const patterns = path.join(dir, "LEDroom/song-patterns/7.json");
    fs.rmSync(patterns, { force: true });
    const unpack = () =>
      spawnSync(process.execPath, [path.join(repo, "tools/show-gen/library.mjs"), "unpack", nas, stems], {
        encoding: "utf8",
        env: { ...process.env, APPDATA: dir, TEMP: temp, TMP: temp, SHOW_GEN_PYTHON: process.execPath, GRID: "1", STOP: "", AUDIO: "{}" }
      }); // prettier-ignore
    fs.mkdirSync(temp, { recursive: true });
    write(path.join(work, "run.lock"), `${process.pid}`);
    expect(unpack().stdout).toContain("1 left out"); // its show is being made: the next time
    fs.rmSync(path.join(work, "run.lock"));
    expect(unpack().stderr).toBe("");
    expect(made()).toBe("nas"); // not analysed again here
    expect(fs.existsSync(patterns)).toBe(true);
    expect(fs.readFileSync(path.join(stems, "7/bass.flac"), "utf8")).toBe("bass");
  });

  it("says that an analysis gave nothing usable, and keeps none of it", () => {
    const script = path.join(repo, "tools/show-gen/deep_analyse.py");
    const good = fs.readFileSync(script, "utf8");
    // Python writes NaN, which is no JSON, for a song of a single beat
    fs.writeFileSync(
      script,
      `require("fs").writeFileSync(process.argv[3], '{"version": 2, "facts": {"energy": NaN}}')`
    );
    const patterns = path.join(dir, "LEDroom/song-patterns/7.json");
    fs.rmSync(patterns, { force: true }); // the tests' before
    const { stderr, status } = run(["--analyse"], 1);
    fs.writeFileSync(script, good);
    expect(status).toBe(1);
    expect(stderr).toMatch(/^Error: The analysis gave no usable result/m);
    expect(fs.existsSync(patterns)).toBe(false);
  });

  it("names the songs it was told to make again and left alone", () => {
    const { stdout, status } = run(["--remake"]);
    expect(status).toBe(0);
    expect(stdout).toContain("0 shows made again, failed: none");
    expect(stdout).toMatch(/Left alone .*: 7/);
  });

  it("doesn't start a second run of a song, and starts after one that was killed", () => {
    const lock = path.join(work, "run.lock");
    write(lock, `${process.pid}`);
    const second = run(["--analyse"], 1);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("Already running for 7");
    expect(fs.existsSync(lock)).toBe(true);
    expect(fs.existsSync(path.join(work, "song.json"))).toBe(false);
    write(lock, "999999999");
    expect(run(["--analyse"], 1).status).toBe(0);
    expect(fs.existsSync(lock)).toBe(false);
  });
});
