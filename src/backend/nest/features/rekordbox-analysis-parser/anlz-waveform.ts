/**
 * rekordbox's own waveform of a track, read from its analysis file (.EXT), so a
 * player can draw it at once instead of decoding the whole song first.
 *
 * ANLZ files (Deep Symmetry's format notes): a "PMAI" header, then tagged
 * sections, each `fourcc, len_header (u32 BE), len_tag (u32 BE)`. PWV3 is the
 * monochrome detail waveform: 150 entries per second, one byte each, the low 5
 * bits the height (0-31), the top 3 the whiteness.
 */

/** Entries per second of the PWV3 detail waveform. */
export const PWV3_RATE = 150;

interface AnlzTag {
  fourcc: string;
  at: number;
  lenHeader: number;
  lenTag: number;
}

/** The tagged sections of an ANLZ file (none when it isn't one). */
export function anlzTags(file: Buffer): AnlzTag[] {
  if (file.length < 12 || file.toString("ascii", 0, 4) !== "PMAI") return [];
  const tags: AnlzTag[] = [];
  let at = file.readUInt32BE(4);
  while (at + 12 <= file.length) {
    const lenHeader = file.readUInt32BE(at + 4);
    const lenTag = file.readUInt32BE(at + 8);
    if (lenTag < 12 || lenHeader > lenTag) break; // damaged: stop at what was readable
    tags.push({ fourcc: file.toString("ascii", at, at + 4), at, lenHeader, lenTag });
    at += lenTag;
  }
  return tags;
}

/** Heights (0-31) of the PWV3 detail waveform, null when the file has none. */
export function detailWaveform(file: Buffer): Uint8Array | null {
  const tag = anlzTags(file).find((t) => t.fourcc === "PWV3");
  if (!tag || tag.lenHeader < 20) return null;
  const entryBytes = file.readUInt32BE(tag.at + 12);
  const entries = file.readUInt32BE(tag.at + 16);
  if (entryBytes !== 1 || entries === 0) return null;
  const start = tag.at + tag.lenHeader;
  const end = Math.min(start + entries, tag.at + tag.lenTag, file.length);
  const heights = new Uint8Array(Math.max(0, end - start));
  for (let i = 0; i < heights.length; i++) heights[i] = file[start + i] & 0x1f;
  return heights.length ? heights : null;
}

/**
 * Peaks (0-1) for drawing: the waveform in `columns` buckets, each its loudest
 * entry, so short hits survive the downsampling. Rounded to keep the payload small.
 */
export function toPeaks(heights: Uint8Array, columns: number): number[] {
  const n = Math.max(1, Math.min(columns, heights.length));
  const peaks = new Array<number>(n);
  for (let c = 0; c < n; c++) {
    const from = Math.floor((c * heights.length) / n);
    const to = Math.max(from + 1, Math.floor(((c + 1) * heights.length) / n));
    let max = 0;
    for (let i = from; i < to; i++) if (heights[i] > max) max = heights[i];
    peaks[c] = Math.round((max / 31) * 1000) / 1000;
  }
  return peaks;
}
