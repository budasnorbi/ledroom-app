import { phraseAnalysis } from "@backend/nest/features/rekordbox-analysis-parser/anlz-phrases";
import { describe, expect, it } from "vitest";

const MASK = [
  0xcb, 0xe1, 0xee, 0xfa, 0xe5, 0xee, 0xad, 0xee, 0xe9, 0xd2, 0xe9, 0xeb, 0xe1, 0xe9, 0xf3, 0xe8,
  0xe9, 0xf4, 0xe1
];

interface Row {
  beat: number;
  kind: number;
  k1?: number;
  k2?: number;
  k3?: number;
  fillBeat?: number;
}

/** A PSSI tag (32-byte header, 24-byte entries) inside an ANLZ file, masked like rekordbox 6+ when asked. */
function ext(mood: number, endBeat: number, rows: Row[], masked = false): Buffer {
  const tag = Buffer.alloc(32 + rows.length * 24);
  tag.write("PSSI", 0, "ascii");
  tag.writeUInt32BE(32, 4);
  tag.writeUInt32BE(tag.length, 8);
  tag.writeUInt32BE(24, 12);
  tag.writeUInt16BE(rows.length, 16);
  tag.writeUInt16BE(mood, 18);
  tag.writeUInt16BE(endBeat, 26);
  rows.forEach((r, i) => {
    const e = 32 + i * 24;
    tag.writeUInt16BE(i + 1, e);
    tag.writeUInt16BE(r.beat, e + 2);
    tag.writeUInt16BE(r.kind, e + 4);
    tag[e + 7] = r.k1 ?? 0;
    tag[e + 9] = r.k2 ?? 0;
    tag[e + 19] = r.k3 ?? 0;
    tag[e + 21] = r.fillBeat ? 1 : 0;
    tag.writeUInt16BE(r.fillBeat ?? 0, e + 22);
  });
  if (masked) {
    for (let i = 18; i < tag.length; i++) tag[i] ^= (MASK[(i - 18) % 19] + rows.length) & 0xff;
  }
  const header = Buffer.alloc(28);
  header.write("PMAI", 0, "ascii");
  header.writeUInt32BE(28, 4);
  return Buffer.concat([header, tag]);
}

const ROWS: Row[] = [
  { beat: 1, kind: 1, k1: 1 },
  { beat: 33, kind: 2, fillBeat: 61 },
  { beat: 65, kind: 5, k1: 1 },
  { beat: 97, kind: 3 },
  { beat: 129, kind: 6, k1: 1 }
];

describe("rekordbox phrases (PSSI)", () => {
  it("reads a high-mood track's phrases with their beats and fill-ins", () => {
    expect(phraseAnalysis(ext(1, 161, ROWS))).toEqual({
      mood: "high",
      bank: 0,
      phrases: [
        { label: "Intro 1", kind: "intro", beat: 1, endBeat: 33, fillBeat: null },
        { label: "Up 1", kind: "up", beat: 33, endBeat: 65, fillBeat: 61 },
        { label: "Chorus 1", kind: "chorus", beat: 65, endBeat: 97, fillBeat: null },
        { label: "Down", kind: "down", beat: 97, endBeat: 129, fillBeat: null },
        { label: "Outro 1", kind: "outro", beat: 129, endBeat: 161, fillBeat: null }
      ]
    });
  });

  it("unmasks what rekordbox 6+ writes", () => {
    expect(phraseAnalysis(ext(1, 161, ROWS, true))).toEqual(phraseAnalysis(ext(1, 161, ROWS)));
  });

  it("names phrases by mood: mid and low tracks have verses", () => {
    const rows = [1, 3, 8, 9, 10].map((kind, i) => ({ beat: 1 + i * 32, kind }));
    const labels = (mood: number) =>
      phraseAnalysis(ext(mood, 200, rows))!.phrases.map((p) => p.label);
    expect(labels(2)).toEqual(["Intro", "Verse 2", "Bridge", "Chorus", "Outro"]);
    expect(labels(3)).toEqual(["Intro", "Verse 1", "Bridge", "Chorus", "Outro"]);
  });

  it("gives nothing rather than wrong phrases", () => {
    expect(phraseAnalysis(Buffer.from("not an analysis file"))).toBeNull();
    const shuffled = ext(1, 161, [ROWS[1], ROWS[0]]);
    expect(phraseAnalysis(shuffled)).toBeNull();
  });
});
