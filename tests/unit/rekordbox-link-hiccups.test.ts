import { DeckReaderService } from "@backend/nest/features/led/deck-reader.service";
import { sendCommand } from "@backend/nest/features/song-request/rekordbox-playlist";
import net from "net";
import os from "os";
import path from "path";
import { performance } from "perf_hooks";
import { expect, it } from "vitest";

it("an ADD fails at once when rekordbox closes before its answer", async () => {
  const name = `ledroom-test-${process.pid}`;
  const pipe =
    process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  const server = net.createServer((s) => {
    s.on("error", () => undefined);
    s.once("data", () => s.destroy());
  });
  await new Promise<void>((r) => server.listen(pipe, r));
  const started = performance.now();
  await expect(sendCommand("ADD Party Requests\tC:/a.mp3", pipe, 3000)).rejects.toThrow();
  server.close();
  expect(performance.now() - started).toBeLessThan(1000);
});

it("reads the tempo slider's exact speed, only while it is reported", () => {
  const reader = new DeckReaderService();
  const empty = { valid: 0, positionSec: 0 };
  const pitchOf = (valid: number, pitchPercent: number) => {
    const deck = { valid, positionSec: 1, bpm: 126, pitchPercent, contentId: 1, playing: true };
    (reader as unknown as { update(s: unknown): void }).update({
      decks: [{ ...deck, fader: 1 }, empty, empty, empty]
    });
    return reader.getDecks()[0]!.pitch;
  };
  expect(pitchOf(0xfff, 5)).toBeCloseTo(1.05);
  expect(pitchOf(0xfff, 0)).toBe(1);
  expect(pitchOf(0xfff & ~(1 << 2), 5)).toBeUndefined();
});
