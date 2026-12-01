import type { FullCueRow, XmlTrackRow } from "../rekordbox-db/rekordbox-db.repository";

/**
 * A rekordbox XML library ("DJ_PLAYLISTS"): the sets as playlists, their tracks
 * with a memory cue where the next track comes in.
 *
 * rekordbox's "Import To Collection" OVERWRITES a track's tags, beat grid and
 * cues with the XML's, so each track carries everything it has: all tags, the
 * grid (a TEMPO at every tempo change, as rekordbox exports it) and all its cues.
 * Tracks with cues the format can't carry exactly are refused (see `unsupportedCue`).
 */

/**
 * djmdCue Kind of memory cues (XML Num -1): 0 a memory cue or loop, 4 an Active Loop
 * (rekordbox 7; the XML has no active flag, so it comes in as a plain memory loop).
 */
const MEMORY_KINDS = new Set([0, 4]);
export const isMemoryCue = (kind: number) => MEMORY_KINDS.has(kind);

/** djmdCue Kind → XML hot cue Num (0 = A … 7 = H). */
const HOT_CUE_NUM_BY_KIND: Record<number, number> = {
  1: 0,
  2: 1,
  3: 2,
  5: 3,
  6: 4,
  7: 5,
  8: 6,
  9: 7
};

/** rekordbox FileType → the XML's Kind text. */
const FILE_KIND: Record<number, string> = {
  1: "MP3 File",
  4: "M4A File",
  5: "FLAC File",
  11: "WAV File",
  12: "AIFF File"
};

/** djmdColor ID → the XML's track Colour. */
const TRACK_COLOUR: Record<string, string> = {
  "1": "0xFF007F",
  "2": "0xFF0000",
  "3": "0xFFA500",
  "4": "0xFFFF00",
  "5": "0x00FF00",
  "6": "0x25FDE9",
  "7": "0x0000FF",
  "8": "0x660099"
};

/** The memory cue's name in rekordbox. */
export const NEXT_CUE_NAME = "NEXT";
/** An existing memory cue this close (s) to the new one is the same cue. */
const SAME_CUE_S = 0.05;

export interface XmlBeat {
  offsetMs: number;
  bpm: number;
  beatWithinBar: number;
}

export interface XmlTrack {
  row: XmlTrackRow;
  /** rekordbox's beat grid, null when not analysed. */
  beats: XmlBeat[] | null;
  cues: FullCueRow[];
  /** Where the memory cue for the next track goes (s, rekordbox time); null: none. */
  nextCueS: number | null;
}

export interface XmlPlaylist {
  name: string;
  trackIds: string[];
}

/**
 * Why a track's cues can't go through the XML unchanged (null: they can): a
 * coloured cue (its colour has no exact XML value) or a cue kind rekordbox's XML
 * has no slot for (e.g. Kind 10).
 */
export function unsupportedCue(cues: FullCueRow[]): string | null {
  for (const c of cues) {
    if (!isMemoryCue(c.Kind) && HOT_CUE_NUM_BY_KIND[c.Kind] === undefined) {
      return `a cue of a kind the XML can't hold (Kind ${c.Kind})`;
    }
    // rekordbox 7 saves its own memory loops (plain and active) with Color 255 / ColorTableIndex 0: no colour
    const defaultMemory = isMemoryCue(c.Kind) && c.Color === 255 && c.ColorTableIndex === 0;
    if (c.Color !== null && c.Color !== -1 && !defaultMemory) return "a coloured cue";
  }
  return null;
}

const escapeXml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // control characters are not allowed in XML 1.0
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/**
 * A local file as rekordbox writes it: `file://localhost/D:/Music/My%20Track.mp3`,
 * `file://localhost/Users/me/Music/My%20Track.mp3` on macOS (one slash, not two).
 */
export function toLocation(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").replace(/^\/+/, "").split("/");
  return (
    "file://localhost/" +
    parts.map((p, i) => (i === 0 && /^[A-Za-z]:$/.test(p) ? p : encodeURIComponent(p))).join("/")
  );
}

const attrs = (a: Record<string, string | number | null | undefined>) =>
  Object.entries(a)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}="${escapeXml(String(v))}"`)
    .join(" ");

const secs = (ms: number) => (ms / 1000).toFixed(3);

/** A TEMPO at the first beat and wherever the tempo changes. */
function tempoLines(beats: XmlBeat[]): string[] {
  const lines: string[] = [];
  let lastBpm: number | null = null;
  for (const b of beats) {
    if (b.bpm === lastBpm) continue;
    lastBpm = b.bpm;
    lines.push(
      `      <TEMPO ${attrs({
        Inizio: secs(b.offsetMs),
        Bpm: b.bpm.toFixed(2),
        Metro: "4/4",
        Battito: b.beatWithinBar
      })}/>`
    );
  }
  return lines;
}

function cueLines(cues: FullCueRow[], nextCueS: number | null): string[] {
  const marks: { start: number; line: string }[] = [];
  for (const c of cues) {
    const num = isMemoryCue(c.Kind) ? -1 : HOT_CUE_NUM_BY_KIND[c.Kind];
    if (num === undefined) continue;
    const loop = c.OutMsec !== null && c.OutMsec > c.InMsec;
    marks.push({
      start: c.InMsec,
      line: `      <POSITION_MARK ${attrs({
        Name: c.Comment ?? "",
        Type: loop ? 4 : 0,
        Start: secs(c.InMsec),
        End: loop ? secs(c.OutMsec!) : null,
        Num: num
      })}/>`
    });
  }
  const hasNext =
    nextCueS !== null &&
    cues.some((c) => isMemoryCue(c.Kind) && Math.abs(c.InMsec / 1000 - nextCueS) <= SAME_CUE_S);
  if (nextCueS !== null && !hasNext) {
    const ms = Math.round(nextCueS * 1000);
    marks.push({
      start: ms,
      line: `      <POSITION_MARK ${attrs({ Name: NEXT_CUE_NAME, Type: 0, Start: secs(ms), Num: -1 })}/>`
    });
  }
  return marks.sort((a, b) => a.start - b.start).map((m) => m.line);
}

function trackXml(t: XmlTrack, trackId: number): string {
  const r = t.row;
  const head = `    <TRACK ${attrs({
    TrackID: trackId,
    Name: r.Title ?? "",
    Artist: r.Artist ?? "",
    Composer: r.Composer ?? "",
    Album: r.Album ?? "",
    Grouping: "",
    Genre: r.Genre ?? "",
    Kind: r.FileType !== null ? FILE_KIND[r.FileType] : undefined,
    Size: r.FileSize,
    TotalTime: r.Length,
    DiscNumber: r.DiscNo ?? 0,
    TrackNumber: r.TrackNo ?? 0,
    Year: r.ReleaseYear ?? 0,
    AverageBpm: r.BPM !== null ? (r.BPM / 100).toFixed(2) : undefined,
    DateAdded: r.StockDate,
    BitRate: r.BitRate,
    SampleRate: r.SampleRate,
    Comments: r.Commnt ?? "",
    PlayCount: r.DJPlayCount ?? 0,
    Rating: Math.max(0, Math.min(5, r.Rating ?? 0)) * 51,
    Location: toLocation(r.FolderPath),
    Remixer: r.Remixer ?? "",
    Tonality: r.KeyName ?? "",
    Label: r.Label ?? "",
    Mix: r.Subtitle ?? "",
    Colour: r.ColorID ? TRACK_COLOUR[r.ColorID] : undefined
  })}`;
  const body = [...(t.beats ? tempoLines(t.beats) : []), ...cueLines(t.cues, t.nextCueS)];
  return body.length ? `${head}>\n${body.join("\n")}\n    </TRACK>` : `${head}/>`;
}

export function buildRekordboxXml(
  tracks: XmlTrack[],
  playlists: XmlPlaylist[],
  folderName: string
): string {
  const keyOf = new Map(tracks.map((t, i) => [t.row.ID, i + 1] as const));
  const lists = playlists.map((p) => {
    const keys = p.trackIds.map((id) => keyOf.get(id)).filter((k): k is number => !!k);
    return [
      `      <NODE ${attrs({ Name: p.name, Type: 1, KeyType: 0, Entries: keys.length })}>`,
      ...keys.map((k) => `        <TRACK Key="${k}"/>`),
      "      </NODE>"
    ].join("\n");
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "",
    '<DJ_PLAYLISTS Version="1.0.0">',
    '  <PRODUCT Name="ledroom" Version="1.0.0" Company=""/>',
    `  <COLLECTION Entries="${tracks.length}">`,
    ...tracks.map((t, i) => trackXml(t, i + 1)),
    "  </COLLECTION>",
    "  <PLAYLISTS>",
    '    <NODE Type="0" Name="ROOT" Count="1">',
    `    <NODE ${attrs({ Name: folderName, Type: 0, Count: playlists.length })}>`,
    ...lists,
    "    </NODE>",
    "    </NODE>",
    "  </PLAYLISTS>",
    "</DJ_PLAYLISTS>",
    ""
  ].join("\n");
}
