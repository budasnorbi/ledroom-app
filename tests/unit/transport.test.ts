import { TransportService } from "@backend/nest/features/led/transport.service";
import { performance } from "perf_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("TransportService", () => {
  let now = 0;
  let transport: TransportService;

  beforeEach(() => {
    now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    transport = new TransportService();
  });

  it("runs on the wall clock while playing and stands still when paused", () => {
    transport.play(1000);
    now = 250;
    expect(transport.currentTimeMs()).toBe(1250);
    transport.pause();
    now = 900;
    expect(transport.currentTimeMs()).toBe(1250);
  });

  it("corrects a small sync difference gradually", () => {
    transport.play(1000);
    now = 100;
    transport.sync(1120); // 20 ms ahead of the clock (1100)
    expect(transport.currentTimeMs()).toBeCloseTo(1106); // 30 % of it
  });

  it("snaps to a large sync difference", () => {
    transport.play(1000);
    now = 100;
    transport.sync(5000);
    expect(transport.currentTimeMs()).toBe(5000);
  });

  it("takes any sync while paused", () => {
    transport.play(1000);
    transport.pause();
    transport.sync(1010);
    expect(transport.currentTimeMs()).toBe(1010);
  });

  it("takes a new song's tempo and stops at its start", () => {
    transport.play(1000);
    transport.loadGrid({ bpm: 128, encoderDelayMs: 0, beats: [] } as never);
    expect(transport.getBpm()).toBe(128);
    expect(transport.isPlaying()).toBe(false);
    expect(transport.currentTimeMs()).toBe(0);
  });
});
