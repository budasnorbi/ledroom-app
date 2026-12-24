import {
  DEFAULT_FIRST_FRAME,
  encoderDelayMs,
  firstFrame,
  hasEncoderDelay
} from "@backend/nest/features/rekordbox-db/encoder-delay";
import { describe, expect, it } from "vitest";

describe("hasEncoderDelay (which files shift the beat grid by the MP3 encoder delay)", () => {
  it("applies to MP3s", () => {
    expect(hasEncoderDelay("D:\\Music\\track.mp3", 1)).toBe(true);
    expect(hasEncoderDelay("/music/track.MP3", null)).toBe(true);
  });

  it.each([
    ["M4A", 4, "a.m4a"],
    ["FLAC", 5, "a.flac"],
    ["WAV", 11, "a.wav"],
    ["AIFF", 12, "a.aiff"]
  ])("does not apply to %s (by rekordbox file type)", (_, fileType, file) => {
    expect(hasEncoderDelay(file, fileType)).toBe(false);
  });

  it("goes by the extension when rekordbox has no (or a wrong) file type", () => {
    expect(hasEncoderDelay("D:\\Music\\Set Opener.WAV", null)).toBe(false);
    expect(hasEncoderDelay("D:\\Music\\track.aif", 1)).toBe(false);
    expect(hasEncoderDelay("D:\\Music\\track.flac", 0)).toBe(false);
  });

  it("is not fooled by dots in folder or track names", () => {
    expect(hasEncoderDelay("D:\\Music\\my.wav.rips\\track.mp3", 1)).toBe(true);
    expect(hasEncoderDelay("D:\\Music\\feat. Someone.mp3", null)).toBe(true);
  });
});

describe("firstFrame (where an MP3's Xing / Info tag is)", () => {
  // header bytes: sync, version + layer + no-CRC bit, bitrate + rate, channel mode
  const header = (b1: number, channels: number) => new Uint8Array([0xff, b1, 0x90, channels << 6]);
  const STEREO = 0;
  const JOINT = 1;
  const MONO = 3;

  it.each([
    ["MPEG-1 stereo", header(0xfb, STEREO), 36, 1152],
    ["MPEG-1 joint stereo", header(0xfb, JOINT), 36, 1152],
    ["MPEG-1 mono", header(0xfb, MONO), 21, 1152],
    ["MPEG-2 stereo", header(0xf3, STEREO), 21, 576],
    ["MPEG-2 mono", header(0xf3, MONO), 13, 576],
    ["MPEG-2.5 mono", header(0xe3, MONO), 13, 576],
    ["MPEG-1 stereo with CRC", header(0xfa, STEREO), 36, 1152] // ffprobe: skipped only there
  ])("%s", (_, bytes, tagOffset, samplesPerFrame) => {
    expect(firstFrame(bytes)).toEqual({ tagOffset, samplesPerFrame });
  });

  it("the common case is the fallback's", () => {
    expect(firstFrame(header(0xfb, STEREO))).toEqual(DEFAULT_FIRST_FRAME);
  });

  it.each([
    ["no frame sync (padding after the ID3 tag)", new Uint8Array([0, 0, 0, 0])],
    ["a reserved MPEG version", header(0xeb, STEREO)],
    ["Layer II", header(0xfd, STEREO)],
    ["too few bytes", new Uint8Array([0xff, 0xfb])]
  ])("is null for %s", (_, bytes) => {
    expect(firstFrame(bytes)).toBeNull();
  });
});

describe("encoderDelayMs", () => {
  it("is the encoder's 576 samples without an info frame", () => {
    expect(encoderDelayMs(false, 1152, 44100)).toBeCloseTo((576 / 44100) * 1000);
  });

  it("adds the whole info frame when the file has one", () => {
    expect(encoderDelayMs(true, 1152, 44100)).toBeCloseTo((1728 / 44100) * 1000);
    expect(encoderDelayMs(true, 1152, 48000)).toBeCloseTo(36);
  });

  it("counts the shorter frames of MPEG-2 files", () => {
    expect(encoderDelayMs(true, 576, 22050)).toBeCloseTo((1152 / 22050) * 1000);
  });

  it("assumes 44.1 kHz for a missing sample rate instead of dividing by zero", () => {
    expect(encoderDelayMs(false, 1152, 0)).toBeCloseTo((576 / 44100) * 1000);
  });
});
