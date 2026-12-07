import { formatCamelot, parseKey, shiftKey } from "../../set-builder/camelot";

/**
 * Key annotations in SoundCloud titles and descriptions ("Camelot 8A", "[Am]", "F# minor (+1)"),
 * read with the shared Camelot module.
 */
export interface TitleKey {
  /** Effective key after applying any detected semitone shift. */
  camelot: string;
  /** How the base key was written: "8A" / Camelot 8A vs "A minor" / Am. */
  source: "camelot" | "note";
  /** Semitone shift found in the text and applied to the base key (0 when none). */
  shift: number;
}

/** "Camelot 8A", "camelot: 8a" */
const CAMELOT_WORD = /\b[Cc]amelot[\s:#-]*(1[0-2]|[1-9])\s*([abAB])\b/;
/** "key 8A", "key of 8B" */
const KEY_CAMELOT = /\bkey\s*(?:of|is|:)?\s*(1[0-2]|[1-9])\s*([abAB])\b/i;
/** "[8A]", "(8a)" */
const BRACKET_CAMELOT = /[([]\s*(1[0-2]|[1-9])\s*([abAB])\s*[)\]]/;
/** "A minor", "key of F# Major", "Ab min" (uppercase note, so the article "a minor" cannot match) */
const NOTE_MODE =
  /\b([A-G](?:[#b♯♭])?)\s+([Mm]ajor|[Mm]aj|[Mm]in(?:or)?|[Dd]ur|[Mm]oll)\b(?![#b♭])/;
/** "(Am)", "[F#m]": bracketed, so even "Am" is safe */
const BRACKET_NOTE = /[([]\s*([A-G](?:#|b)?m)\s*[)\]]/;
/** "F#m", "Bbm" (uppercase only; bare "Am" is skipped because Title Case "Who Am I" would match) */
const NOTE_SUFFIX = /\b(?!Am\b)([A-G](?:#|b)?m)(?![a-z0-9])/;
/** Bare "8A" token, checked last because it is the most ambiguous form. */
const BARE_CAMELOT = /(?:^|[^a-z0-9])(1[0-2]|[1-9])([abAB])(?![a-z0-9])/;

const SHIFT_NUM =
  /\b(?:key|pitch|transposed?|semitones?|st)\s*[:=]?\s*([+-]\d{1,2})\b|\b([+-]\d{1,2})\s*(?:semitones?|st)\b|\(\s*([+-]\d{1,2})\s*\)/;
const SHIFT_WORD = /\b(?:key|pitch)\s+(up|down)(?:\s+(\d{1,2}))?\b/;

function parseShift(text: string): number {
  const num = text.match(SHIFT_NUM);
  if (num) return Number(num[1] ?? num[2] ?? num[3]);
  const word = text.match(SHIFT_WORD);
  if (word) return (word[1].toLowerCase() === "up" ? 1 : -1) * Number(word[2] ?? 1);
  return 0;
}

/** `written` is a key the shared parser reads ("8A", "F#m", "Bb"); null when it can't. */
function keyOf(written: string, source: TitleKey["source"], shift: number): TitleKey | null {
  const key = parseKey(written);
  return key ? { camelot: formatCamelot(shiftKey(key, shift)), source, shift } : null;
}

/**
 * Find a key annotation in free text (title, description or tags).
 * Explicit "Camelot 8A" beats bracketed "[8A]" beats "A minor" beats a bare "8A" token.
 * A "(+1)"/"pitch up" annotation is applied to whichever base key was found.
 */
export function parseTitleKey(text: string): TitleKey | null {
  if (!text) return null;
  const shift = parseShift(text);

  let m = text.match(CAMELOT_WORD) ?? text.match(KEY_CAMELOT) ?? text.match(BRACKET_CAMELOT);
  if (m) return keyOf(`${m[1]}${m[2]}`, "camelot", shift);

  m = text.match(NOTE_MODE);
  if (m) {
    const major = /^(maj|dur)/i.test(m[2]);
    return keyOf(`${m[1]}${major ? "" : "m"}`, "note", shift);
  }

  m = text.match(BRACKET_NOTE) ?? text.match(NOTE_SUFFIX);
  if (m) return keyOf(m[1], "note", shift);

  m = text.match(BARE_CAMELOT);
  if (m) return keyOf(`${m[1]}${m[2]}`, "camelot", shift);

  return null;
}

/** Title first, then description + tags (annotations often live in the body text). */
export function parseTrackKey(t: {
  title: string;
  description?: string | null;
  tags?: string;
}): TitleKey | null {
  return parseTitleKey(t.title) ?? parseTitleKey(`${t.description ?? ""} ${t.tags ?? ""}`);
}
