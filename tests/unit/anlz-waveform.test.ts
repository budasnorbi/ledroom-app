import {
  anlzTags,
  detailWaveform,
  PWV3_RATE,
  toPeaks
} from "@backend/nest/features/rekordbox-analysis-parser/anlz-waveform";
import { describe, expect, it } from "vitest";

/** A tagged section: fourcc, len_header, len_tag, then the header rest and the body. */
function tag(fourcc: string, headerRest: Buffer, body: Buffer): Buffer {
  const head = Buffer.alloc(12);
  head.write(fourcc, 0, "ascii");
  head.writeUInt32BE(12 + headerRest.length, 4);
  head.writeUInt32BE(12 + headerRest.length + body.length, 8);
  return Buffer.concat([head, headerRest, body]);
}

/** A PWV3 header rest: len_entry_bytes, len_entries, a u16 (150) and padding. */
function pwv3(entries: number[], entryBytes = 1): Buffer {
  const rest = Buffer.alloc(12);
  rest.writeUInt32BE(entryBytes, 0);
  rest.writeUInt32BE(entries.length, 4);
  rest.writeUInt16BE(150, 8);
  return tag("PWV3", rest, Buffer.from(entries));
}

/** An ANLZ file: the PMAI header (28 bytes like rekordbox's) and the tags. */
function anlz(...tags: Buffer[]): Buffer {
  const header = Buffer.alloc(28);
  header.write("PMAI", 0, "ascii");
  header.writeUInt32BE(28, 4);
  const file = Buffer.concat([header, ...tags]);
  file.writeUInt32BE(file.length, 8);
  return file;
}

describe("ANLZ .EXT waveform", () => {
  it("walks the tags of an analysis file", () => {
    const file = anlz(tag("PPTH", Buffer.alloc(4), Buffer.alloc(10)), pwv3([1, 2, 3]));
    expect(anlzTags(file).map((t) => t.fourcc)).toEqual(["PPTH", "PWV3"]);
    expect(anlzTags(Buffer.from("not an anlz file"))).toEqual([]);
  });

  it("reads the PWV3 heights (low 5 bits), dropping the whiteness bits", () => {
    // 0xe5 = whiteness 7, height 5; 0x3f = whiteness 1, height 31
    const file = anlz(tag("PPTH", Buffer.alloc(4), Buffer.alloc(6)), pwv3([0xe5, 0x3f, 0x00]));
    expect([...detailWaveform(file)!]).toEqual([5, 31, 0]);
  });

  it("finds the waveform by walking tags, not by searching bytes", () => {
    // "PWV3" inside another tag's data must not be taken for the tag
    const decoy = tag("PPTH", Buffer.alloc(4), Buffer.from("xxPWV3xxxxxxxxxxxxxxxx"));
    expect(detailWaveform(anlz(decoy))).toBeNull();
  });

  it("is null without a usable PWV3 (missing, empty, other entry size, damaged)", () => {
    expect(detailWaveform(anlz(tag("PPTH", Buffer.alloc(4), Buffer.alloc(4))))).toBeNull();
    expect(detailWaveform(anlz(pwv3([])))).toBeNull();
    expect(detailWaveform(anlz(pwv3([1, 2], 2)))).toBeNull();
    const truncated = anlz(pwv3([4, 5, 6, 7])).subarray(0, -2);
    expect([...detailWaveform(truncated)!]).toEqual([4, 5]);
  });

  it("runs at 150 entries a second", () => {
    expect(PWV3_RATE).toBe(150);
  });
});

describe("toPeaks", () => {
  it("keeps each bucket's loudest entry, scaled to 0-1", () => {
    const heights = Uint8Array.from([0, 31, 0, 0, 10, 0, 31, 31]);
    expect(toPeaks(heights, 4)).toEqual([1, 0, 0.323, 1]);
  });

  it("never makes more columns than entries", () => {
    expect(toPeaks(Uint8Array.from([31, 0]), 100)).toEqual([1, 0]);
  });

  it("covers every entry once, also when the count doesn't divide", () => {
    const heights = new Uint8Array(1000).fill(3);
    heights[999] = 31; // the very last entry still shows
    const peaks = toPeaks(heights, 7);
    expect(peaks).toHaveLength(7);
    expect(peaks[6]).toBe(1);
  });
});
