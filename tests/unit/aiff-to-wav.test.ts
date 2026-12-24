import { describe, expect, it } from "vitest";
import { aiffToWav } from "../../src/backend/aiff-to-wav";

/** 80-bit extended float of a whole number (enough for sample rates). */
function extended(value: number): Buffer {
  const b = Buffer.alloc(10);
  const exp = Math.floor(Math.log2(value));
  b.writeUInt16BE(16383 + exp, 0);
  const mantissa = BigInt(value) << BigInt(63 - exp);
  b.writeBigUInt64BE(mantissa, 2);
  return b;
}

function chunk(id: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body, body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

function aiff(opts: {
  channels: number;
  bits: number;
  rate: number;
  samples: Buffer;
  aifc?: string;
  extra?: Buffer[];
}): Buffer {
  const bytes = Math.ceil(opts.bits / 8);
  const comm = Buffer.alloc(opts.aifc ? 22 : 18);
  comm.writeInt16BE(opts.channels, 0);
  comm.writeUInt32BE(opts.samples.length / bytes / opts.channels, 2);
  comm.writeInt16BE(opts.bits, 6);
  extended(opts.rate).copy(comm, 8);
  if (opts.aifc) comm.write(opts.aifc, 18, "latin1");
  const ssnd = Buffer.concat([Buffer.alloc(8), opts.samples]);
  const body = Buffer.concat([
    Buffer.from(opts.aifc ? "AIFC" : "AIFF", "latin1"),
    ...(opts.extra ?? []),
    chunk("COMM", comm),
    chunk("SSND", ssnd)
  ]);
  const head = Buffer.alloc(8);
  head.write("FORM", 0, "latin1");
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
}

const fmt = (wav: Buffer) => ({
  tag: wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 12),
  format: wav.readUInt16LE(20),
  channels: wav.readUInt16LE(22),
  rate: wav.readUInt32LE(24),
  byteRate: wav.readUInt32LE(28),
  blockAlign: wav.readUInt16LE(32),
  bits: wav.readUInt16LE(34),
  dataSize: wav.readUInt32LE(40)
});

describe("aiffToWav", () => {
  it("turns 16-bit stereo big-endian into little-endian WAV, header and all", async () => {
    // frames: (L=0x0102, R=0x0304), (L=-2, R=0x7fff)
    const samples = Buffer.from([0x01, 0x02, 0x03, 0x04, 0xff, 0xfe, 0x7f, 0xff]);
    const wav = (await aiffToWav(aiff({ channels: 2, bits: 16, rate: 44100, samples })))!;
    expect(fmt(wav)).toEqual({
      tag: "RIFFWAVE",
      format: 1,
      channels: 2,
      rate: 44100,
      byteRate: 44100 * 4,
      blockAlign: 4,
      bits: 16,
      dataSize: 8
    });
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
    expect([0, 2, 4, 6].map((i) => wav.readInt16LE(44 + i))).toEqual([0x0102, 0x0304, -2, 0x7fff]);
  });

  it("swaps 24-bit samples and keeps 48 kHz", async () => {
    const samples = Buffer.from([0x12, 0x34, 0x56, 0xff, 0xff, 0xfe]);
    const wav = (await aiffToWav(
      aiff({
        channels: 1,
        bits: 24,
        rate: 48000,
        samples,
        extra: [chunk("NAME", Buffer.from("odd"))]
      })
    ))!;
    expect(fmt(wav)).toMatchObject({ rate: 48000, bits: 24, blockAlign: 3, dataSize: 6 });
    expect(wav.readIntLE(44, 3)).toBe(0x123456);
    expect(wav.readIntLE(47, 3)).toBe(-2);
  });

  it("makes 8-bit signed samples unsigned", async () => {
    const wav = (await aiffToWav(
      aiff({ channels: 1, bits: 8, rate: 22050, samples: Buffer.from([0x00, 0x7f, 0x80]) })
    ))!;
    expect([...wav.subarray(44)]).toEqual([0x80, 0xff, 0x00]);
  });

  it("leaves AIFF-C sowt (already little-endian) as it is, and writes floats as float WAV", async () => {
    const le = Buffer.from([0x02, 0x01]);
    expect(
      (await aiffToWav(
        aiff({ channels: 1, bits: 16, rate: 44100, samples: le, aifc: "sowt" })
      ))!.readInt16LE(44)
    ).toBe(0x0102);

    const f = Buffer.alloc(4);
    f.writeFloatBE(0.5);
    const wav = (await aiffToWav(
      aiff({ channels: 1, bits: 32, rate: 44100, samples: f, aifc: "fl32" })
    ))!;
    expect(fmt(wav).format).toBe(3);
    expect(wav.readFloatLE(44)).toBe(0.5);
  });

  it("refuses what isn't AIFF with plain samples", async () => {
    expect(await aiffToWav(Buffer.from("RIFF....WAVEfmt "))).toBeNull();
    expect(await aiffToWav(Buffer.alloc(4))).toBeNull();
    expect(
      await aiffToWav(
        aiff({ channels: 1, bits: 8, rate: 8000, samples: Buffer.alloc(2), aifc: "ulaw" })
      )
    ).toBeNull();
  });

  it("converts a long file in pieces, letting timers run in between", async () => {
    const samples = Buffer.alloc(3 * 1_000_001);
    for (let i = 0; i < samples.length; i += 3) samples.writeUIntBE((i / 3) & 0xffffff, i, 3);
    let turns = 0;
    let done = false;
    const count = () => {
      turns++;
      if (!done) setImmediate(count);
    };
    setImmediate(count);
    const wav = (await aiffToWav(aiff({ channels: 1, bits: 24, rate: 44100, samples })))!;
    done = true;
    expect(turns).toBeGreaterThan(1);
    for (const n of [0, 399_999, 400_000, 800_000, 1_000_000])
      expect(wav.readUIntLE(44 + n * 3, 3)).toBe(n);
  });
});
