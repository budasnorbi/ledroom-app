/**
 * End to end: the whole app on fresh data with a fake WLED strip (fake-wled.ts),
 * one session, step by step: open a song, generate a show, edit it on the
 * waveform and in the editor, play it, and check what reaches the strip.
 *
 * Needs this machine's rekordbox library (and the song's stems for the Stems
 * switch); run with `pnpm exec electron-vite build && pnpm exec playwright test`.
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
import { startFakeWled, type FakeWled } from "./fake-wled";

const SONG = "Virus (How About Now)";

interface StoredRegion {
  id: string;
  label: string;
  startMs: number;
  endMs: number;
  allStrips?: boolean;
  layer?: number;
  effect: { fx: number; period?: number; col: number[][] };
  automation?: Record<string, { t: number; v: unknown }[]>;
}

/** Section marks go here, not into the real analysis-import/marks. */
const marksDir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-marks-"));

function appEnv(): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)
  );
  // VS Code runs Electron as Node for its tools
  delete env.ELECTRON_RUN_AS_NODE;
  // the offline rules: an unreachable AI is "offline" at once
  return { ...env, MAIN_VITE_LLM_URL: "http://127.0.0.1:9", LEDROOM_MARKS_DIR: marksDir };
}

/** Calls a backend procedure through the app's own bridge (window.electron). */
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

const regionEls = (win: Page) => win.locator('[part~="region"]');

/**
 * Zooms the waveform all the way out (wheel over it), so the whole song and all
 * its regions are on screen: the waveform only renders what is in view.
 */
async function zoomOut(win: Page) {
  const box = (await win.locator("#waveform-player").boundingBox())!;
  await win.mouse.move(box.x + box.width / 2, box.y + 60);
  for (let i = 0; i < 30; i++) await win.mouse.wheel(0, 400);
  await win.waitForTimeout(300);
}
/** The open song's review state. */
let review: () => Promise<string | null | undefined>;
const stored = (win: Page, songId: string) =>
  call<StoredRegion[]>(win, "ledListRegions", { songId });

test.describe.serial("LEDroom", () => {
  let app: ElectronApplication;
  let win: Page;
  let strip: FakeWled;
  let userData: string;
  let songId: string;

  test.beforeAll(async () => {
    strip = await startFakeWled();
    userData = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-"));
    app = await electron.launch({
      args: [".", `--user-data-dir=${userData}`],
      cwd: path.resolve(__dirname, "../.."),
      env: appEnv()
    });
    win = await app.firstWindow();
    review = async () =>
      (await call<{ review?: string | null }>(win, "songSettings", { songId })).review;
  });

  test.afterAll(async () => {
    await app?.close();
    await strip?.close();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(marksDir, { recursive: true, force: true });
  });

  test("starts, takes the fake strip and opens a song", async () => {
    await expect(win.getByText("LEDroom").first()).toBeVisible();
    await call(win, "wledUpsertDevice", {
      name: "Fake strip",
      host: strip.host,
      mac: "aa00bb11cc22",
      latencyMs: 0,
      idle: "off",
      x: 0,
      y: 0,
      rotation: 0
    });
    await win.reload();
    const search = win.getByPlaceholder("Search songs or artists…");
    await search.click();
    await search.fill(SONG);
    await win.getByRole("option", { name: SONG }).first().click();
    const songs = await call<{ ID: string; Title: string }[]>(win, "getSongsList");
    songId = songs.find((s) => s.Title?.startsWith(SONG))!.ID;
    const generate = win.getByRole("button", { name: "Generate", exact: true });
    await expect
      .poll(
        async () =>
          (await generate.isEnabled())
            ? "ready"
            : await generate.locator("xpath=..").getAttribute("title"),
        { timeout: 120_000 }
      )
      .toBe("ready");
  });

  test("generates a show, and undo / redo switch it off and on", async () => {
    // the full show (the rules' looks): the plain Generate makes an all-Solid draft
    await win.getByRole("button", { name: "More ways to generate" }).click();
    await win.getByRole("button", { name: /^Full show/ }).click();
    await expect(win.getByText(/Generated \d+ regions with rules/)).toBeVisible({
      timeout: 60_000
    });
    await expect.poll(async () => (await stored(win, songId)).length).toBeGreaterThan(5);
    const count = (await stored(win, songId)).length;
    await zoomOut(win);
    await expect.poll(() => regionEls(win).count()).toBe(count);
    await expect(
      regionEls(win)
        .filter({ hasText: /^Drop 1 · / })
        .first()
    ).toBeAttached();
    await expect(regionEls(win).filter({ hasText: "·" }).first()).toBeAttached();
    await expect.poll(async () => (await stored(win, songId)).length).toBe(count);

    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => regionEls(win).count()).toBe(0);
    await win.keyboard.press("ControlOrMeta+y");
    await expect.poll(() => regionEls(win).count()).toBe(count);
    await expect.poll(async () => (await stored(win, songId)).length).toBe(count);
    // a generated show waits for review: loading and undo / redo are no edits
    await win.waitForTimeout(800);
    expect((await review()) ?? null).toBeNull();
  });

  test("selecting a region opens it in the editor and previews it on the strip", async () => {
    // the show on: edits and selections go to the strip
    await win
      .getByRole("radio", { name: "App + Strip" })
      .or(win.getByRole("button", { name: "App + Strip" }))
      .first()
      .click();
    const before = strip.commands.length;
    await regionEls(win)
      .filter({ hasText: /^Drop 1 · / })
      .first()
      .click();
    await expect(win.locator('label:has-text("Name") input').first()).toHaveValue("Drop 1");
    await expect.poll(() => strip.commands.length).toBeGreaterThan(before);
    const sent = strip.commands.slice(before);
    expect(sent.some((c) => Array.isArray(c.seg))).toBe(true);
  });

  test("the editor saves a straight period and the All strips switch", async () => {
    const period = win
      .getByRole("combobox")
      .filter({ has: win.getByRole("option", { name: "1 bar" }) })
      .first();
    await period.selectOption({ label: "1 bar" });
    const toggle = win.getByRole("switch").filter({ hasText: "" }).first();
    const allStrips = win.locator('[role="switch"]').first();
    await allStrips.click();
    await expect
      .poll(async () => {
        const r = (await stored(win, songId)).find((x) => x.label === "Drop 1");
        // the store keeps "off" as no value
        return [r?.effect.period, !!r?.allStrips];
      })
      .toEqual([4, false]);
    await toggle.click();
    await expect
      .poll(async () => (await stored(win, songId)).find((x) => x.label === "Drop 1")?.allStrips)
      .toBe(true);
  });

  test("copy, paste, duplicate and delete regions", async () => {
    const count = await regionEls(win).count();
    const drop1 = regionEls(win)
      .filter({ hasText: /^Drop 1 · / })
      .first();
    // Alt + click: selected, the playhead at its start
    await drop1.click({ modifiers: ["Alt"] });
    const original = (await stored(win, songId)).find((r) => r.label === "Drop 1")!;
    await win.keyboard.press("ControlOrMeta+c");
    await expect(win.getByText('Copied "Drop 1"')).toBeVisible();
    // the show fills the song: the duplicate goes on the layer above, linked to the original
    await win.keyboard.press("ControlOrMeta+d");
    await expect.poll(() => regionEls(win).count()).toBe(count + 1);
    await expect
      .poll(async () => {
        const copy = (await stored(win, songId)).find(
          (r) => (r as { parentId?: string }).parentId === original.id
        );
        return copy && [copy.startMs, copy.layer];
      })
      .toEqual([original.endMs, 1]);
    // one undo step takes it away again
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => regionEls(win).count()).toBe(count);

    // delete the original, then paste it back into its own gap
    await drop1.click({ modifiers: ["Alt"] });
    await win.keyboard.press("Delete");
    await expect.poll(() => regionEls(win).count()).toBe(count - 1);
    await win.keyboard.press("ControlOrMeta+v");
    await expect.poll(() => regionEls(win).count()).toBe(count);
    await expect.poll(async () => (await stored(win, songId)).length).toBe(count);
    // its original is gone: the pasted region has a look of its own, in the same place
    const pasted = (await stored(win, songId)).find((r) => r.label === "Drop 1")!;
    expect(pasted).toMatchObject({ startMs: original.startMs, endMs: original.endMs });
    expect((pasted as { parentId?: string }).parentId).toBeUndefined();
    expect(pasted.effect.fx).toBe(original.effect.fx);
  });

  test("Ctrl/Cmd+click selects several regions, Delete removes them, undo brings them back", async () => {
    const count = await regionEls(win).count();
    const first = regionEls(win).nth(2);
    const second = regionEls(win).nth(4);
    await first.click();
    await second.click({ modifiers: ["ControlOrMeta"] });
    await expect(win.locator('[part~="region"][data-selected="1"]')).toHaveCount(2);
    await win.keyboard.press("Delete");
    await expect.poll(() => regionEls(win).count()).toBe(count - 2);
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => regionEls(win).count()).toBe(count);
  });

  test("Shift+click selects every region between two, by time", async () => {
    const byTime = (await stored(win, songId)).sort((a, b) => a.startMs - b.startMs);
    const el = (id: string) => win.locator(`[part~="region"][part~="${id}"]`);
    await el(byTime[1].id).click();
    await el(byTime[4].id).click({ modifiers: ["Shift"] });
    await expect(win.locator('[part~="region"][data-selected="1"]')).toHaveCount(4);
    for (const r of byTime.slice(1, 5))
      await expect(el(r.id)).toHaveAttribute("data-selected", "1");
    await win.keyboard.press("Escape");
    await expect(win.locator('[part~="region"][data-selected="1"]')).toHaveCount(0);
  });

  test("dragging a region into free space moves it", async () => {
    // free the space after the first region
    const regions = (await stored(win, songId)).sort((a, b) => a.startMs - b.startMs);
    const [target, next] = regions;
    await regionEls(win).nth(1).click();
    await win.keyboard.press("Delete");
    await expect.poll(async () => (await stored(win, songId)).length).toBe(regions.length - 1);
    const el = regionEls(win).first();
    const box = (await el.boundingBox())!;
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await win.mouse.down();
    await win.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 10 });
    await win.mouse.up();
    await expect
      .poll(async () => (await stored(win, songId)).find((r) => r.id === target.id)?.startMs ?? 0)
      .toBeGreaterThan(target.startMs);
    const moved = (await stored(win, songId)).find((r) => r.id === target.id)!;
    expect(moved.endMs).toBeLessThanOrEqual(next.endMs + 1);
    // two steps: the move, then the delete (a quick drag after a delete is not merged into it)
    await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await stored(win, songId)).find((r) => r.id === target.id)?.startMs)
      .toBe(target.startMs);
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await stored(win, songId)).length).toBe(regions.length);
    // editing a generated show by hand marks it edited
    expect(await review()).toBe("edited");
  });

  test("a region on layer 2 may overlap others and gets its own row", async () => {
    const byTime = (await stored(win, songId)).sort((x, y) => x.startMs - y.startMs);
    const [first, second] = byTime;
    const el = (id: string) => win.locator(`[part~="region"][part~="${id}"]`);
    await win.keyboard.press("Escape");
    await el(first.id).click();
    await win.getByLabel("Layer").selectOption("1");
    await expect
      .poll(async () => (await stored(win, songId)).find((r) => r.id === first.id)?.layer)
      .toBe(1);
    // its own row under the base layer
    await expect(el(first.id)).toHaveAttribute("data-layer", "1");
    const [top, base] = [await el(first.id).boundingBox(), await el(second.id).boundingBox()];
    expect(top!.y).toBeGreaterThan(base!.y + base!.height / 2 - 1);
    // dragged right, over the next region: no longer pushed aside
    const box = top!;
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await win.mouse.down();
    await win.mouse.move(
      box.x + box.width / 2 + Math.min(80, box.width / 2),
      box.y + box.height / 2,
      {
        steps: 10
      }
    );
    await win.mouse.up();
    await expect
      .poll(async () => {
        const moved = (await stored(win, songId)).find((r) => r.id === first.id)!;
        return moved.endMs > second.startMs + 1;
      })
      .toBe(true);
    // back as it was
    await win.keyboard.press("ControlOrMeta+z");
    await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await stored(win, songId)).find((r) => r.id === first.id)?.layer ?? 0)
      .toBe(0);
  });

  test("playing sends the show to the strip, pausing stops it", async () => {
    // keys on the player (Space on a focused button would press the button)
    await win.locator("#waveform-player").focus();
    const before = strip.commands.length;
    await win.keyboard.press("Space");
    await expect
      .poll(async () => (await call<{ status: string }>(win, "ledState")).status)
      .toBe("playing");
    // the scheduler applies regions as the song plays (effect id, colors, cycle clock)
    await expect
      .poll(
        () =>
          strip.commands
            .slice(before)
            .some((c) => Array.isArray(c.seg) && (c.seg as { fx?: number }[])[0]?.fx !== undefined),
        { message: "an effect command reaches the strip" }
      )
      .toBe(true);
    await win.keyboard.press("Space");
    await expect
      .poll(async () => (await call<{ status: string }>(win, "ledState")).status)
      .not.toBe("playing");
  });

  // the AI look button is hidden for now (RegionEditor SHOW_AI_LOOK)
  test.skip("AI enhance says when the local AI is offline", async () => {
    await zoomOut(win);
    const [, , third] = (await stored(win, songId)).sort((a, b) => a.startMs - b.startMs);
    // select the region, then the editor's button (no buttons on the waveform: no misclicks)
    await win.locator(`[part~="region"][part~="${third.id}"]`).click();
    await win.getByRole("button", { name: "AI look" }).click();
    await expect(win.getByText("The local AI is offline.")).toBeVisible({ timeout: 20_000 });
  });

  test("the minimap shows the song's structure", async () => {
    await expect(win.locator("canvas").first()).toBeAttached();
  });

  test("a picked song color recolors the show and is kept for the song", async () => {
    const colorsOf = async () =>
      new Set((await stored(win, songId)).flatMap((r) => r.effect.col.map((c) => c.join())));
    const main = "19,87,155"; // #13579b
    expect((await colorsOf()).has(main)).toBe(false);
    await win.getByRole("button", { name: "Song colors" }).click();
    await win.getByLabel("Main").fill("#13579b");
    await expect
      .poll(
        async () =>
          (await call<{ palette?: number[][] }>(win, "songSettings", { songId })).palette?.[0]
      )
      .toEqual([19, 87, 155]);
    await expect.poll(async () => (await colorsOf()).has(main)).toBe(true);
    // back as it was: one undo step, and automatic colors
    await win.keyboard.press("Escape");
    await win.locator("#waveform-player").focus();
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await colorsOf()).has(main)).toBe(false);
    await win.getByRole("button", { name: "Song colors" }).click();
    await win.getByRole("button", { name: "Automatic colors" }).click();
    await expect
      .poll(
        async () => (await call<{ palette?: unknown }>(win, "songSettings", { songId })).palette
      )
      .toBeNull();
    await win.keyboard.press("Escape");
  });

  test("marking sections scores the detection and saves the marks", async () => {
    // marking is switched on and off from Generate's menu
    const toggleMarking = async (label: RegExp) => {
      await win.getByRole("button", { name: "More ways to generate" }).click();
      await win.getByRole("button", { name: label }).click();
    };
    await toggleMarking(/^Mark sections/);
    await expect(win.getByText("Mark at the playhead:")).toBeVisible();
    // a drop where the detection has its first one
    const drop = (await stored(win, songId))
      .sort((a, b) => a.startMs - b.startMs)
      .find((r) => r.label.startsWith("Drop 1"))!;
    // Alt + click on a region puts the playhead at its start
    await win.keyboard.press("Escape");
    await win.locator(`[part~="region"][part~="${drop.id}"]`).click({ modifiers: ["Alt"] });
    await win.keyboard.press("4");
    await expect(win.locator("[data-section-score]")).toContainText("Drops");
    await expect
      .poll(() => fs.existsSync(path.join(marksDir, `${songId}.json`)), { timeout: 5000 })
      .toBe(true);
    const saved = JSON.parse(fs.readFileSync(path.join(marksDir, `${songId}.json`), "utf8"));
    expect(saved.marks).toHaveLength(1);
    expect(saved.marks[0].kind).toBe("drop");
    expect(saved.features.loud.length).toBe(saved.features.beatMs.length);
    await toggleMarking(/^Stop marking/);
    await expect(win.getByText("Mark at the playhead:")).toBeHidden();
  });

  test("approving the open song's show, and finding it in the review list", async () => {
    await win.getByLabel("Review", { exact: true }).selectOption("approved");
    await expect
      .poll(async () => (await call<{ review?: string }>(win, "songSettings", { songId })).review)
      .toBe("approved");
    // approving counts the show's effects as kept, for what the generator learns
    await expect
      .poll(async () => {
        const stats = await call<{ kept: Record<string, Record<string, number>> }>(
          win,
          "editStats"
        );
        return Object.values(stats.kept)
          .flatMap((c) => Object.values(c))
          .reduce((a, b) => a + b, 0);
      })
      .toBeGreaterThan(0);
    await win.getByRole("button", { name: "Review" }).click();
    await win.getByRole("radio", { name: /^Approved \d+/ }).click();
    await expect(win.getByRole("list").getByText(SONG)).toBeVisible();
    await win.keyboard.press("Escape");
  });

  test("a batch run generates and saves shows for songs without one, and stops", async () => {
    await win.getByRole("button", { name: "Review" }).click();
    const before = await call<Record<string, number>>(win, "ledRegionCounts");
    await win.getByRole("button", { name: /^Generate \d+ shows$/ }).click();
    await expect(win.getByText(/^Generating \d+ of \d+/)).toBeVisible();
    // the first songs are decoded, analysed and saved
    await expect
      .poll(
        async () =>
          Object.keys(await call<Record<string, number>>(win, "ledRegionCounts")).length >
          Object.keys(before).length,
        { timeout: 60_000 }
      )
      .toBe(true);
    await win.getByRole("button", { name: "Stop" }).click();
    await expect(win.locator("[data-batch-result]")).toContainText(
      /Last run: \d+ of \d+ generated/,
      {
        timeout: 60_000
      }
    );
    // the approved song was left alone
    const after = await call<Record<string, number>>(win, "ledRegionCounts");
    expect(after[songId]).toBe(before[songId]);
    const generated = Object.keys(after).find((id) => !before[id])!;
    expect(
      (await call<{ review?: string | null }>(win, "songSettings", { songId: generated })).review ??
        null
    ).toBeNull();
    await win.keyboard.press("Escape");
  });

  test("the effect bank saves a look and puts it on other regions with a number key", async () => {
    await win.keyboard.press("Escape");
    await zoomOut(win);
    const byTime = (await stored(win, songId))
      .filter((r) => !(r as { parentId?: string }).parentId && !r.layer)
      .sort((a, b) => a.startMs - b.startMs);
    // a look to save, and two regions with another effect to put it on
    const source = byTime.find((r) => r.effect.fx !== byTime[0].effect.fx) ?? byTime[1];
    const targets = byTime.filter((r) => r.effect.fx !== source.effect.fx).slice(0, 2);
    expect(targets).toHaveLength(2);
    const regionEl = (id: string) => win.locator(`[part~="region"][part~="${id}"]`);

    await regionEl(source.id).click({ modifiers: ["Alt"] });
    await win.getByRole("button", { name: /^Bank/ }).click();
    const bank = win.getByRole("dialog", { name: "Effect bank" });
    await bank.getByRole("textbox", { name: "Look name" }).fill("E2E look");
    await bank.getByRole("button", { name: "Save" }).click();
    await expect(bank.getByText("E2E look")).toBeVisible();
    await expect
      .poll(async () => (await call<{ name: string }[]>(win, "looks")).map((l) => l.name))
      .toContain("E2E look");
    await win.keyboard.press("Escape");

    // select the two regions, then the look's number key
    await regionEl(targets[0].id).click({ modifiers: ["Alt"] });
    await regionEl(targets[1].id).click({ modifiers: ["ControlOrMeta"] });
    const looks = await call<{ name: string; kind: string | null }[]>(win, "looks");
    const order = ["drop", "build", "calm", null];
    const key =
      [...looks]
        .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
        .findIndex((l) => l.name === "E2E look") + 1;
    await win.keyboard.press(String(key));
    await expect
      .poll(async () => {
        const now = await stored(win, songId);
        return targets.map((t) => now.find((r) => r.id === t.id)?.effect.fx);
      })
      .toEqual([source.effect.fx, source.effect.fx]);
    // each keeps its own place and name
    const after = await stored(win, songId);
    for (const t of targets)
      expect(after.find((r) => r.id === t.id)).toMatchObject({
        label: t.label,
        startMs: t.startMs,
        endMs: t.endMs
      });
    // one undo step puts both back
    await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => {
        const now = await stored(win, songId);
        return targets.map((t) => now.find((r) => r.id === t.id)?.effect.fx);
      })
      .toEqual(targets.map((t) => t.effect.fx));
  });

  test("Settings switch the theme", async () => {
    await win
      .getByRole("button", { name: "Settings" })
      .or(win.getByTitle("Settings"))
      .first()
      .click();
    await win.getByText("Dark", { exact: true }).click();
    await expect(win.locator("html")).toHaveClass(/dark/);
    await win.getByText("Light", { exact: true }).click();
    await expect(win.locator("html")).not.toHaveClass(/dark/);
    await win.keyboard.press("Escape");
  });

  // last: it closes the session's window
  test("a window reopened from the dock still gets the backend's pushes (macOS)", async () => {
    test.skip(process.platform !== "darwin", "elsewhere closing the last window quits the app");
    await win.close();
    const reopened = app.waitForEvent("window");
    await app.evaluate(({ app }) => app.emit("activate"));
    win = await reopened;
    await expect(win.getByText("LEDroom").first()).toBeVisible();

    // removing the strip and adding it back moves its regions to the new id: a push
    const pushed = win.evaluate(
      () =>
        new Promise<string>((resolve) =>
          (
            window as unknown as { electron: { onWledCatalog: (cb: (id: string) => void) => void } }
          ).electron.onWledCatalog(resolve)
        )
    );
    const [old] = await call<{ id: string }[]>(win, "wledListDevices");
    await call(win, "wledDeleteDevice", { id: old.id });
    const added = await call<{ id: string }>(win, "wledUpsertDevice", {
      name: "Fake strip",
      host: strip.host,
      mac: "aa00bb11cc22",
      latencyMs: 0,
      idle: "off",
      x: 0,
      y: 0,
      rotation: 0
    });
    const late = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("no push reached the reopened window")), 10_000)
    );
    expect(await Promise.race([pushed, late])).toBe(added.id);

    // and a reload of the new window stops the show, as it did for the first one
    await call(win, "ledPlay", { fromMs: 0 });
    expect((await call<{ status: string }>(win, "ledState")).status).toBe("playing");
    await win.reload();
    await expect
      .poll(async () => (await call<{ status: string }>(win, "ledState")).status)
      .toBe("stopped");
  });
});
