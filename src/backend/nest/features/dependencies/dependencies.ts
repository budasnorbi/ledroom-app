import fs from "fs";
import { findTool, toolBinDir } from "./tool-bin";
import { stemMixerStatus, type StemMixerStatus } from "./stemmixer";

export interface ToolCheck {
  id: "yt-dlp" | "ffmpeg" | "deno" | "tailscale";
  /** Where it was found, null when missing. */
  path: string | null;
  optional: boolean;
  /** What LEDroom uses it for. */
  purpose: string;
  /** Where the user downloads it. */
  url: string;
}

export interface DependenciesStatus {
  tools: ToolCheck[];
  stemMixer: StemMixerStatus;
  /** A folder LEDroom always searches: downloaded tools can be put here instead of on PATH. */
  binDir: string;
}

const TOOLS: Omit<ToolCheck, "path">[] = [
  {
    id: "yt-dlp",
    optional: false,
    purpose: "downloads requested songs",
    url: "https://github.com/yt-dlp/yt-dlp/releases/latest"
  },
  {
    id: "ffmpeg",
    optional: false,
    purpose: "converts songs, with ffprobe from the same download",
    url: "https://ffmpeg.org/download.html"
  },
  {
    id: "deno",
    optional: false,
    purpose: "lets yt-dlp read YouTube",
    url: "https://docs.deno.com/runtime/getting_started/installation/"
  },
  {
    id: "tailscale",
    optional: true,
    purpose: "public request page for guests off the WiFi",
    url: "https://tailscale.com/download"
  }
];

/** What LEDroom needs besides itself and rekordbox, and what was found of it. */
export async function dependenciesStatus(): Promise<DependenciesStatus> {
  const binDir = toolBinDir();
  fs.mkdirSync(binDir, { recursive: true }); // the user is told to put files in it
  return {
    // ffmpeg.exe copied without ffprobe.exe is not enough
    tools: TOOLS.map((t) => ({
      ...t,
      path: t.id === "ffmpeg" && !findTool("ffprobe") ? null : findTool(t.id)
    })),
    stemMixer: await stemMixerStatus(),
    binDir
  };
}
