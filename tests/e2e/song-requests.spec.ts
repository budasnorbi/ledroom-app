/**
 * End to end: the Song Requests tab on a temp user data dir. It switches the public
 * address off (no Tailscale Funnel in tests), moves the guest page to a free port,
 * starts the server from the tab, opens the guest page the way a phone does (QR key
 * link, cookie) and stops it again. No song is downloaded.
 *
 * Run with `pnpm exec electron-vite build && pnpm --filter song-request-web build &&
 * pnpm exec playwright test song-requests`.
 */
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";
import { copyLibrary } from "./rekordbox-copy";

const PORT = 3987;

function appEnv(): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)
  );
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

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

test.describe.serial("Song Requests", () => {
  let app: ElectronApplication;
  let win: Page;
  let userData: string;
  // kept in the app DB: read through the app
  const settings = async () =>
    (
      await call<{ settings: { tunnel: string; guestPort: number; outDir: string } }>(
        win,
        "songRequestStatus"
      )
    ).settings;
  /** The key inside the QR code's link (?k=). */
  const partyKey = async () => {
    const qr = await call<{ link: string } | null>(win, "songRequestQr", { ip: null });
    return qr ? new URL(qr.link).searchParams.get("k") : null;
  };

  test.beforeAll(async () => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-requests-"));
    app = await electron.launch({
      args: [".", "--mute-audio", `--user-data-dir=${userData}`],
      cwd: path.resolve(__dirname, "../.."),
      env: { ...appEnv(), ...(await copyLibrary(userData)) }
    });
    win = await app.firstWindow();
  });

  test.afterAll(async () => {
    await app?.close();
    try {
      fs.rmSync(userData, { recursive: true, force: true });
    } catch {
      // a file still locked on Windows: the temp dir stays
    }
  });

  test("asks for the download folder first, then opens the tab with the server stopped", async () => {
    await win.getByRole("radio", { name: "Song Requests" }).click();
    const setup = win.getByRole("textbox", { name: "Download folder", exact: true });
    const stopped = win.getByText("Stopped", { exact: true });
    // a repo with the old standalone server's .env imports its folder: no setup card then
    await expect(setup.or(stopped)).toBeVisible({ timeout: 60_000 });
    if (await setup.isVisible()) {
      await setup.fill(path.join(userData, "setup-downloads"));
      await win.getByRole("button", { name: "Save and open Song Requests" }).click();
    }
    await expect(win.getByText("Stopped", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(win.getByText("Start the server to show the QR code.")).toBeVisible();
    // yt-dlp: its version when found, else a download link in the dependency list
    await expect(
      win.getByText(/^yt-dlp \d/).or(win.getByRole("link", { name: /Download yt-dlp/ }))
    ).toBeVisible();
  });

  test("saves WiFi-only mode, a test port and a temp download folder", async () => {
    await win.getByRole("button", { name: "Song request settings" }).click();
    await win.getByRole("combobox").filter({ hasText: "Tailscale" }).selectOption("none");
    const port = win.getByRole("spinbutton", { name: "Guest port" });
    await port.fill(String(PORT));
    await port.blur();
    const folder = win.getByRole("textbox", { name: "Download folder", exact: true });
    await folder.fill(path.join(userData, "downloads"));
    await win.getByRole("button", { name: "Save" }).click();
    await expect.poll(settings).toMatchObject({
      tunnel: "none",
      guestPort: PORT,
      outDir: path.join(userData, "downloads")
    });
    await win.keyboard.press("Escape");
  });

  test("starts the server and shows the WiFi QR code", async () => {
    await win.getByRole("button", { name: "Start" }).click();
    await expect(win.getByText("Running", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(win.getByText(`:${PORT}`, { exact: false }).first()).toBeVisible();
    await expect(
      win
        .locator("svg")
        .filter({ has: win.locator("path") })
        .first()
    ).toBeVisible();
    await expect(win.getByText("Guests must be on the same WiFi as this laptop.")).toBeVisible();
    expect(fs.existsSync(path.join(userData, "downloads"))).toBe(true);
  });

  test("the guest page lets only the QR key in", async () => {
    const base = `http://127.0.0.1:${PORT}`;
    expect((await fetch(`${base}/`)).status).toBe(403);
    const link = await fetch(`${base}/?k=${await partyKey()}`, { redirect: "manual" });
    expect(link.status).toBe(302);
    const cookie = link.headers.get("set-cookie")!.split(";")[0];
    const page = await fetch(`${base}/`, { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Request a song");
    const bad = await fetch(`${base}/api/request`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ url: "not a link" })
    });
    expect(bad.status).toBe(400);
  });

  test("a new QR key locks the old one out", async () => {
    const old = await partyKey();
    await win.getByRole("button", { name: "New", exact: true }).click();
    await win.getByRole("button", { name: "Make new QR code" }).click();
    await expect.poll(partyKey).not.toBe(old);
    const r = await fetch(`http://127.0.0.1:${PORT}/?k=${old}`, { redirect: "manual" });
    expect(r.status).toBe(403);
  });

  test("stops the server and frees the port", async () => {
    await win.getByRole("button", { name: "Stop" }).click();
    await expect(win.getByText("Stopped", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(fetch(`http://127.0.0.1:${PORT}/`)).rejects.toThrow();
  });
});
