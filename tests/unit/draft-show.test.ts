import { describe, expect, it } from "vitest";
import { PHRASE_BEATS, draftPhrases } from "@renderer/utils/draft-show";
import type { SectionKind } from "@renderer/utils/song-structure";

const structure = (kind: SectionKind[]) => ({ kind, gap: kind.map(() => false) });

describe("draftPhrases", () => {
  it("is empty without a beat grid", () => {
    expect(draftPhrases(0, structure(["drop"]))).toEqual([]);
  });

  it("splits detected calm-then-drop into intro and drop", () => {
    const kind: SectionKind[] = [...Array(4).fill("calm"), ...Array(16).fill("drop")];
    expect(draftPhrases(20, structure(kind))).toEqual([
      { start: 0, end: 4, kind: "intro" },
      { start: 4, end: 20, kind: "drop" }
    ]);
  });

  it("uses hand-made marks when present", () => {
    const marks = [
      { beat: 8, kind: "build" as const },
      { beat: 0, kind: "intro" as const }
    ];
    expect(draftPhrases(20, structure(Array(20).fill("calm")), marks)).toEqual([
      { start: 0, end: 8, kind: "intro" },
      { start: 8, end: 20, kind: "build" }
    ]);
  });

  it("merges a section shorter than 4 beats into the one before", () => {
    const marks = [
      { beat: 0, kind: "calm" as const },
      { beat: 10, kind: "build" as const },
      { beat: 12, kind: "drop" as const }
    ];
    expect(draftPhrases(30, structure(Array(30).fill("calm")), marks)).toEqual([
      { start: 0, end: 12, kind: "calm" },
      { start: 12, end: 30, kind: "drop" }
    ]);
  });

  it("cuts long sections every 16 bars and joins a short tail", () => {
    const out = draftPhrases(70, structure(Array(70).fill("build")));
    expect(out).toEqual([
      { start: 0, end: PHRASE_BEATS, kind: "build" },
      { start: PHRASE_BEATS, end: 70, kind: "build" }
    ]);
    expect(draftPhrases(66, structure(Array(66).fill("build")))).toEqual([
      { start: 0, end: 66, kind: "build" }
    ]);
  });

  it("merges a short final section into the one before", () => {
    const marks = [
      { beat: 0, kind: "intro" as const },
      { beat: 64, kind: "drop" as const }
    ];
    expect(draftPhrases(66, structure(Array(66).fill("calm")), marks)).toEqual([
      { start: 0, end: 66, kind: "intro" }
    ]);
  });
});
