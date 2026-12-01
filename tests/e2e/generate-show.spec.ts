/**
 * End to end: the real app with a copy of its data (the user's regions stay
 * untouched) and the show switched off (nothing is sent to the strip). Opens a
 * song from the rekordbox library, generates a show with the offline rules,
 * checks it on the waveform, undoes it.
 *
 * Needs this machine's rekordbox library with the song below; run with
 * `pnpm exec electron-vite build && pnpm exec playwright test`.
 */
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";

const SONG = "Virus (How About Now)";
// Electron's appData folder (app.getPath("appData")) on each platform
const ELECTRON_APP_DATA =
  process.platform === "win32"
    ? (process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"))
    : process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"));
// the app's data folder; "electron-trpc-react" before the app was renamed (moved on its next
// start). Undefined on a machine where the app never ran: the test starts from empty data.
const APP_DATA = ["LEDroom", "electron-trpc-react"]
  .map((name) => path.join(ELECTRON_APP_DATA, name))
  .find((dir) => fs.existsSync(path.join(dir, "ledroom-timeline.db")));

/** A fresh folder with a copy of the app's data: timeline database (regions, strips) and the strips' saved effect lists. */
function copyOfAppData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-"));
  if (!APP_DATA) return dir;
  for (const file of [
    "ledroom-timeline.db",
    "ledroom-timeline.db-wal",
    "ledroom-timeline.db-shm"
  ]) {
    const from = path.join(APP_DATA, file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, file));
  }
  const catalogs = path.join(APP_DATA, "wled-catalogs");
  if (fs.existsSync(catalogs))
    fs.cpSync(catalogs, path.join(dir, "wled-catalogs"), { recursive: true });
  return dir;
}

/**
 * The app's environment: the offline rules (an unreachable AI answers the health
 * check with "offline" at once), and Electron as an app even when started from a
 * tool that runs it as Node (VS Code sets ELECTRON_RUN_AS_NODE).
 */
function appEnv(): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)
  );
  delete env.ELECTRON_RUN_AS_NODE;
  return { ...env, MAIN_VITE_LLM_URL: "http://127.0.0.1:9" };
}

const regions = (win: Page) => win.locator('[part~="region"]');

/** Zooms the waveform all the way out: it only renders the regions in view. */
async function zoomOut(win: Page) {
  const box = (await win.locator("#waveform-player").boundingBox())!;
  await win.mouse.move(box.x + box.width / 2, box.y + 60);
  for (let i = 0; i < 30; i++) await win.mouse.wheel(0, 400);
  await win.waitForTimeout(300);
}

test("generates a show for a song, shows it on the waveform, and undoes it", async () => {
  // it runs on a copy of this machine's app data and needs a strip from it
  test.skip(!APP_DATA, "no LEDroom app data on this machine (add a strip in the app first)");
  const userData = copyOfAppData();
  const app = await electron.launch({
    args: [".", `--user-data-dir=${userData}`],
    cwd: path.resolve(__dirname, "../.."),
    env: appEnv()
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByText("LEDroom").first()).toBeVisible();

    // nothing goes to the real strip
    await win
      .getByRole("radio", { name: "Off" })
      .or(win.getByRole("button", { name: "Off" }))
      .first()
      .click();

    // open the song
    const search = win.getByPlaceholder("Search songs or artists…");
    await search.click();
    await search.fill(SONG);
    await win.getByRole("option", { name: SONG }).first().click();

    // ready once the audio is decoded and analysed
    const generate = win.getByRole("button", { name: "Generate", exact: true });
    // the button's tooltip says what it waits for
    const waitingFor = () => generate.locator("xpath=..").getAttribute("title");
    await expect
      .poll(async () => ((await generate.isEnabled()) ? "ready" : await waitingFor()), {
        timeout: 120_000
      })
      .toBe("ready");
    await zoomOut(win);
    const before = await regions(win).count();

    // the full show (the rules' looks): the plain Generate makes an all-Solid draft
    await win.getByRole("button", { name: "More ways to generate" }).click();
    await win.getByRole("button", { name: /^Full show/ }).click();
    await expect(win.getByText(/Generated \d+ regions with rules/)).toBeVisible({
      timeout: 60_000
    });
    await expect.poll(() => regions(win).count()).toBeGreaterThan(5);
    await expect(regions(win).filter({ hasText: "Drop 1" }).first()).toBeAttached();
    // every region names its effect on the waveform
    await expect(regions(win).filter({ hasText: "·" }).first()).toBeAttached();

    // one undo step brings the old regions back
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => regions(win).count(), { timeout: 10_000 }).toBe(before);
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
