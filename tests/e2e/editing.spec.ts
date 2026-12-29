/**
 * End to end: the editing gestures on the waveform and the curve lanes, in the real
 * app with a fake WLED strip (fake-wled.ts): the fixed timeline header, the song id,
 * box selection, moving a selection, groups, sub-beat snapping, the pattern repeat
 * handle and editing a linked copy's curve.
 *
 * Needs this machine's rekordbox library; run with
 * `pnpm exec electron-vite build && pnpm exec playwright test tests/e2e/editing.spec.ts`.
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
import { copyLibrary } from "./rekordbox-copy";

const SONG = "Virus (How About Now)";

interface StoredRegion {
  id: string;
  label: string;
  startMs: number;
  endMs: number;
  layer?: number;
  parentId?: string;
  groupId?: string;
  automation?: Record<string, { t: number; v: unknown; bend: number }[]>;
}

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

const regionEls = (win: Page) => win.locator('[part~="region"]');
const el = (win: Page, id: string) => win.locator(`[part~="region"][part~="${id}"]`);
const selectedEls = (win: Page) => win.locator('[part~="region"][data-selected="1"]');
const stored = (win: Page, songId: string) =>
  call<StoredRegion[]>(win, "ledListRegions", { songId });
const replaceShow = async (win: Page, songId: string, regions: object[]) =>
  call(win, "ledSaveRegions", {
    regions,
    deleteIds: (await stored(win, songId)).map((r) => r.id)
  });
const byLabel = async (win: Page, songId: string, label: string) =>
  (await stored(win, songId)).find((r) => r.label === label)!;

async function zoom(win: Page, steps: number, atX?: number) {
  const box = (await win.locator("#waveform-player").boundingBox())!;
  await win.mouse.move(atX ?? box.x + box.width / 2, box.y + 60);
  for (let i = 0; i < Math.abs(steps); i++) await win.mouse.wheel(0, steps > 0 ? 400 : -400);
  await win.waitForTimeout(300);
}

/** Drags with the left button from (x1, y1) to (x2, y2), in steps like a hand. */
async function dragMouse(win: Page, x1: number, y1: number, x2: number, y2: number) {
  await win.mouse.move(x1, y1);
  await win.mouse.down();
  await win.mouse.move(x2, y2, { steps: 12 });
  await win.mouse.up();
}

test.describe.serial("LEDroom editing", () => {
  let app: ElectronApplication;
  let win: Page;
  let strip: FakeWled;
  let userData: string;
  let songId: string;
  let beatMs: number[];

  /** A show of phrases (8 beats on, 8 off), so the waveform has empty space between regions. */
  const labels = ["A", "B", "C", "D", "E", "F"];
  const look = (fx: number) => ({
    fx,
    sx: 128,
    ix: 128,
    c1: 128,
    c2: 128,
    c3: 16,
    o1: false,
    o2: false,
    o3: false,
    pal: 0,
    col: [
      [255, 0, 80],
      [0, 0, 0],
      [0, 0, 0]
    ]
  });

  test.beforeAll(async () => {
    strip = await startFakeWled();
    userData = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-"));
    app = await electron.launch({
      args: [".", "--mute-audio", `--user-data-dir=${userData}`],
      cwd: path.resolve(__dirname, "../.."),
      env: { ...appEnv(), ...(await copyLibrary(userData)) }
    });
    win = await app.firstWindow();
    // a fresh user data dir is a first launch: the welcome screen, then the LED Show tab
    await win.getByRole("radio", { name: "LED Show" }).click();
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
    const song = await call<{
      beatGrid: { beats: { offsetMs: number }[] };
      encoderDelayMs: number;
    }>(win, "getSong", { ID: songId });
    beatMs = song.beatGrid.beats.map((b) => b.offsetMs - song.encoderDelayMs);
    const regions = labels.map((label, i) => ({
      songId,
      label,
      startMs: Math.max(0, beatMs[i * 16 + 8]),
      endMs: beatMs[i * 16 + 16],
      effect: look(1)
    }));
    await replaceShow(win, songId, regions);
    await win.reload();
    await expect(regionEls(win).first()).toBeAttached({ timeout: 120_000 });
    await zoom(win, 30);
    await expect.poll(() => regionEls(win).count()).toBe(labels.length);
  });

  test.afterAll(async () => {
    await app?.close();
    await strip?.close();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  test("only the curve lanes scroll: the header and the waveform stay put", async () => {
    await el(win, (await byLabel(win, songId, "A")).id).click();
    const lanes = win.locator("#waveform-player > div.overflow-y-auto");
    await expect(lanes.locator("svg").first()).toBeVisible();
    // never squeezed away, even in a short window
    expect((await lanes.boundingBox())!.height).toBeGreaterThanOrEqual(159);
    const scrollable = await lanes.evaluate((e) => e.scrollHeight > e.clientHeight);
    test.skip(!scrollable, "the window is tall enough to show every lane");
    const header = await win.getByTestId("song-title").boundingBox();
    const wave = await win.locator('[part~="region"]').first().boundingBox();
    await lanes.evaluate((e) => (e.scrollTop = e.scrollHeight));
    await expect.poll(() => lanes.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
    expect(await win.getByTestId("song-title").boundingBox()).toEqual(header);
    expect(await win.locator('[part~="region"]').first().boundingBox()).toEqual(wave);
    await lanes.evaluate((e) => (e.scrollTop = 0));
  });

  test("a box dragged on the waveform selects the regions it touches; Ctrl adds", async () => {
    await win.keyboard.press("Escape");
    const [a, b, c] = await Promise.all(["A", "B", "C"].map((l) => byLabel(win, songId, l)));
    const boxA = (await el(win, a.id).boundingBox())!;
    const boxB = (await el(win, b.id).boundingBox())!;
    // from the empty space before A (8 beats) to the middle of B
    const y = boxA.y + boxA.height / 2;
    await dragMouse(win, boxA.x - 10, y, boxB.x + boxB.width / 2, y + 5);
    await expect(selectedEls(win)).toHaveCount(2);
    await expect(el(win, a.id)).toHaveAttribute("data-selected", "1");
    await expect(el(win, b.id)).toHaveAttribute("data-selected", "1");
    // no box drawn anymore, and the release did not move the playhead into the box
    await expect(win.locator("body > div.fixed.border-primary")).toHaveCount(0);
    // Ctrl: C added to the selection
    const boxC = (await el(win, c.id).boundingBox())!;
    await win.keyboard.down("Control");
    await dragMouse(win, boxC.x - 10, y, boxC.x + 20, y);
    await win.keyboard.up("Control");
    await expect(selectedEls(win)).toHaveCount(3);
    // a box over empty space only: nothing selected
    await dragMouse(win, boxC.x - 16, y, boxC.x - 6, y);
    await expect(selectedEls(win)).toHaveCount(0);
  });

  test("a click on empty waveform still seeks and does not select", async () => {
    const a = await byLabel(win, songId, "A");
    const boxA = (await el(win, a.id).boundingBox())!;
    await win.mouse.click(boxA.x - 10, boxA.y + boxA.height / 2);
    await expect(selectedEls(win)).toHaveCount(0);
  });

  test("dragging one of several selected regions moves them all by the same beats", async () => {
    const [a, b] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
    await el(win, a.id).click();
    await el(win, b.id).click({ modifiers: ["ControlOrMeta"] });
    await expect(selectedEls(win)).toHaveCount(2);
    const box = (await el(win, a.id).boundingBox())!;
    await dragMouse(
      win,
      box.x + box.width / 2,
      box.y + box.height / 2,
      box.x + box.width / 2 + 40,
      box.y + box.height / 2
    );
    // both saved, moved by the same amount
    await expect
      .poll(async () => {
        const [a1, b1] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
        const da = a1.startMs - a.startMs;
        return da > 0 && Math.abs(b1.startMs - b.startMs - da) < 0.01;
      })
      .toBe(true);
    const a2 = await byLabel(win, songId, "A");
    // on a beat
    expect(beatMs.some((t) => Math.abs(t - a2.startMs) < 1)).toBe(true);
    // both still selected after the release
    await expect(selectedEls(win)).toHaveCount(2);
    // one undo step puts both back
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await byLabel(win, songId, "A")).startMs).toBe(a.startMs);
    expect((await byLabel(win, songId, "B")).startMs).toBe(b.startMs);
  });

  test("a moved selection stops at the song's start as a whole", async () => {
    const [a, b] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
    await el(win, a.id).click();
    await el(win, b.id).click({ modifiers: ["ControlOrMeta"] });
    const box = (await el(win, b.id).boundingBox())!;
    await dragMouse(win, box.x + box.width / 2, box.y + box.height / 2, 2, box.y + box.height / 2);
    await expect
      .poll(async () => (await byLabel(win, songId, "A")).startMs)
      .toBeLessThan(a.startMs);
    const [a2, b2] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
    expect(a2.startMs).toBeGreaterThanOrEqual(0);
    expect(b2.endMs - b2.startMs).toBeCloseTo(b.endMs - b.startMs, 3);
    expect(b2.startMs - a2.startMs).toBeCloseTo(b.startMs - a.startMs, 3);
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await byLabel(win, songId, "A")).startMs).toBe(a.startMs);
  });

  test("Group makes regions select and move as one; Ungroup splits them", async () => {
    const [c, d] = await Promise.all(["C", "D"].map((l) => byLabel(win, songId, l)));
    await el(win, c.id).click();
    await el(win, d.id).click({ modifiers: ["ControlOrMeta"] });
    await win.getByRole("button", { name: "Group 2" }).click();
    await expect(win.getByText("2 regions grouped")).toBeVisible();
    await expect
      .poll(async () => {
        const [c2, d2] = await Promise.all(["C", "D"].map((l) => byLabel(win, songId, l)));
        return !!c2.groupId && c2.groupId === d2.groupId;
      })
      .toBe(true);
    // a click on one selects both
    await win.keyboard.press("Escape");
    await el(win, d.id).click();
    await expect(selectedEls(win)).toHaveCount(2);
    // Alt + click picks just one
    await el(win, d.id).click({ modifiers: ["Alt"] });
    await expect(selectedEls(win)).toHaveCount(1);
    // grabbing an unselected member drags the group
    await win.keyboard.press("Escape");
    const box = (await el(win, c.id).boundingBox())!;
    await dragMouse(
      win,
      box.x + box.width / 2,
      box.y + box.height / 2,
      box.x + box.width / 2 + 30,
      box.y + box.height / 2
    );
    await expect
      .poll(async () => (await byLabel(win, songId, "C")).startMs)
      .toBeGreaterThan(c.startMs);
    const [c2, d2] = await Promise.all(["C", "D"].map((l) => byLabel(win, songId, l)));
    expect(d2.startMs - d.startMs).toBeCloseTo(c2.startMs - c.startMs, 3);
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await byLabel(win, songId, "C")).startMs).toBe(c.startMs);
    // the group survives a reload
    await win.reload();
    await expect(regionEls(win).first()).toBeAttached({ timeout: 60_000 });
    await zoom(win, 30);
    await el(win, c.id).click();
    await expect(selectedEls(win)).toHaveCount(2);
    await win.getByRole("button", { name: "Ungroup 2" }).click();
    await expect.poll(async () => (await byLabel(win, songId, "C")).groupId ?? null).toBeNull();
    await win.keyboard.press("Escape");
    await el(win, c.id).click();
    await expect(selectedEls(win)).toHaveCount(1);
  });

  test("a pasted group is a new group, its regions linked to the originals", async () => {
    const [e, f] = await Promise.all(["E", "F"].map((l) => byLabel(win, songId, l)));
    await el(win, e.id).click();
    await el(win, f.id).click({ modifiers: ["ControlOrMeta"] });
    await win.getByRole("button", { name: "Group 2" }).click();
    await expect.poll(async () => (await byLabel(win, songId, "E")).groupId).toBeTruthy();
    const groupId = (await byLabel(win, songId, "E")).groupId;
    await win.keyboard.press("ControlOrMeta+c");
    // paste at the song's start
    await win.locator("#waveform-player").focus();
    await win.keyboard.press("Home");
    await win.keyboard.press("ControlOrMeta+v");
    await expect.poll(async () => (await stored(win, songId)).length).toBe(labels.length + 2);
    const copies = (await stored(win, songId)).filter(
      (r) => r.parentId === e.id || r.parentId === f.id
    );
    expect(copies).toHaveLength(2);
    expect(copies[0].groupId).toBeTruthy();
    expect(copies[0].groupId).toBe(copies[1].groupId);
    expect(copies[0].groupId).not.toBe(groupId);
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await stored(win, songId)).length).toBe(labels.length);
  });

  test("editing a linked copy's curve unlinks it with a toast; undo links it back", async () => {
    await win.keyboard.press("Escape");
    const a = await byLabel(win, songId, "A");
    await el(win, a.id).click({ modifiers: ["Alt"] });
    await win.keyboard.press("ControlOrMeta+d");
    await expect
      .poll(async () => (await stored(win, songId)).filter((r) => r.parentId === a.id).length)
      .toBe(1);
    const copy = (await stored(win, songId)).find((r) => r.parentId === a.id)!;
    await el(win, copy.id).click({ modifiers: ["Alt"] });
    await expect(win.getByText("Linked copy · an edit unlinks it")).toBeVisible();
    // zoomed in: at the whole song's width its end points take the click
    const small = (await el(win, copy.id).boundingBox())!;
    await zoom(win, -4, small.x + small.width / 2);
    // a double-click in the first lane adds a point: an edit
    const lane = win.locator("#waveform-player > div.overflow-y-auto svg").first();
    await lane.scrollIntoViewIfNeeded();
    const laneBox = (await lane.boundingBox())!;
    const copyBox = (await el(win, copy.id).boundingBox())!;
    await win.mouse.dblclick(copyBox.x + copyBox.width / 2, laneBox.y + laneBox.height / 2);
    await expect(win.getByText(/Unlinked from "A"/)).toBeVisible();
    await zoom(win, 4, small.x + small.width / 2);
    await expect
      .poll(async () => (await stored(win, songId)).find((r) => r.id === copy.id)?.parentId ?? null)
      .toBeNull();
    // the original is untouched
    expect((await byLabel(win, songId, "A")).automation).toEqual(a.automation);
    await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await stored(win, songId)).find((r) => r.id === copy.id)?.parentId)
      .toBe(a.id);
    await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await stored(win, songId)).filter((r) => r.parentId === a.id).length)
      .toBe(0);
  });

  test("a drawn pattern gets a repeat handle: dragged it repeats behind, a click fills to the end", async () => {
    await win.keyboard.press("Escape");
    // B with a speed curve: 100 / 50, every beat, drawn for 2 beats, then held
    const b = await byLabel(win, songId, "B");
    const beat = beatMs.findIndex((t) => t >= b.startMs - 1);
    const rel = (i: number) => beatMs[beat + i] - b.startMs;
    const lengthMs = b.endMs - b.startMs;
    const sx = [
      { t: 0, v: 100, bend: 0 },
      { t: rel(1), v: 50, bend: 0 },
      { t: rel(2), v: 100, bend: 0 },
      { t: rel(3), v: 50, bend: 0 },
      { t: rel(4), v: 100, bend: 0 },
      { t: lengthMs, v: 100, bend: 0 }
    ];
    await call(win, "ledUpsertRegion", { ...b, effect: look(1), automation: { sx } });
    await win.reload();
    await expect(regionEls(win).first()).toBeAttached({ timeout: 60_000 });
    await zoom(win, 30);
    await el(win, b.id).click();
    // zoomed in around B: a beat wide enough to aim at
    const atB = (await el(win, b.id).boundingBox())!;
    await zoom(win, -6, atB.x + atB.width / 2);
    const handle = win.locator('[title^="Drag right: the pattern repeats"]');
    await expect(handle).toHaveCount(1);
    await handle.scrollIntoViewIfNeeded();
    // dragged two beats on: two more cycles, the rest as it was
    const h = (await handle.boundingBox())!;
    const beatPx = (await el(win, b.id).boundingBox())!.width / 8;
    await dragMouse(
      win,
      h.x + h.width / 2,
      h.y + h.height / 2,
      h.x + h.width / 2 + beatPx * 2,
      h.y + h.height / 2
    );
    await expect
      .poll(
        // the end of the drag: under load a save from the middle of it comes first
        async () =>
          (await byLabel(win, songId, "B")).automation!.sx.filter((k) => k.v === 50).length
      )
      .toBe(3);
    // a second drag goes back left: the extra cycle goes, the rest stays
    await win.waitForTimeout(500);
    const h2 = (await handle.boundingBox())!;
    await dragMouse(
      win,
      h2.x + h2.width / 2,
      h2.y + h2.height / 2,
      h2.x + h2.width / 2 - beatPx * 2,
      h2.y + h2.height / 2
    );
    await expect
      .poll(
        async () =>
          (await byLabel(win, songId, "B")).automation!.sx.filter((k) => k.v === 50).length
      )
      .toBe(2);
    expect((await byLabel(win, songId, "B")).automation!.sx.at(-1)!.v).toBe(100);
    await win.waitForTimeout(500);
    // a click fills to the end: every beat alternates
    await win.locator('[title^="Drag right: the pattern repeats"]').click();
    await expect
      .poll(
        async () =>
          (await byLabel(win, songId, "B")).automation!.sx.filter((k) => k.v === 50).length
      )
      .toBe(4);
    await expect(win.locator('[title^="Drag right: the pattern repeats"]')).toHaveCount(0);
    // undo: the drags and the fill, back to the drawing
    for (let i = 0; i < 3; i++) await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await byLabel(win, songId, "B")).automation!.sx.length)
      .toBe(sx.length);
    await zoom(win, 30);
  });

  test("zoomed in, a region's edge snaps to half and quarter beats", async () => {
    await win.keyboard.press("Escape");
    const c = await byLabel(win, songId, "C");
    await el(win, c.id).click();
    // zoomed in around C, so it stays in view
    const atC = (await el(win, c.id).boundingBox())!;
    await zoom(win, -12, atC.x + atC.width / 2);
    await el(win, c.id).scrollIntoViewIfNeeded();
    const box = (await el(win, c.id).boundingBox())!;
    const beatPx = box.width / 8;
    test.skip(beatPx < 48, "not zoomed in far enough for half beats");
    // the end edge pulled in by 7.5 beats: half a beat long
    await dragMouse(
      win,
      box.x + box.width - 2,
      box.y + box.height / 2,
      box.x + box.width - 2 - beatPx * 7.5,
      box.y + box.height / 2
    );
    await expect
      .poll(async () => {
        const r = await byLabel(win, songId, "C");
        return r.endMs - r.startMs;
      })
      .toBeLessThan(beatMs[1] - beatMs[0]);
    const r = await byLabel(win, songId, "C");
    const beatLen = beatMs[1] - beatMs[0];
    const beats = (r.endMs - r.startMs) / beatLen;
    // a whole number of quarter beats, at least one quarter
    expect(Math.abs(beats * 4 - Math.round(beats * 4))).toBeLessThan(0.05);
    expect(beats).toBeGreaterThanOrEqual(0.24);
    await win.keyboard.press("ControlOrMeta+z");
    await zoom(win, 30);
  });

  test("arrow keys move every selected region by a beat (Shift: a bar), one undo step", async () => {
    await win.keyboard.press("Escape");
    const [a, b] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
    await el(win, a.id).click();
    await el(win, b.id).click({ modifiers: ["ControlOrMeta"] });
    await win.locator("#waveform-player").focus();
    await win.keyboard.press("ArrowRight");
    await expect
      .poll(async () => {
        const [a1, b1] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
        return [a1.startMs - a.startMs, b1.startMs - b.startMs].map(Math.round);
      })
      .toEqual(Array(2).fill(Math.round(beatMs[1] - beatMs[0])));
    await win.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await byLabel(win, songId, "B")).startMs).toBe(b.startMs);
    expect((await byLabel(win, songId, "A")).startMs).toBe(a.startMs);
  });

  test("Shift+arrow moves the selection a bar; it stops at the song's start as a whole", async () => {
    await win.keyboard.press("Escape");
    const [a, b] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
    await el(win, b.id).click();
    await el(win, a.id).click({ modifiers: ["ControlOrMeta"] });
    await win.locator("#waveform-player").focus();
    await win.keyboard.press("Shift+ArrowRight");
    const bar = beatMs[12] - beatMs[8];
    await expect
      .poll(async () => {
        const [a1, b1] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
        return [a1.startMs - a.startMs, b1.startMs - b.startMs].map(Math.round);
      })
      .toEqual([Math.round(bar), Math.round(bar)]);
    // far left: A lands on the first beat, B keeps its distance
    for (let i = 0; i < 6; i++) await win.keyboard.press("Shift+ArrowLeft");
    await expect
      .poll(async () => Math.round((await byLabel(win, songId, "A")).startMs))
      .toBe(Math.round(Math.max(0, beatMs[0])));
    const [a2, b2] = await Promise.all(["A", "B"].map((l) => byLabel(win, songId, l)));
    expect(Math.round(b2.startMs - a2.startMs)).toBe(Math.round(b.startMs - a.startMs));
    expect(Math.round(a2.endMs - a2.startMs)).toBe(Math.round(a.endMs - a.startMs));
    for (let i = 0; i < 8; i++) {
      if ((await byLabel(win, songId, "A")).startMs === a.startMs) break;
      await win.keyboard.press("ControlOrMeta+z");
      await win.waitForTimeout(150);
    }
    expect((await byLabel(win, songId, "A")).startMs).toBe(a.startMs);
    expect((await byLabel(win, songId, "B")).startMs).toBe(b.startMs);
  });

  test("a group is framed when one of it is hovered or selected", async () => {
    await win.keyboard.press("Escape");
    const frame = win.locator('[data-group-frame="1"]');
    const [c, d] = await Promise.all(["C", "D"].map((l) => byLabel(win, songId, l)));
    await el(win, c.id).click();
    await el(win, d.id).click({ modifiers: ["ControlOrMeta"] });
    await win.getByRole("button", { name: "Group 2" }).click();
    await expect(frame).toBeVisible();
    // around both
    const [f, bc, bd] = await Promise.all(
      [frame, el(win, c.id), el(win, d.id)].map((l) => l.boundingBox())
    );
    expect(f!.x).toBeLessThanOrEqual(bc!.x);
    expect(f!.x + f!.width).toBeGreaterThanOrEqual(bd!.x + bd!.width);
    await win.keyboard.press("Escape");
    await win.mouse.move(0, 0);
    await expect(frame).toBeHidden();
    // hovered
    await el(win, d.id).hover();
    await expect(frame).toBeVisible();
    await win.mouse.move(0, 0);
    await expect(frame).toBeHidden();
    // ungrouped: no frame
    await el(win, c.id).click();
    await win.getByRole("button", { name: "Ungroup 2" }).click();
    await expect(frame).toBeHidden();
  });

  test("renaming a linked copy in the editor unlinks it; undo links it back", async () => {
    await win.keyboard.press("Escape");
    const a = await byLabel(win, songId, "A");
    await el(win, a.id).click({ modifiers: ["Alt"] });
    await win.keyboard.press("ControlOrMeta+d");
    await expect
      .poll(async () => (await stored(win, songId)).filter((r) => r.parentId === a.id).length)
      .toBe(1);
    const copy = (await stored(win, songId)).find((r) => r.parentId === a.id)!;
    // hovering the original outlines its copy, but not while several regions are selected
    await win.keyboard.press("Escape");
    await el(win, a.id).hover();
    await expect(el(win, copy.id)).toHaveCSS("outline-style", "dashed");
    const [c, d] = await Promise.all(["C", "D"].map((l) => byLabel(win, songId, l)));
    await el(win, c.id).click({ modifiers: ["Alt"] });
    await el(win, d.id).click({ modifiers: ["ControlOrMeta"] });
    await el(win, a.id).hover();
    await expect(el(win, copy.id)).toHaveCSS("outline-style", "none");
    await el(win, copy.id).click({ modifiers: ["Alt"] });
    await expect(win.getByText("Linked copy · an edit unlinks it")).toBeVisible();
    const name = win.getByLabel("Name", { exact: true });
    await name.fill("A solo");
    await expect(win.getByText(/Unlinked from "A": this copy has its own look/)).toBeVisible();
    await expect
      .poll(async () => {
        const r = (await stored(win, songId)).find((x) => x.id === copy.id);
        return [r?.label, r?.parentId ?? null];
      })
      .toEqual(["A solo", null]);
    expect((await byLabel(win, songId, "A")).label).toBe("A");
    await win.locator("#waveform-player").focus();
    await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await stored(win, songId)).find((r) => r.id === copy.id)?.parentId)
      .toBe(a.id);
    await win.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await stored(win, songId)).filter((r) => r.parentId === a.id).length)
      .toBe(0);
  });

  test("a box held at the waveform's edge scrolls the song along", async () => {
    await win.keyboard.press("Escape");
    const a = await byLabel(win, songId, "A");
    const atA = (await el(win, a.id).boundingBox())!;
    await zoom(win, -10, atA.x);
    const view = (await win.locator("#waveform-player").boundingBox())!;
    // start in empty space low in the lane, hold at the right edge
    const y = view.y + 100;
    const aNow = (await el(win, a.id).boundingBox())!;
    await win.mouse.move(aNow.x - 6, y);
    await win.mouse.down();
    await win.mouse.move(view.x + view.width - 2, y, { steps: 8 });
    await win.waitForTimeout(600);
    await win.mouse.up();
    // the song scrolled left under the view (wavesurfer drops regions scrolled out of it)
    const after = (await el(win, a.id).count())
      ? await el(win, a.id)
          .boundingBox({ timeout: 1000 })
          .catch(() => null)
      : null;
    expect(after === null || after.x < aNow.x - 50).toBe(true);
    await zoom(win, 30);
  });

  test("a box held at the waveform's left edge scrolls back", async () => {
    await win.keyboard.press("Escape");
    const f = await byLabel(win, songId, "F");
    const atF = (await el(win, f.id).boundingBox())!;
    await zoom(win, -10, atF.x + atF.width);
    const view = (await win.locator("#waveform-player").boundingBox())!;
    const y = view.y + 100;
    const fNow = (await el(win, f.id).boundingBox())!;
    // empty space after the last region
    const x0 = fNow.x + fNow.width + 6;
    expect(x0).toBeLessThan(view.x + view.width);
    await win.mouse.move(x0, y);
    await win.mouse.down();
    await win.mouse.move(view.x + 2, y, { steps: 8 });
    await win.waitForTimeout(300);
    await win.waitForTimeout(300);
    await win.mouse.up();
    const after = (await el(win, f.id).count())
      ? await el(win, f.id)
          .boundingBox({ timeout: 1000 })
          .catch(() => null)
      : null;
    expect(after === null || after.x > fNow.x + 50).toBe(true);
    // the box ran over F
    if (after) await expect(el(win, f.id)).toHaveAttribute("data-selected", "1");
    await zoom(win, 30);
  });

  test("each parameter lane of the selected region explains itself in a tooltip", async () => {
    await win.keyboard.press("Escape");
    const a = await byLabel(win, songId, "A");
    await zoom(win, -10, (await el(win, a.id).boundingBox())!.x);
    await el(win, a.id).click({ modifiers: ["Alt"] });
    const tips = win.locator("#waveform-player").getByRole("button", { name: "What it does" });
    await expect(tips.first()).toBeVisible();
    expect(await tips.count()).toBeGreaterThan(2);
    await tips.first().hover();
    await expect(win.getByRole("tooltip")).toContainText(/beats|bright|fade|on/i);
    await zoom(win, 30);
  });

  test("a show generated for the open, empty song appears; undo takes it away", async () => {
    await replaceShow(win, songId, []);
    await win.reload();
    await expect(win.locator("#waveform-player canvas").first()).toBeAttached({ timeout: 60_000 });
    await expect(win.getByText(/Loading audio|Drawing waveform/)).toHaveCount(0);
    await win.waitForTimeout(1500); // its (no) regions are read once the waveform is there
    // as the generator does: written behind the editor's back, then announced
    const regions = [0, 1].map((i) => ({
      songId,
      label: `Gen ${i}`,
      startMs: beatMs[i * 8 + 8], // both in view: only those are drawn
      endMs: beatMs[i * 8 + 16],
      effect: look(1)
    }));
    await replaceShow(win, songId, regions);
    await expect
      .poll(
        async () => {
          await app.evaluate(
            ({ BrowserWindow }, id) =>
              BrowserWindow.getAllWindows()[0].webContents.send("show:generated", id),
            songId
          );
          return regionEls(win).count();
        },
        { timeout: 60_000 }
      )
      .toBe(2);
    expect(await stored(win, songId)).toHaveLength(2);
    await win.getByRole("button", { name: "Undo", exact: true }).last().click();
    await expect.poll(async () => (await stored(win, songId)).length).toBe(0);
    await expect(regionEls(win)).toHaveCount(0);
  });

  test("a show saved to a file loads again; undo and another song's file", async () => {
    const regions = [0, 1].map((i) => ({
      songId,
      label: `File ${i}`,
      startMs: beatMs[i * 8 + 8],
      endMs: beatMs[i * 8 + 16],
      effect: look(1)
    }));
    await replaceShow(win, songId, regions);
    await win.reload();
    await expect(regionEls(win)).toHaveCount(2, { timeout: 60_000 });
    const before = await stored(win, songId);

    const file = path.join(userData, "test.ledshow");
    await app.evaluate(({ session }, to) => {
      session.defaultSession.once("will-download", (_e, item) => item.setSavePath(to));
    }, file);
    await win.getByRole("button", { name: "Save show to a file" }).click();
    await expect.poll(() => fs.existsSync(file) && fs.statSync(file).size).toBeGreaterThan(0);
    const show = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(show.regions).toHaveLength(2);

    show.regions.pop();
    fs.writeFileSync(file, JSON.stringify(show));
    await win.getByTestId("show-file").setInputFiles(file);
    await expect.poll(async () => (await stored(win, songId)).length).toBe(1);
    await expect(regionEls(win)).toHaveCount(1);
    const [loaded] = await stored(win, songId);
    expect(before.map((r) => r.id)).not.toContain(loaded.id);
    expect(loaded.startMs).toBeCloseTo(before.find((r) => r.label === loaded.label)!.startMs, 0);
    await win.getByRole("button", { name: "Undo", exact: true }).last().click();
    await expect.poll(async () => (await stored(win, songId)).length).toBe(2);

    fs.writeFileSync(file, JSON.stringify({ ...show, title: "Another song" }));
    await win.getByTestId("show-file").setInputFiles(file);
    await expect(win.getByRole("alertdialog")).toContainText("Another song");
    await win.screenshot({ path: "test-results/show-file.png" });
    await win.getByRole("button", { name: "Cancel" }).click();
    expect(await stored(win, songId)).toHaveLength(2);
    await win.screenshot({ path: "test-results/show-file-bar.png" });
  });

  test("every JSON command to the strip switches its master power on", async () => {
    const json = strip.commands.filter((c) => !("raw" in c));
    test.skip(json.length === 0, "nothing reached the strip over HTTP (WebSocket only)");
    expect(json.every((c) => c.on === true)).toBe(true);
  });
});
