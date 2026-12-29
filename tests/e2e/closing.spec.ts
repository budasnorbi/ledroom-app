import { _electron as electron, expect, test } from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";

test("closing the window ends LEDroom, though a hidden window is left", async () => {
  test.skip(process.platform === "darwin", "macOS apps stay open");
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-"));
  // no rekordbox library: nothing of the real one is opened
  const env = { ...process.env, LEDROOM_REKORDBOX_DB: path.join(userData, "none.db") } as Record<
    string,
    string
  >;
  // VS Code runs Electron as Node for its tools
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: [".", "--mute-audio", `--user-data-dir=${userData}`],
    cwd: path.resolve(__dirname, "../.."),
    env
  });
  await app.firstWindow();
  const child = app.process();
  let ended = false;
  child.once("exit", () => (ended = true));
  try {
    // the song request card, once shown, is only hidden
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows()[0];
      new BrowserWindow({ show: false });
      setTimeout(() => main.close(), 100);
    });
    await expect.poll(() => ended, { timeout: 10_000 }).toBe(true);
  } finally {
    if (!ended) child.kill();
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5 });
  }
});
