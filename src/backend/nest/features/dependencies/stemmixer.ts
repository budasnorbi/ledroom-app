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

/**
 * Whether StemMixer is in rekordbox (installed by hand with rekordbox/install.ps1
 * or mac/install.sh). Uses REKORDBOX_DIR / REKORDBOX_APP / STEMMIXER_APP like those scripts.
 */
export async function stemMixerStatus(
  platform: NodeJS.Platform = process.platform
): Promise<StemMixerStatus> {
  if (platform === "win32") {
    const configured = setting("REKORDBOX_DIR");
    const rb =
      configured && fs.existsSync(path.join(configured, "rekordbox.exe"))
        ? { path: configured, version: versionIn(path.basename(configured)) }
        : findRekordboxDir(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "rekordbox"));
    return {
      available: true,
      rekordbox: rb,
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
    supported: false,
    requiredVersion: REKORDBOX_VERSION,
    installed: false,
    stale: false,
    installPath: null,
    kit: null
  };
}
