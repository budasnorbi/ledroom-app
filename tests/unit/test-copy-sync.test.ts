import { RekordboxSyncService } from "@backend/nest/features/set-builder/rekordbox-sync.service";
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "", commandLine: { hasSwitch: (s: string) => s === "user-data-dir" } }
}));
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["", false],
  ["copy/master.db", true]
])("a test copy with the library '%s' opens rekordbox's: %s", async (library, opens) => {
  vi.stubEnv("LEDROOM_REKORDBOX_DB", library);
  const open = vi.fn(async () => []);
  const sets = new InMemorySetRepository();
  const service = new RekordboxSyncService({ withOwnConnection: open } as never, sets);
  service.onApplicationBootstrap();
  await service.onModuleDestroy();
  expect(open.mock.calls.length > 0).toBe(opens);
});
