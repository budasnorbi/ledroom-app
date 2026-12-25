import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "util";
import { setting } from "../song-analysis/data-dir";

const exec = promisify(execFile);

/** The one rekordbox version LEDroom works with (rekordbox/kit/stemmixer.ps1 names it too). */
export const REKORDBOX_VERSION = "7.2.20";

export interface StemMixerStatus {
  /** False on platforms StemMixer does not exist for. */
  available: boolean;
  /** The rekordbox found (Windows: its folder, macOS: rekordbox.app), null when none. */
  rekordbox: { path: string; version: string | null } | null;
  /** The version of the rekordbox that is open now (Windows), null when none is. */
  running: string | null;
  /** It is the version LEDroom works with. */
  supported: boolean;
  requiredVersion: string;
  /** Windows: version.dll next to rekordbox.exe; macOS: the StemMixer copy of rekordbox. */
  installed: boolean;
  /** macOS: the StemMixer copy was made from another rekordbox version (run install.sh again). */
  stale: boolean;
  installPath: string | null;
  /** The StemMixer kit an installed LEDroom ships (install scripts + build), null in the repo. */
  kit: string | null;
}

/** Highest `x.y.z` first. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
  return 0;
}

const versionIn = (name: string) => name.match(/(\d+\.\d+\.\d+)/)?.[1] ?? null;

/**
 * The rekordbox folder under `root` (`C:\Program Files\rekordbox`): its folders are
 * named "rekordbox 7.2.20", one per installed version. REKORDBOX_VERSION's, else the
 * newest (to say which one was found).
 */
export function findRekordboxDir(root: string): { path: string; version: string } | null {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return null;
  }
  const found = names
    .map((n) => ({ path: path.join(root, n), version: versionIn(n) }))
    .filter(
      (d): d is { path: string; version: string } =>
        !!d.version && fs.existsSync(path.join(d.path, "rekordbox.exe"))
    )
    .sort((a, b) => compareVersions(a.version, b.version));
  return found.find((d) => d.version === REKORDBOX_VERSION) ?? found[0] ?? null;
}

/**
 * Every rekordbox Windows knows of, wherever it was installed (the uninstall list), and
 * the one that is open; versions from the exe itself, a folder can have any name.
 */
export async function windowsRekordboxes(): Promise<
  { path: string; version: string | null; running: boolean }[]
> {
  const script = `
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $open = @(Get-Process rekordbox -ErrorAction SilentlyContinue | ForEach-Object Path | Where-Object { $_ })
    $known = @('HKLM:\\SOFTWARE\\Microsoft', 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft', 'HKCU:\\SOFTWARE\\Microsoft' |
      ForEach-Object { Get-ItemProperty "$_\\Windows\\CurrentVersion\\Uninstall\\*" -ErrorAction SilentlyContinue } |
      Where-Object { $_.DisplayName -like 'rekordbox*' -and $_.DisplayIcon } |
      ForEach-Object { ($_.DisplayIcon -replace ',-?\\d+$', '').Trim('"') })
    $open + $known | Where-Object { (Split-Path $_ -Leaf) -eq 'rekordbox.exe' -and (Test-Path -LiteralPath $_) } |
      Sort-Object -Unique | ForEach-Object {
        "$($open -contains $_)|$((Get-Item -LiteralPath $_).VersionInfo.FileVersion)|$_" }`;
  try {
    const { stdout } = await exec(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 15_000, encoding: "utf8" }
    );
    return stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [running, version, ...exe] = line.split("|");
        return {
          path: path.dirname(exe.join("|")),
          version: versionIn(version),
          running: running === "True"
        };
      });
  } catch {
    return []; // PowerShell blocked or slow: the usual folder is still looked at
  }
}

async function plistVersion(appPath: string): Promise<string | null> {
  try {
    const { stdout } = await exec("/usr/libexec/PlistBuddy", [
      "-c",
      "Print :CFBundleShortVersionString",
      path.join(appPath, "Contents", "Info.plist")
    ]);
    return versionIn(stdout);
  } catch {
    return null;
  }
}

/** The StemMixer kit in an installed LEDroom's resources (electron-builder.yml), else null. */
export function stemMixerKit(): string | null {
  const dir = process.resourcesPath ? path.join(process.resourcesPath, "stemmixer") : "";
  return dir && fs.existsSync(dir) ? dir : null;
}

/** Opens the StemMixer kit in Explorer / Finder. */
export async function openStemMixerKit(): Promise<void> {
  const kit = stemMixerKit();
  if (!kit) throw new Error("This LEDroom has no StemMixer folder.");
  const { shell } = require("electron") as typeof import("electron");
  const err = await shell.openPath(kit);
  if (err) throw new Error(err);
}

/** Opens the strip firmware's folder: shipped with an installed LEDroom, else the repo's build. */
export async function openFirmwareFolder(): Promise<void> {
  const { app, shell } = require("electron") as typeof import("electron");
  const dir = app.isPackaged
    ? path.join(process.resourcesPath, "firmware")
    : path.join(app.getAppPath(), "firmware", "dist");
  if (!fs.existsSync(dir))
    throw new Error("The firmware is not built yet: run node firmware/build.mjs");
  const err = await shell.openPath(dir);
  if (err) throw new Error(err);
}

/**
 * Whether StemMixer is in rekordbox (installed by hand with rekordbox/install.ps1
 * or mac/install.sh). Uses REKORDBOX_DIR / REKORDBOX_APP / STEMMIXER_APP like those scripts.
 */
export async function stemMixerStatus(
  platform: NodeJS.Platform = process.platform,
  lookUp = windowsRekordboxes
): Promise<StemMixerStatus> {
  if (platform === "win32") {
    const configured = setting("REKORDBOX_DIR");
    const known = await lookUp();
    const usual = findRekordboxDir(
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "rekordbox")
    );
    const all = [...known, ...(usual ? [usual] : [])].sort((a, b) =>
      compareVersions(a.version ?? "0", b.version ?? "0")
    );
    const rb =
      configured && fs.existsSync(path.join(configured, "rekordbox.exe"))
        ? {
            path: configured,
            version:
              known.find((k) => path.relative(k.path, configured) === "")?.version ??
              versionIn(path.basename(configured))
          }
        : (all.find((d) => d.version === REKORDBOX_VERSION) ?? all[0] ?? null);
    return {
      available: true,
      rekordbox: rb && { path: rb.path, version: rb.version },
      running: known.find((k) => k.running)?.version ?? null,
      supported: rb?.version === REKORDBOX_VERSION,
      requiredVersion: REKORDBOX_VERSION,
      installed: !!rb && fs.existsSync(path.join(rb.path, "version.dll")),
      stale: false,
      installPath: rb?.path ?? null,
      kit: stemMixerKit()
    };
  }
  if (platform === "darwin") {
    const app = setting("REKORDBOX_APP") || "/Applications/rekordbox 7/rekordbox.app";
    const copy =
      setting("STEMMIXER_APP") ||
      path.join(os.homedir(), "Applications", "rekordbox StemMixer.app");
    const found = fs.existsSync(path.join(app, "Contents", "MacOS", "rekordbox"));
    const version = found ? await plistVersion(app) : null;
    const installed = fs.existsSync(path.join(copy, "Contents", "MacOS", "libcld.0.orig.dylib"));
    return {
      available: true,
      rekordbox: found ? { path: app, version } : null,
      running: null,
      supported: version === REKORDBOX_VERSION,
      requiredVersion: REKORDBOX_VERSION,
      installed,
      stale: installed && (await plistVersion(copy)) !== version,
      installPath: copy,
      kit: stemMixerKit()
    };
  }
  return {
    available: false,
    rekordbox: null,
    running: null,
    supported: false,
    requiredVersion: REKORDBOX_VERSION,
    installed: false,
    stale: false,
    installPath: null,
    kit: null
  };
}
