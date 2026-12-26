import { anlzTags } from "./anlz-waveform";

/**
 * rekordbox's phrase analysis of a track (PSSI "song structure" tag in its .EXT
 * file), following Deep Symmetry's ANLZ notes. rekordbox 6+ garbles the tag after
 * the entry count with an XOR mask: byte i is XORed with MASK[i % 19] + entry count.
 */

const MASK = [
  0xcb, 0xe1, 0xee, 0xfa, 0xe5, 0xee, 0xad, 0xee, 0xe9, 0xd2, 0xe9, 0xeb, 0xe1, 0xe9, 0xf3, 0xe8,
  0xe9, 0xf4, 0xe1
];
/** Offset in the tag of the first masked byte: the mood, right after the entry count. */
const MASK_FROM = 18;

export type PhraseMood = "high" | "mid" | "low";

export interface Phrase {
  /** Phrase name as rekordbox shows it ("Intro 1", "Up 2", "Chorus", ...). */
  label: string;
  /** The family of the name: what the phrase does in the song. */
  kind: "intro" | "up" | "down" | "verse" | "bridge" | "chorus" | "outro";
  /** First beat (1-based beat number of the beat grid). */
  beat: number;
  /** Beat after the last one (next phrase's start, or the song's end beat). */
  endBeat: number;
  /** Beat where the phrase's fill-in starts, when rekordbox heard one. */
  fillBeat: number | null;
}

export interface PhraseAnalysis {
  mood: PhraseMood;
  /** rekordbox's lighting colour bank for the track (0 = default). */
  bank: number;
  phrases: Phrase[];
}

const MOODS: Record<number, PhraseMood> = { 1: "high", 2: "mid", 3: "low" };

/** Name of a phrase: the kind number means something else per mood; high moods number their variants by flags. */
function phraseName(mood: PhraseMood, kind: number, k1: number, k2: number, k3: number): string {
  if (mood === "high") {
    switch (kind) {
      case 1:
        return k1 ? "Intro 1" : "Intro 2";
      case 2:
        return k2 ? "Up 3" : k3 ? "Up 2" : "Up 1";
      case 3:
        return "Down";
      case 5:
        return k1 ? "Chorus 1" : "Chorus 2";
      case 6:
        return k1 ? "Outro 1" : "Outro 2";
    }
    return `Phrase ${kind}`;
  }
  if (kind === 1) return "Intro";
  if (kind === 8) return "Bridge";
  if (kind === 9) return "Chorus";
  if (kind === 10) return "Outro";
  if (kind >= 2 && kind <= 7) {
    if (mood === "mid") return `Verse ${kind - 1}`;
    return kind <= 4 || kind === 7 ? "Verse 1" : "Verse 2";
  }
  return `Phrase ${kind}`;
}

function kindOf(label: string): Phrase["kind"] {
  const word = label.split(" ")[0].toLowerCase();
  return (
    ["intro", "up", "down", "verse", "bridge", "chorus", "outro"].includes(word) ? word : "verse"
  ) as Phrase["kind"];
}

/** The PSSI tag's bytes, unmasked when rekordbox masked them. */
function unmaskedTag(file: Buffer, at: number, lenTag: number): Buffer {
  const tag = Buffer.from(file.subarray(at, at + lenTag));
  const raw = tag.readUInt16BE(MASK_FROM);
  if (MOODS[raw]) return tag; // plain (older exports)
  const entries = tag.readUInt16BE(16);
  for (let i = MASK_FROM; i < tag.length; i++) {
    tag[i] ^= (MASK[(i - MASK_FROM) % MASK.length] + entries) & 0xff;
  }
  return tag;
}

/** rekordbox's phrases of a track from its .EXT file; null without a (readable) phrase analysis. */
export function phraseAnalysis(file: Buffer): PhraseAnalysis | null {
  const found = anlzTags(file).find((t) => t.fourcc === "PSSI");
  // cut off (a damaged file, or rekordbox still writing it): no phrases
  if (!found || found.lenHeader < 32 || found.at + found.lenTag > file.length) return null;
  const tag = unmaskedTag(file, found.at, found.lenTag);
  const entryBytes = tag.readUInt32BE(12);
  const count = tag.readUInt16BE(16);
  const mood = MOODS[tag.readUInt16BE(18)];
  const songEndBeat = tag.readUInt16BE(26);
  const bank = tag.readUInt8(30);
  if (!mood || entryBytes < 24 || found.lenHeader + count * entryBytes > tag.length) return null;

  const rows = Array.from({ length: count }, (_, i) => {
    const e = found.lenHeader + i * entryBytes;
    return {
      index: tag.readUInt16BE(e),
      beat: tag.readUInt16BE(e + 2),
      kind: tag.readUInt16BE(e + 4),
      k1: tag[e + 7],
      k2: tag[e + 9],
      k3: tag[e + 19],
      fill: tag[e + 21],
      fillBeat: tag.readUInt16BE(e + 22)
    };
  });
  // a wrong unmask shows as entries out of order: better no phrases than wrong ones
  if (rows.some((r, i) => r.index !== i + 1 || (i > 0 && r.beat <= rows[i - 1].beat))) return null;

  const phrases = rows.map((r, i): Phrase => {
    const label = phraseName(mood, r.kind, r.k1, r.k2, r.k3);
    const endBeat = i + 1 < rows.length ? rows[i + 1].beat : Math.max(songEndBeat, r.beat + 1);
    const fillBeat = r.fill && r.fillBeat > r.beat && r.fillBeat < endBeat ? r.fillBeat : null;
    return { label, kind: kindOf(label), beat: r.beat, endBeat, fillBeat };
  });
  return { mood, bank, phrases };
}
