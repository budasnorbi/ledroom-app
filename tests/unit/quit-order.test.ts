import { expect, it, vi } from "vitest";
import { DeckMixService } from "@backend/nest/features/led/deck-mix.service";
import { LedService } from "@backend/nest/features/led/led.service";
import { ShowAutoGenService } from "@backend/nest/features/led/show-auto-gen.service";
import { SongRequestService } from "@backend/nest/features/song-request/song-request.service";

const get = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, safeStorage: {}, shell: {} }));
vi.mock("@backend/nest/app.module", () => ({ AppModule: class {} }));
vi.mock("@nestjs/core", () => ({
  NestFactory: {
    createApplicationContext: async () => ({
      get,
      enableShutdownHooks: () => undefined,
      init: async () => undefined,
      close: () => new Promise(() => undefined) // a module that hangs: a backup, a sync
    })
  }
}));

it("quitting ends the show generator and the downloads also when another module hangs", async () => {
  const stopped: string[] = [];
  const says = (what: string) => async () => void stopped.push(what);
  get.mockImplementation(
    (service: unknown) =>
      new Map<unknown, object>([
        [LedService, { shutdown: says("lights") }],
        [DeckMixService, { shutdown: says("deck lights") }],
        [ShowAutoGenService, { onModuleDestroy: says("generator") }],
        [SongRequestService, { stop: says("requests") }]
      ]).get(service) ?? {}
  );
  const { bootstrapNest } = await import("@backend/nest/main");
  void (await bootstrapNest()).close();
  await new Promise((r) => setTimeout(r, 20));
  expect(stopped.sort()).toEqual(["deck lights", "generator", "lights", "requests"]);
});
