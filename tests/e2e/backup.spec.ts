import { _electron as electron, expect, type Page, test } from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";

const call = <T>(win: Page, procedure: string, input: unknown = null): Promise<T> =>
  win.evaluate(
    ([p, i]) =>
      (
        window as unknown as {
          electron: { sendTrpcEvent: (e: { procedureName: string; data: string }) => Promise<T> };
        }
      ).electron.sendTrpcEvent({ procedureName: p as string, data: JSON.stringify(i) }),
    [procedure, input] as const
  );

const effect = {
  ...{ fx: 0, sx: 128, ix: 128, c1: 128, c2: 128, c3: 16, pal: 0 },
  ...{ o1: false, o2: false, o3: false },
  col: [
    [255, 0, 0],
    [0, 0, 0],
    [0, 0, 0]
  ]
};

test("a show deleted by mistake comes back with a backup restored in Settings", async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-"));
  // no rekordbox library: nothing of the real one is opened
  const env = { ...process.env, LEDROOM_REKORDBOX_DB: path.join(userData, "none.db") } as Record<
    string,
    string
  >;
  // VS Code runs Electron as Node for its tools
  delete env.ELECTRON_RUN_AS_NODE;
  const start = () =>
    electron.launch({
      args: [".", "--mute-audio", `--user-data-dir=${userData}`],
      cwd: path.resolve(__dirname, "../.."),
      env
    });
  const shows = (win: Page) => call<{ id: string }[]>(win, "ledListRegions", { songId: "song" });

  let app = await start();
  try {
    let win = await app.firstWindow();
    const region = { songId: "song", label: "Drop", startMs: 0, endMs: 1000, effect };
    const { id } = await call<{ id: string }>(win, "ledUpsertRegion", region);
    await call(win, "backupNow");
    await call(win, "ledSaveRegions", { regions: [], deleteIds: [id] });
    expect(await shows(win)).toEqual([]);

    await win.getByRole("button", { name: "Settings" }).click();
    await win.getByRole("button", { name: "Backups" }).click();
    const withShow = win.locator("[data-backups] li", { hasText: "1 song with a show" });
    await withShow.getByRole("button").click();
    const closed = app.waitForEvent("close");
    await win.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
    await closed;

    app = await start();
    win = await app.firstWindow();
    expect((await shows(win)).map((r) => r.id)).toEqual([id]);
    // the state before the restore is a backup of its own
    const { backups } = await call<{ backups: { songs: number }[] }>(win, "backupStatus");
    expect(backups.some((b) => b.songs === 0)).toBe(true);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5 });
  }
});
