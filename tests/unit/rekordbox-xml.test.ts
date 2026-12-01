/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import type {
  FullCueRow,
  XmlTrackRow
} from "../../src/backend/nest/features/rekordbox-db/rekordbox-db.repository";
import {
  buildRekordboxXml,
  toLocation,
  unsupportedCue,
  type XmlTrack
} from "../../src/backend/nest/features/set-builder/rekordbox-xml";

const row = (id: string, p: Partial<XmlTrackRow> = {}): XmlTrackRow => ({
  ID: id,
  Title: `Track ${id}`,
  Artist: "Artist",
  Composer: null,
  Album: null,
  Genre: "House",
  Label: "Energy 7",
  Remixer: null,
  KeyName: "8A",
  FileType: 1,
  FileSize: 1234,
  Length: 300,
  DiscNo: null,
  TrackNo: 3,
  ReleaseYear: 2020,
  BPM: 12800,
  StockDate: "2026-05-27",
  BitRate: 320,
  SampleRate: 44100,
  Commnt: "8A - Energy 7",
  DJPlayCount: 2,
  Rating: 5,
  ColorID: "0",
  Subtitle: "Extended Mix",
  FolderPath: `D:/Music/${id}.mp3`,
  AnalysisDataPath: null,
  ...p
});

const cue = (kind: number, inMs: number, p: Partial<FullCueRow> = {}): FullCueRow => ({
  ContentID: "1",
  Kind: kind,
  InMsec: inMs,
  OutMsec: -1,
  Color: -1,
  ColorTableIndex: null,
  Comment: null,
  ...p
});

const xmlOf = (tracks: XmlTrack[]) =>
  buildRekordboxXml(
    tracks,
    [{ name: "Xmas & Co", trackIds: tracks.map((t) => t.row.ID) }],
    "ledroom sets"
  );

describe("toLocation", () => {
  it("writes a Windows path as rekordbox does, each part encoded", () => {
    expect(toLocation("D:\\Music\\A & B\\Ünder #1 (Mix).mp3")).toBe(
      "file://localhost/D:/Music/A%20%26%20B/%C3%9Cnder%20%231%20(Mix).mp3"
    );
    expect(decodeURIComponent(toLocation("D:/Music/x y.mp3").slice(17))).toBe("D:/Music/x y.mp3");
  });

  it("writes a macOS path with a single slash after localhost", () => {
    expect(toLocation("/Users/dj/Music/A & B/x y.mp3")).toBe(
      "file://localhost/Users/dj/Music/A%20%26%20B/x%20y.mp3"
    );
  });
});

describe("buildRekordboxXml", () => {
  it("carries every tag, so an import overwrites nothing with blanks", () => {
    const xml = xmlOf([{ row: row("1"), beats: null, cues: [], nextCueS: null }]);
    for (const part of [
      'Name="Track 1"',
      'Genre="House"',
      'Label="Energy 7"',
      'Comments="8A - Energy 7"',
      'Tonality="8A"',
      'AverageBpm="128.00"',
      'Rating="255"',
      'PlayCount="2"',
      'DateAdded="2026-05-27"',
      'Mix="Extended Mix"',
      'Kind="MP3 File"',
      'TotalTime="300"',
      'Location="file://localhost/D:/Music/1.mp3"'
    ]) {
      expect(xml).toContain(part);
    }
    expect(xml).not.toContain("Colour="); // no colour (ID 0)
  });

  it("writes the grid as a TEMPO at the start and at each tempo change", () => {
    const beats = [
      { offsetMs: 25, bpm: 128, beatWithinBar: 1 },
      { offsetMs: 494, bpm: 128, beatWithinBar: 2 },
      { offsetMs: 963, bpm: 130, beatWithinBar: 3 },
      { offsetMs: 1425, bpm: 130, beatWithinBar: 4 }
    ];
    const xml = xmlOf([{ row: row("1"), beats, cues: [], nextCueS: null }]);
    expect(xml.match(/<TEMPO /g)).toHaveLength(2);
    expect(xml).toContain('<TEMPO Inizio="0.025" Bpm="128.00" Metro="4/4" Battito="1"/>');
    expect(xml).toContain('<TEMPO Inizio="0.963" Bpm="130.00" Metro="4/4" Battito="3"/>');
  });

  it("keeps the hot cues (slots A-H) and adds the NEXT memory cue, in time order", () => {
    const cues = [cue(1, 0), cue(2, 30000, { Comment: "intro <end>" }), cue(6, 250000)];
    const xml = xmlOf([{ row: row("1"), beats: null, cues, nextCueS: 249.5 }]);
    const marks = xml.match(/<POSITION_MARK [^>]*\/>/g)!;
    expect(marks).toEqual([
      '<POSITION_MARK Name="" Type="0" Start="0.000" Num="0"/>',
      '<POSITION_MARK Name="intro &lt;end&gt;" Type="0" Start="30.000" Num="1"/>',
      '<POSITION_MARK Name="NEXT" Type="0" Start="249.500" Num="-1"/>',
      '<POSITION_MARK Name="" Type="0" Start="250.000" Num="4"/>'
    ]);
  });

  it("does not add the NEXT cue twice (exported and imported before)", () => {
    const cues = [cue(0, 249500, { Comment: "NEXT" })];
    const xml = xmlOf([{ row: row("1"), beats: null, cues, nextCueS: 249.52 }]);
    expect(xml.match(/Num="-1"/g)).toHaveLength(1);
  });

  it("keeps loops as loops", () => {
    const xml = xmlOf([
      { row: row("1"), beats: null, cues: [cue(3, 10000, { OutMsec: 12000 })], nextCueS: null }
    ]);
    expect(xml).toContain('<POSITION_MARK Name="" Type="4" Start="10.000" End="12.000" Num="2"/>');
  });

  it("writes a memory loop (Kind 4) as a memory loop, and counts it as the NEXT cue", () => {
    const cues = [cue(4, 249500, { OutMsec: 264500, Color: 255, ColorTableIndex: 0, Comment: "" })];
    const xml = xmlOf([{ row: row("1"), beats: null, cues, nextCueS: 249.5 }]);
    expect(xml.match(/<POSITION_MARK [^>]*\/>/g)).toEqual([
      '<POSITION_MARK Name="" Type="4" Start="249.500" End="264.500" Num="-1"/>'
    ]);
  });

  it("puts the sets in a folder, their tracks by key", () => {
    const xml = buildRekordboxXml(
      [
        { row: row("a"), beats: null, cues: [], nextCueS: null },
        { row: row("b"), beats: null, cues: [], nextCueS: null }
      ],
      [{ name: "Xmas & Co", trackIds: ["b", "a", "missing"] }],
      "ledroom sets"
    );
    expect(xml).toContain('<COLLECTION Entries="2">');
    expect(xml).toContain('<NODE Name="ledroom sets" Type="0" Count="1">');
    expect(xml).toMatch(
      /<NODE Name="Xmas &amp; Co" Type="1" KeyType="0" Entries="2">\s*<TRACK Key="2"\/>\s*<TRACK Key="1"\/>/
    );
  });
});

describe("well-formed", () => {
  it("parses as XML, odd characters in tags included", () => {
    const xml = xmlOf([
      {
        row: row("1", { Title: `Tom & "Jerry" <Live> 'Mix'\u0001`, Commnt: "a\u000bb" }),
        beats: [{ offsetMs: 25, bpm: 128, beatWithinBar: 1 }],
        cues: [cue(2, 30000, { Comment: "drop & go" })],
        nextCueS: 200
      }
    ]);
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    const track = doc.querySelector("COLLECTION > TRACK")!;
    expect(track.getAttribute("Name")).toBe(`Tom & "Jerry" <Live> 'Mix'`);
    expect(doc.querySelectorAll("TRACK > POSITION_MARK")).toHaveLength(2);
    expect(doc.querySelector('NODE[Name="Xmas & Co"] > TRACK')!.getAttribute("Key")).toBe("1");
  });
});

describe("unsupportedCue", () => {
  it("refuses coloured cues and kinds without an XML slot", () => {
    expect(unsupportedCue([cue(0, 1), cue(1, 2), cue(9, 3)])).toBeNull();
    expect(unsupportedCue([cue(10, 1)])).toMatch(/Kind 10/);
    expect(unsupportedCue([cue(2, 1, { Color: 255, ColorTableIndex: 0 })])).toBe("a coloured cue");
  });

  it("takes rekordbox 7's memory loops (Kind 4, saved with Color 255 / table 0)", () => {
    expect(unsupportedCue([cue(4, 1, { OutMsec: 2, Color: 255, ColorTableIndex: 0 })])).toBeNull();
    expect(unsupportedCue([cue(4, 1, { OutMsec: 2, Color: 3, ColorTableIndex: 2 })])).toBe(
      "a coloured cue"
    );
  });
});
