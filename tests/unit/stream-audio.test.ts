import type { SongAudio } from "@backend/nest/features/led/audio-signals";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { WledEffect } from "@backend/nest/features/led/led.types";
import { AUDIO_FRAMES, withAudio } from "@backend/nest/features/led/stream-audio";
import { encodeStatePacket, NO_AUDIO } from "@backend/nest/features/led/wled.stream";
import { describe, expect, it } from "vitest";

const HEADER = 10;
const SEGMENT3 = 32;

/** 100 frames a second: frame i = level i (0..255). */
const ramp = Uint8Array.from({ length: 256 }, (_, i) => i);
const song: SongAudio = { kick: ramp, bass: ramp.map((v) => 255 - v) };

const fx = (over: Partial<WledEffect>): WledEffect => ({ ...DEFAULT_WLED_EFFECT, ...over });
const pump = (signal: "kick" | "bass") =>
  fx({ fxName: "Solid", audio: { bri: { signal, amount: 1, floor: 0.2 } } });

describe("audio slots of a packet", () => {
  it("sends each followed signal once, from the time the packet is shown", () => {
    const { segments, audio } = withAudio([
      { segment: { segId: 0, effect: pump("kick") }, song, atMs: 100 },
      { segment: { segId: 1, effect: pump("kick") }, song, atMs: 100 },
      { segment: { segId: 2, effect: pump("bass") }, song, atMs: 100 },
      { segment: { segId: 3, effect: fx({ fxName: "Fest Strobe" }) }, song, atMs: 100 }
    ]);
    expect(audio.slots).toHaveLength(2);
    expect(Array.from(audio.slots[0])).toEqual(
      Array.from({ length: AUDIO_FRAMES }, (_, i) => 10 + i)
    );
    expect(segments.map((s) => s.audio?.bri.slot)).toEqual([0, 0, 1, undefined]);
    expect(segments[0].audio?.bri).toEqual({ slot: 0, amount: 1, floor: 0.2 });
  });

  it("follows nothing without the song's audio, and follows a deck's pitch", () => {
    const none = withAudio([{ segment: { segId: 0, effect: pump("kick") }, song: null, atMs: 0 }]);
    expect(none.segments[0].audio).toBeUndefined();
    const fast = withAudio([
      { segment: { segId: 0, effect: pump("kick") }, song, atMs: 0, rate: 2 }
    ]);
    expect(Array.from(fast.audio.slots[0]).slice(0, 3)).toEqual([0, 2, 4]);
  });

  it("encodes LRF3 with the audio block", () => {
    const { segments, audio } = withAudio([
      { segment: { segId: 5, effect: pump("kick") }, song, atMs: 0 },
      { segment: { segId: 6 }, song, atMs: 0 }
    ]);
    const buf = encodeStatePacket(1, false, segments, audio);
    expect(buf.toString("ascii", 0, 4)).toBe("LRF3");
    expect(buf.length).toBe(HEADER + 2 * SEGMENT3 + 3 + AUDIO_FRAMES);
    expect(Array.from(buf.subarray(HEADER + 29, HEADER + 32))).toEqual([0, 255, 51]);
    const s1 = HEADER + SEGMENT3;
    expect(buf[s1 + 1]).toBe(0); // off
    expect(buf[s1 + 29]).toBe(NO_AUDIO);
    const a = HEADER + 2 * SEGMENT3;
    expect(Array.from(buf.subarray(a, a + 3))).toEqual([1, AUDIO_FRAMES, 10]);
    expect(buf[a + 3 + 2]).toBe(2);
  });

  it("stays LRF2 for firmware without audio", () => {
    const buf = encodeStatePacket(1, false, [{ segId: 5, effect: pump("kick") }]);
    expect(buf.toString("ascii", 0, 4)).toBe("LRF2");
    expect(buf.length).toBe(HEADER + 29);
  });
});
