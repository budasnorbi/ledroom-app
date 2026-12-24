/**
 * AIFF / AIFF-C to WAV, for the player: Chromium decodes WAV but not AIFF. Both
 * hold the same uncompressed samples, AIFF's big-endian, so this is a header
 * swap plus byte swap, no re-encoding.
 */

/** 80-bit IEEE 754 extended float (AIFF's sample rate). */
function readExtended(buf: Buffer, at: number): number {
  const exponent = buf.readUInt16BE(at) & 0x7fff;
  const sign = buf[at] & 0x80 ? -1 : 1;
  const hi = buf.readUInt32BE(at + 2);
  const lo = buf.readUInt32BE(at + 6);
  if (exponent === 0 && hi === 0 && lo === 0) return 0;
  return sign * (hi * 2 ** (exponent - 16383 - 31) + lo * 2 ** (exponent - 16383 - 63));
}

interface Format {
  channels: number;
  frames: number;
  bits: number;
  sampleRate: number;
  /** Samples in the file are little-endian already (AIFF-C "sowt"). */
  littleEndian: boolean;
  float: boolean;
}

/** The file's format and its sample data, or null when it isn't AIFF this can convert. */
function parse(buf: Buffer): { format: Format; data: Buffer } | null {
  if (buf.length < 12 || buf.toString("latin1", 0, 4) !== "FORM") return null;
  const kind = buf.toString("latin1", 8, 12);
  if (kind !== "AIFF" && kind !== "AIFC") return null;
  let format: Format | null = null;
  let data: Buffer | null = null;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString("latin1", at, at + 4);
    const size = buf.readUInt32BE(at + 4);
    const body = at + 8;
    if (id === "COMM" && size >= 18) {
      const compression =
        kind === "AIFC" && size >= 22 ? buf.toString("latin1", body + 18, body + 22) : "NONE";
      const bits = buf.readInt16BE(body + 6);
      const known: Record<string, Pick<Format, "littleEndian" | "float"> & { bits?: number }> = {
        NONE: { littleEndian: false, float: false },
        twos: { littleEndian: false, float: false },
        sowt: { littleEndian: true, float: false },
        fl32: { littleEndian: false, float: true, bits: 32 },
        FL32: { littleEndian: false, float: true, bits: 32 },
        fl64: { littleEndian: false, float: true, bits: 64 },
        FL64: { littleEndian: false, float: true, bits: 64 }
      };
      const c = known[compression];
      if (!c) return null; // compressed (ulaw, ima4, ...): not plain samples
      format = {
        channels: buf.readInt16BE(body),
        frames: buf.readUInt32BE(body + 2),
        bits: c.bits ?? bits,
        sampleRate: readExtended(buf, body + 8),
        littleEndian: c.littleEndian,
        float: c.float
      };
    } else if (id === "SSND" && size >= 8) {
      const offset = buf.readUInt32BE(body);
      const start = body + 8 + offset;
      // a file cut short (or a size of 0 from a streaming writer): take what is there
      const end = size > 8 ? Math.min(body + size, buf.length) : buf.length;
      if (start <= end) data = buf.subarray(start, end);
    }
    at = body + size + (size & 1);
  }
  if (!format || !data || format.channels < 1 || format.bits < 1 || format.bits > 64) return null;
  if (!(format.sampleRate > 0)) return null;
  return { format, data };
}

/** Samples converted in one go, a few ms: the lights are sent from this process in between. */
const CHUNK_SAMPLES = 400_000;

/** The WAV of an AIFF file's bytes, or null when they aren't AIFF with plain samples. */
export async function aiffToWav(aiff: Buffer): Promise<Buffer | null> {
  const parsed = parse(aiff);
  if (!parsed) return null;
  const { format, data } = parsed;
  const bytes = Math.ceil(format.bits / 8);
  const blockAlign = bytes * format.channels;
  const length = Math.min(data.length - (data.length % blockAlign), format.frames * blockAlign);

  const wav = Buffer.alloc(44 + length);
  wav.write("RIFF", 0, "latin1");
  wav.writeUInt32LE(36 + length, 4);
  wav.write("WAVE", 8, "latin1");
  wav.write("fmt ", 12, "latin1");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(format.float ? 3 : 1, 20); // 3 = IEEE float, 1 = PCM
  wav.writeUInt16LE(format.channels, 22);
  wav.writeUInt32LE(Math.round(format.sampleRate), 24);
  wav.writeUInt32LE(Math.round(format.sampleRate) * blockAlign, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(bytes * 8, 34);
  wav.write("data", 36, "latin1");
  wav.writeUInt32LE(length, 40);

  const chunk = CHUNK_SAMPLES * bytes;
  for (let at = 0; at < length; at += chunk) {
    const end = Math.min(at + chunk, length);
    data.copy(wav, 44 + at, at, end);
    swapSamples(wav.subarray(44 + at, 44 + end), bytes, format.littleEndian);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return wav;
}

/** AIFF samples to WAV samples, in place. */
function swapSamples(out: Buffer, bytes: number, littleEndian: boolean): void {
  if (bytes === 1) {
    // AIFF 8-bit is signed, WAV 8-bit unsigned
    for (let i = 0; i < out.length; i++) out[i] = (out[i] + 128) & 0xff;
  } else if (!littleEndian) {
    if (bytes === 2) out.swap16();
    else if (bytes === 4) out.swap32();
    else if (bytes === 8) out.swap64();
    else
      for (let i = 0; i < out.length; i += bytes) {
        for (let a = i, b = i + bytes - 1; a < b; a++, b--) {
          const t = out[a];
          out[a] = out[b];
          out[b] = t;
        }
      }
  }
}
