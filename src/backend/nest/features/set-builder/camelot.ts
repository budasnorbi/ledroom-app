/**
 * Musical keys on the Camelot wheel: 1-12 around the circle of fifths, A = minor,
 * B = major. Neighbours on the wheel (±1, A↔B with the same number) mix without a clash.
 */
export interface Camelot {
  num: number;
  letter: "A" | "B";
}

/** Camelot number of each minor / major key by pitch class (C = 0 … B = 11). */
const MINOR_BY_PC = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
const MAJOR_BY_PC = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/**
 * A key as rekordbox may store it, depending on its key display setting:
 * Camelot ("8A", "08A"), Open Key ("1m", "6d") or classic ("Am", "F#m", "Db", "A minor").
 * Null when it can't be read.
 */
export function parseKey(raw: string | null | undefined): Camelot | null {
  if (!raw) return null;
  const s = raw.trim();

  const camelot = /^0?(1[0-2]|[1-9])\s*([AaBb])$/.exec(s);
  if (camelot) {
    return { num: Number(camelot[1]), letter: camelot[2].toUpperCase() as "A" | "B" };
  }

  // Open Key: 1m = 8A, 1d = 8B (Open Key runs 7 steps ahead of Camelot)
  const open = /^(1[0-2]|[1-9])\s*([mMdD])$/.exec(s);
  if (open) {
    return {
      num: ((Number(open[1]) + 6) % 12) + 1,
      letter: open[2].toLowerCase() === "m" ? "A" : "B"
    };
  }

  // music APIs also write "C#-Minor", "Bb Major"
  const classic = /^([A-Ga-g])\s*([#♯b♭]?)[\s-]*(m|[Mm]in|[Mm]inor|[Mm]aj|[Mm]ajor)?$/.exec(s);
  if (classic) {
    const accidental = classic[2];
    const pc =
      (PC[classic[1].toUpperCase()] +
        (accidental === "#" || accidental === "♯" ? 1 : 0) -
        (accidental === "b" || accidental === "♭" ? 1 : 0) +
        12) %
      12;
    const minor =
      !!classic[3] && classic[3].toLowerCase().startsWith("m") && !/^maj/i.test(classic[3]);
    return minor ? { num: MINOR_BY_PC[pc], letter: "A" } : { num: MAJOR_BY_PC[pc], letter: "B" };
  }
  return null;
}

export const formatCamelot = (key: Camelot): string => `${key.num}${key.letter}`;

/** The key N semitones up (down when negative): one semitone is 7 steps on the wheel. */
export const shiftKey = (key: Camelot, semitones: number): Camelot => ({
  num: ((((key.num - 1 + 7 * semitones) % 12) + 12) % 12) + 1,
  letter: key.letter
});

/** Note names of Camelot 1-12, minor (A) and major (B), as DJ software writes them. */
const KEY_NAMES: Record<"A" | "B", string[]> = {
  A: ["A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E", "B", "F♯", "D♭"],
  B: ["B", "F♯", "D♭", "A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E"]
};

/** The classic name of a key: "8A" → "A minor", "8B" → "C major"; null when unreadable. */
export function keyName(code: string | null | undefined): string | null {
  const key = parseKey(code);
  if (!key) return null;
  return `${KEY_NAMES[key.letter][key.num - 1]} ${key.letter === "A" ? "minor" : "major"}`;
}

/** Camelot code of a stored key ("Am" → "8A"), or null. */
export const toCamelot = (raw: string | null | undefined): string | null => {
  const key = parseKey(raw);
  return key ? formatCamelot(key) : null;
};

export type KeyMove =
  | "same"
  | "up1"
  | "down1"
  | "relative"
  | "diagonal"
  | "up2"
  | "down2"
  | "semitone-up"
  | "semitone-down"
  | "clash";

export interface KeyRelation {
  move: KeyMove;
  /** How well the two keys mix, 0 (clash) … 1 (same key). */
  score: number;
  /** A short label for the UI, e.g. "8A→9A +1". */
  label: string;
}

const MOVE_INFO: Record<KeyMove, { score: number; text: string }> = {
  same: { score: 1, text: "same key" },
  up1: { score: 0.95, text: "+1" },
  down1: { score: 0.9, text: "−1" },
  relative: { score: 0.85, text: "relative" },
  diagonal: { score: 0.55, text: "diagonal" },
  up2: { score: 0.5, text: "+2 boost" },
  down2: { score: 0.35, text: "−2" },
  "semitone-up": { score: 0.5, text: "+7 semitone up" },
  "semitone-down": { score: 0.3, text: "−7 semitone down" },
  clash: { score: 0, text: "clash" }
};

/** The harmonic move from one key to the next, and how well it mixes. */
export function keyRelation(from: Camelot, to: Camelot): KeyRelation {
  const d = (((to.num - from.num) % 12) + 12) % 12; // 0 … 11 steps clockwise
  const sameLetter = from.letter === to.letter;
  let move: KeyMove = "clash";
  if (sameLetter) {
    if (d === 0) move = "same";
    else if (d === 1) move = "up1";
    else if (d === 11) move = "down1";
    else if (d === 2) move = "up2";
    else if (d === 10) move = "down2";
    else if (d === 7) move = "semitone-up";
    else if (d === 5) move = "semitone-down";
  } else if (d === 0) {
    move = "relative";
  } else if ((from.letter === "A" && d === 1) || (from.letter === "B" && d === 11)) {
    // 8A→9B and 9B→8A: the relative of a neighbour
    move = "diagonal";
  }
  const info = MOVE_INFO[move];
  return {
    move,
    score: info.score,
    label: `${formatCamelot(from)}→${formatCamelot(to)} ${info.text}`
  };
}

/** Moves that lift the energy of the mix (for the "key jump" scenario), best first. */
export const POWER_MOVES: Partial<Record<KeyMove, number>> = {
  up2: 1,
  "semitone-up": 1,
  up1: 0.8,
  relative: 0.6,
  diagonal: 0.5
};

/** Moves that mix without a clash: same key, ±1, relative major / minor. */
export const COMPATIBLE_MOVES: readonly KeyMove[] = ["same", "down1", "up1", "relative"];
/** The bigger harmonic moves DJs use on purpose: energy boosts and drops, diagonal. */
export const ENERGY_MOVES: readonly KeyMove[] = [
  "up2",
  "semitone-up",
  "down2",
  "semitone-down",
  "diagonal"
];

const ALL_KEYS = (["A", "B"] as const).flatMap((letter) =>
  Array.from({ length: 12 }, (_, i) => ({ num: i + 1, letter }) as Camelot)
);

/** Every key a move away from this one (no clash), with the move that leads there. */
export function relatedKeys(code: string): { key: string; relation: KeyRelation }[] {
  const from = parseKey(code);
  if (!from) return [];
  return ALL_KEYS.map((to) => ({ key: formatCamelot(to), relation: keyRelation(from, to) })).filter(
    (k) => k.relation.move !== "clash"
  );
}

/**
 * Keys that mix with this one without a clash: itself, its neighbours (±1) and
 * its relative major / minor ("8A" → 8A, 7A, 9A, 8B).
 */
export function compatibleKeys(code: string): string[] {
  return keysBy(code, COMPATIBLE_MOVES);
}

/**
 * Keys an energy move away: +2 boost, +7 (a semitone up), −2, −7 and the
 * diagonal ("8A" → 10A, 3A, 6A, 1A, 9B).
 */
export function energyMoveKeys(code: string): string[] {
  return keysBy(code, ENERGY_MOVES);
}

/** The keys these moves lead to from a key, in the moves' order. */
function keysBy(code: string, moves: readonly KeyMove[]): string[] {
  return relatedKeys(code)
    .filter((k) => moves.includes(k.relation.move))
    .sort((a, b) => moves.indexOf(a.relation.move) - moves.indexOf(b.relation.move))
    .map((k) => k.key);
}
