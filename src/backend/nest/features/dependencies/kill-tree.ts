import { spawn, type ChildProcess } from "child_process";

// Kills a download and what it started: yt-dlp runs ffmpeg for the m4a conversion, and killing
// only yt-dlp leaves ffmpeg writing into the download folder.
export function killTree(proc: ChildProcess): void {
  if (!proc.pid || proc.exitCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore"
    }).on("error", () => proc.kill());
  } else {
    try {
      process.kill(-proc.pid, "SIGKILL"); // its own process group (spawned detached)
    } catch {
      proc.kill("SIGKILL");
    }
  }
}
