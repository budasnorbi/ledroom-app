import { execFile } from "child_process";
import fs from "fs";
import { promisify } from "util";
import { findTool } from "../dependencies/tool-bin";
import { parseEnergy } from "../set-builder/energy";

const exec = promisify(execFile);

/** Runs ffmpeg or ffprobe; rejects with the last line it printed. */
async function tool(name: "ffmpeg" | "ffprobe", args: string[]): Promise<string> {
  const file = findTool(name);
  if (!file) throw new Error(`${name} is not installed (Settings, Dependencies)`);
  try {
    const { stdout } = await exec(file, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const said = (error as { stderr?: string }).stderr?.trim().split(/\r?\n/).pop();
    throw new Error(said || (error as Error).message, { cause: error });
  }
}

interface Probe {
  streams?: { codec_type: string; codec_name: string; bits_per_sample?: number }[];
  format?: { tags?: Record<string, string> };
}

/** The checksum of the decoded audio at this sample format. */
const audioMd5 = (file: string, codec: string) =>
  tool("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-c:a", codec, "-f", "md5", "-"]);

/**
 * Adds a tag to a FLAC file's bytes. ffmpeg writes a comment as DESCRIPTION only;
 * Mixed In Key writes COMMENT too, so this adds what ffmpeg cannot.
 */
export function addFlacTag(flac: Buffer, name: string, value: string): Buffer {
  if (flac.toString("latin1", 0, 4) !== "fLaC") throw new Error("Not a FLAC file");
  for (let at = 4; at + 4 <= flac.length;) {
    const type = flac[at] & 0x7f;
    const end = at + 4 + flac.readUIntBE(at + 1, 3);
    if (type === 4) {
      const countAt = at + 8 + flac.readUInt32LE(at + 4);
      const text = Buffer.from(`${name}=${value}`, "utf8");
      const length = Buffer.alloc(4);
      length.writeUInt32LE(text.length);
      const block = Buffer.concat([flac.subarray(at, end), length, text]);
      block.writeUIntBE(block.length - 4, 1, 3);
      block.writeUInt32LE(flac.readUInt32LE(countAt) + 1, countAt - at);
      return Buffer.concat([flac.subarray(0, at), block, flac.subarray(end)]);
    }
    if (flac[at] & 0x80) break;
    at = end;
  }
  throw new Error("The FLAC file has no tags block");
}

export interface Converted {
  bitDepth: 16 | 24;
  /** Mixed In Key's energy from the WAV's own tags, null when it has none. */
  energy: number | null;
}

/**
 * Converts a WAV into a FLAC at `target` (written over), with its tags and cover, and
 * checks that both decode to the same audio. FLAC holds up to 24 bits here: a 32-bit WAV
 * is compared at 24. `tags` win over the WAV's own.
 * shortcut: a 32-bit float WAV louder than full scale is cut there, turn it down first if one shows up.
 */
export async function convertToFlac(
  wav: string,
  target: string,
  tags: Record<string, string | null> = {}
): Promise<Converted> {
  const probe = JSON.parse(
    await tool("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", wav])
  ) as Probe;
  const audio = probe.streams?.find((s) => s.codec_type === "audio");
  if (!audio?.codec_name.startsWith("pcm_")) throw new Error("This WAV holds no plain audio");
  const bitDepth = (audio.bits_per_sample ?? 0) > 16 ? 24 : 16;
  const own = new Map(
    Object.entries(probe.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const energy = parseEnergy(own.get("comment")) ?? parseEnergy(own.get("energylevel"));

  const metadata = Object.entries({ ...tags, ...(energy && { comment: String(energy) }) })
    .filter(([, value]) => value)
    .flatMap(([key, value]) => ["-metadata", `${key}=${value}`]);
  await tool("ffmpeg", [
    ...["-v", "error", "-y", "-i", wav, "-map", "0:a:0", "-map", "0:v:0?"],
    ...["-c:v", "copy", "-disposition:v", "attached_pic", "-c:a", "flac"],
    ...(bitDepth === 24
      ? ["-sample_fmt", "s32", "-bits_per_raw_sample", "24"]
      : ["-sample_fmt", "s16"]),
    ...[...metadata, "-f", "flac", target]
  ]);
  if (energy)
    await fs.promises.writeFile(
      target,
      addFlacTag(await fs.promises.readFile(target), "COMMENT", String(energy))
    );

  const codec = `pcm_s${bitDepth}le`;
  const [before, after] = await Promise.all([audioMd5(wav, codec), audioMd5(target, codec)]);
  if (!before || before !== after) throw new Error("The FLAC does not sound exactly like the WAV");
  return { bitDepth, energy };
}
