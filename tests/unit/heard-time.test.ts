import { afterEach, describe, expect, it, vi } from "vitest";
import type WebAudioPlayer from "wavesurfer.js/dist/webaudio.js";
import { heardTimeOf } from "@renderer/components/waveform/heard-time";

const audio = (over: Record<string, unknown>) => over as unknown as WebAudioPlayer;

afterEach(() => vi.restoreAllMocks());

describe("heardTimeOf", () => {
  it("uses the plain time while paused", () => {
    const t = heardTimeOf(audio({ paused: true, currentTime: 1.5 }));
    expect(t()).toBe(1500);
  });

  it("follows the audio output clock while playing", () => {
    vi.spyOn(performance, "now").mockReturnValue(1500);
    const t = heardTimeOf(
      audio({
        paused: false,
        currentTime: 33,
        playbackPosition: 30,
        playStartTime: 10,
        audioContext: {
          getOutputTimestamp: () => ({ contextTime: 12.5, performanceTime: 1000 })
        }
      })
    );
    // 30 + (12.5 - 10) + (1.5 - 1) = 33 s
    expect(t()).toBeCloseTo(33_000, 6);
  });

  it("falls back to subtracting the output latency without a timestamp", () => {
    const t = heardTimeOf(
      audio({
        paused: false,
        currentTime: 5,
        playbackPosition: 5,
        playStartTime: 0,
        audioContext: {
          getOutputTimestamp: () => ({ contextTime: 0, performanceTime: undefined }),
          outputLatency: 0.02,
          baseLatency: 0.01
        }
      })
    );
    expect(t()).toBeCloseTo(4970, 6);
  });

  it("never returns a negative time", () => {
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const t = heardTimeOf(
      audio({
        paused: false,
        currentTime: 0,
        playbackPosition: 0,
        playStartTime: 1,
        audioContext: {
          getOutputTimestamp: () => ({ contextTime: 0.5, performanceTime: 2000 }),
          outputLatency: 0.1,
          baseLatency: 0.05
        }
      })
    );
    // 0 + (0.5 - 1) + (1 - 2) = -1.5 s -> clamped
    expect(t()).toBe(0);
  });
});
