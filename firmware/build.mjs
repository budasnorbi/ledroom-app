/**
 * The strip firmware LEDroom ships: official WLED at one commit (base.txt) plus ledroom.patch.
 *
 *   node firmware/build.mjs          builds firmware/dist/ (needs PlatformIO and git)
 *   node firmware/build.mjs --patch  writes ledroom.patch anew from the working clone in firmware/WLED
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = import.meta.dirname;
const base = fs.readFileSync(path.join(here, "base.txt"), "utf8").trim();
const patch = path.join(here, "ledroom.patch");
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

if (process.argv.includes("--patch")) {
  const clone = path.join(here, "WLED");
  const git = (...args) =>
    execFileSync("git", args, { cwd: clone, maxBuffer: 64 * 1024 * 1024 });
  const extra = git("ls-files", "--others", "--exclude-standard").toString().trim();
  if (extra) throw new Error(`Not in git yet, so not in the patch (git add -N them):\n${extra}`);
  const diff = git("diff", "--binary", base, "--", ".", ":!.vscode");
  // the clone's ignored files hold a WiFi login: it must not get in by another way
  const own = path.join(clone, "platformio_override.ini");
  const logins = fs.existsSync(own)
    ? [...fs.readFileSync(own, "utf8").matchAll(/CLIENT_(?:SSID|PASS)=\W*([^"\\\s]+)/g)]
    : [];
  if (logins.some(([, value]) => diff.includes(value)))
    throw new Error("The WiFi login of platformio_override.ini is in the firmware's code");
  fs.writeFileSync(patch, diff);
  console.log(`ledroom.patch: ${Math.round(diff.length / 1024)} KB`);
  process.exit();
}

const src = path.join(here, "build", "WLED");
if (!fs.existsSync(path.join(src, ".git"))) {
  fs.mkdirSync(src, { recursive: true });
  run("git", ["init", "-q"], src);
  run("git", ["remote", "add", "origin", "https://github.com/wled/WLED.git"], src);
}
run("git", ["fetch", "-q", "--depth", "1", "origin", base], src);
run("git", ["-c", "core.autocrlf=false", "checkout", "-q", "-f", base], src);
// what an earlier patch added; ignored files (compiled objects) stay
run("git", ["clean", "-fdq"], src);
run("git", ["-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", patch], src);
fs.copyFileSync(
  path.join(here, "platformio_ledroom.ini"),
  path.join(src, "platformio_override.ini")
);

const pioHome = process.env.PLATFORMIO_CORE_DIR ?? path.join(os.homedir(), ".platformio");
const bin = path.join(pioHome, "penv", process.platform === "win32" ? "Scripts" : "bin");
const exe = process.platform === "win32" ? ".exe" : "";
const dist = path.join(here, "dist");
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist);

for (const { env, chip, bootloaderAt } of [
  { env: "s3_hd108", chip: "esp32s3", bootloaderAt: "0x0" },
  { env: "quinled_abe", chip: "esp32", bootloaderAt: "0x1000" }
]) {
  run(path.join(bin, `pio${exe}`), ["run", "-e", env], src);
  const out = (name) => path.join(src, ".pio", "build", env, name);
  fs.copyFileSync(out("firmware.bin"), path.join(dist, `${env}-update.bin`));
  // everything a new board needs, in one file for address 0
  run(path.join(bin, `python${exe}`), [
    ...[path.join(pioHome, "packages", "tool-esptoolpy", "esptool.py"), "--chip", chip],
    ...["merge_bin", "-o", path.join(dist, `${env}-new-board.bin`)],
    ...[bootloaderAt, out("bootloader.bin"), "0x8000", out("partitions.bin")],
    ...["0xe000", findBootApp(), "0x10000", out("firmware.bin")]
  ]);
}
fs.copyFileSync(path.join(src, "LICENSE"), path.join(dist, "LICENSE.txt"));
fs.copyFileSync(path.join(here, "README.md"), path.join(dist, "README.md"));
// the licence asks for the source along with the program
for (const name of ["ledroom.patch", "base.txt", "platformio_ledroom.ini"])
  fs.copyFileSync(path.join(here, name), path.join(dist, name));
console.log(`Firmware in ${dist}`);

function findBootApp() {
  const file = path.join(
    pioHome,
    ...["packages", "framework-arduinoespressif32", "tools", "partitions", "boot_app0.bin"]
  );
  if (!fs.existsSync(file)) throw new Error(`${file} is missing`);
  return file;
}
