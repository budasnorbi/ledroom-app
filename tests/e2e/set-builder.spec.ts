/**
 * End to end: the Set Builder page on this machine's rekordbox collection. It
 * builds a set from a Building-playlist track, checks the recommendations and
 * scenarios against the backend, pre-listens from the hot cues, edits the set and
 * checks it was saved. The user data (sets, shows) is a
 * temp dir, so the real sets are untouched. Dragging out to rekordbox is a
 * native OS drag and not covered here.
 *
 * Run with `pnpm exec electron-vite build && pnpm exec playwright test set-builder`.
 */
import type {
  DjSet,
  HotCue,
  LibraryTrack,
  Recommendation
} from "@backend/nest/features/set-builder/set-builder.schemas";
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

function appEnv(): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)
  );
  delete env.ELECTRON_RUN_AS_NODE;
  return { ...env, MAIN_VITE_LLM_URL: "http://127.0.0.1:9" };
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

const list = (win: Page, name: string) => win.getByRole("listbox", { name });
const options = (win: Page, name: string) => list(win, name).getByRole("option");
/** Opens a (Radix) dropdown by its label and picks an option. */
async function pick(win: Page, label: string, option: string | RegExp) {
  await win.getByRole("combobox", { name: label }).click();
  await win.getByRole("option", { name: option }).click();
}
/** The library's match count ("12 of 1034", or "1034 tracks" unfiltered); the list itself only renders what is in view. */
const libraryCount = (win: Page) => win.getByText(/^\d+ (of \d+|tracks)$/);

test.describe.serial("Set Builder", () => {
  let app: ElectronApplication;
  let win: Page;
  let userData: string;
  let library: LibraryTrack[];
  /** The set's first track: in the Building playlist, with key and energy (and hot cue B when the library has one). */
  let first: LibraryTrack;
  let firstCues: HotCue[];
  /** The library has a Building track with hot cue B: the pre-listen / XML cue tests need one. */
  let hasHotCueB = false;
  const NO_CUE_B = "no Building track with a hot cue B in this rekordbox library";

  test.beforeAll(async () => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-e2e-sets-"));
    app = await electron.launch({
      args: [".", `--user-data-dir=${userData}`],
      cwd: path.resolve(__dirname, "../.."),
      env: { ...appEnv(), LEDROOM_REKORDBOX_XML: path.join(userData, "rekordbox.xml") }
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

  test("opens the page and reads the collection with keys, energy and phases", async () => {
    await win.getByRole("radio", { name: "Set Builder" }).click();
    await expect(list(win, "Library")).toBeVisible({ timeout: 60_000 });
    library = await call<LibraryTrack[]>(win, "setsLibrary");
    expect(library.length).toBeGreaterThan(0);
    await expect(win.getByText(`Library (${library.length})`)).toBeVisible();

    // the collection's own data made it through
    expect(library.some((t) => t.camelot && /^\d{1,2}[AB]$/.test(t.camelot))).toBe(true);
    expect(library.some((t) => t.energy !== null)).toBe(true);
    for (const phase of ["warmup", "building", "peak", "hard"] as const) {
      expect(
        library.some((t) => t.phases.includes(phase)),
        phase
      ).toBe(true);
    }

    // a first track to build from
    const candidates = library.filter(
      (t) => t.phases.includes("building") && t.energy !== null && t.camelot && t.bpm
    );
    for (const t of candidates) {
      const cues = await call<HotCue[]>(win, "setsHotCues", { id: t.id });
      if (cues.some((c) => c.slot === 1)) {
        first = t;
        firstCues = cues;
        hasHotCueB = true;
        break;
      }
    }
    // a library without B cues still builds sets: the hot cue B tests skip
    if (!first && candidates.length) {
      first = candidates[0];
      firstCues = await call<HotCue[]>(win, "setsHotCues", { id: first.id });
    }
    expect(first, "a Building track with key and energy").toBeDefined();
  });

  test("scrolls through the whole library, rendering only the rows in view", async () => {
    const libraryList = list(win, "Library");
    await expect(libraryCount(win)).toHaveText(`${library.length} tracks`);
    expect(await options(win, "Library").count()).toBeLessThan(60);

    await libraryList.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(options(win, "Library").last()).toHaveAttribute(
      "aria-posinset",
      String(library.length)
    );
    expect(await options(win, "Library").count()).toBeLessThan(60);
    await libraryList.evaluate((el) => (el.scrollTop = 0));
    await expect(options(win, "Library").first()).toHaveAttribute("aria-posinset", "1");
  });

  test("the phase filter shows only that playlist's tracks", async () => {
    await win
      .getByRole("radiogroup", { name: "Phase" })
      .getByRole("radio", { name: "Hard" })
      .click();
    const hard = library.filter((t) => t.phases.includes("hard")).length;
    await expect(libraryCount(win)).toHaveText(`${hard} of ${library.length}`);
    await expect(options(win, "Library").first()).toHaveAttribute("aria-setsize", String(hard));
    await win
      .getByRole("radiogroup", { name: "Phase" })
      .getByRole("radio", { name: "Hard" })
      .click();
  });

  test("sorts the library by BPM and filters by Camelot key", async () => {
    const libraryList = list(win, "Library");
    const sortBy = (name: string) =>
      libraryList
        .locator("xpath=..")
        .getByRole("radiogroup", { name: "Sort" })
        .getByRole("radio", { name })
        .click();
    const bpms = async () =>
      (await libraryList.locator('[title="BPM"]').allInnerTexts()).map(Number);

    await sortBy("BPM");
    await sortBy("BPM"); // highest first
    const shown = (await bpms()).filter((b) => !Number.isNaN(b));
    expect(shown.length).toBeGreaterThan(10);
    expect(shown).toEqual([...shown].sort((a, b) => b - a));
    const top = Math.max(...library.map((t) => t.bpm ?? 0));
    expect(shown[0]).toBeCloseTo(top, 0);
    await sortBy("BPM"); // back to library order

    // the key wheel: only the picked key, then its compatible keys too
    await win.getByRole("button", { name: "Filter by key" }).click();
    const key = first?.camelot ?? library.find((t) => t.camelot)!.camelot!;
    await win
      .getByRole("group", { name: "Camelot wheel" })
      .getByRole("checkbox", { name: key })
      .click();
    const inKey = library.filter((t) => t.camelot === key).length;
    await expect(libraryCount(win)).toHaveText(`${inKey} of ${library.length}`);
    for (const badge of await libraryList.locator('[title="Key (Camelot)"]').allInnerTexts()) {
      expect(badge).toBe(key);
    }
    await win.getByRole("checkbox", { name: "+ compatible keys" }).click();
    const compatibleCount = Number((await libraryCount(win).innerText()).split(" ")[0]);
    expect(compatibleCount).toBeGreaterThan(inKey);
    await win.getByRole("checkbox", { name: "+ compatible keys" }).click();
    await win.getByRole("button", { name: "Any key" }).click();
    await win.getByRole("button", { name: "Filter by key" }).click();
    await expect(libraryCount(win)).toHaveText(`${library.length} tracks`);
  });

  test("adding a first track creates a set with it", async () => {
    await win.getByRole("textbox", { name: "Search library" }).fill(first.title);
    const row = options(win, "Library").filter({ hasText: first.title }).first();
    await row.dblclick();
    await expect(options(win, "Set tracks")).toHaveCount(1);
    await expect(options(win, "Set tracks").first()).toContainText(first.title);
    await expect(row).toHaveClass(/opacity-50/); // marked as in the set
    await win.getByRole("textbox", { name: "Search library" }).fill("");
  });

  test("recommends harmonic, in-tempo tracks after the last one", async () => {
    const recs = options(win, "Recommendations");
    await expect(recs.first()).toBeVisible({ timeout: 20_000 });
    await expect(win.getByText(`After ${first.title}`, { exact: false })).toBeVisible();
    const top = await recs.first().innerText();
    expect(top).toMatch(/BPM/);
    expect(top).toMatch(new RegExp(`${first.camelot}→`));
    expect(top).not.toContain(" clash");

    // the backend agrees, and leaves the set's track out
    const backend = await call<Recommendation[]>(win, "setsRecommend", {
      lastId: first.id,
      criteria: { bpm: true, key: true, energy: true },
      bpmTolerancePct: 4,
      scenario: "normal",
      targetEnergy: null,
      rampTargetBpm: null,
      rampStepBpm: 2,
      excludeIds: [first.id],
      limit: 60
    });
    expect(backend.length).toBeGreaterThan(0);
    for (const r of backend) {
      expect(r.track.id).not.toBe(first.id);
      expect(r.track.bpm).not.toBeNull();
    }
  });

  test("switching the key criterion off widens the choice", async () => {
    const count = async () =>
      Number(/(\d+) matches/.exec((await win.getByText(/matches/).innerText()) ?? "")?.[1] ?? 0);
    const before = await count();
    await win
      .getByRole("toolbar", { name: "Match on" })
      .getByRole("button", { name: "Key" })
      .click();
    await expect.poll(count).toBeGreaterThanOrEqual(before);
    await win
      .getByRole("toolbar", { name: "Match on" })
      .getByRole("button", { name: "Key" })
      .click();
    await expect.poll(count).toBe(before);
  });

  test("the phase picker suggests only from the picked playlists", async () => {
    const phases = win.getByRole("toolbar", { name: "Recommend from phase" });
    await phases.getByRole("button", { name: "Peak" }).click();
    await phases.getByRole("button", { name: "Hard" }).click();
    const recs = options(win, "Recommendations");
    const picked = new Set(
      library.filter((t) => t.phases.some((p) => p === "peak" || p === "hard")).map((t) => t.id)
    );
    // rows are `rec-row-<track id>`: the ones outside Peak / Hard
    const outside = async () =>
      (await recs.evaluateAll((els) => els.map((e) => e.id.replace(/^rec-row-/, "")))).filter(
        (id) => !picked.has(id)
      );
    await expect(recs.first()).toBeVisible();
    await expect.poll(outside).toEqual([]);
    // both off again: any playlist
    await phases.getByRole("button", { name: "Peak" }).click();
    await phases.getByRole("button", { name: "Hard" }).click();
    await expect(win.getByText("any playlist")).toBeVisible();
  });

  test("the surprise scenario jumps only into the Hard playlist", async () => {
    await pick(win, "Scenario", /^Surprise: go Hard/);
    const recs = options(win, "Recommendations");
    await expect(recs.first()).toContainText("Hard surprise", { timeout: 10_000 });
    const hardIds = new Set(library.filter((t) => t.phases.includes("hard")).map((t) => t.id));
    const titles = await recs.locator(".text-sm").allInnerTexts();
    for (const title of titles) {
      expect(
        library.some((t) => t.title === title && hardIds.has(t.id)),
        title
      ).toBe(true);
    }
    await pick(win, "Scenario", /^Smooth flow/);
  });

  test("pre-listens from hot cue B; the cue buttons follow rekordbox", async () => {
    test.skip(!hasHotCueB, NO_CUE_B);
    await options(win, "Set tracks").first().click();
    const pause = win.getByRole("button", { name: "Pause" });
    await expect(pause).toBeVisible({ timeout: 60_000 }); // decoded and playing
    for (const cue of firstCues) {
      await expect(
        win.getByRole("button", { name: `${cue.slot + 1} · ${cue.label}` })
      ).toBeEnabled();
    }
    // paused, the playhead (wavesurfer's cursor, % of the song) sits just after hot cue B;
    // rekordbox's length is whole seconds, so allow 1 % slack below
    await win.keyboard.press("Space");
    await expect(win.getByRole("button", { name: "Play" })).toBeVisible();
    const cursorPct = async () =>
      parseFloat(
        (await win
          .locator('[part="cursor"]')
          .first()
          .evaluate((el) => (el as HTMLElement).style.left)) || "NaN"
      );
    const atPct = (timeS: number) => (timeS / first.lengthS!) * 100;
    const b = firstCues.find((c) => c.slot === 1)!;
    expect(await cursorPct()).toBeGreaterThanOrEqual(atPct(b.timeS) - 1);
    expect(await cursorPct()).toBeLessThan(atPct(b.timeS + 8));

    // the cue flags are on top of the waveform: what is under a flag's centre is the flag
    for (const cue of firstCues) {
      const flag = win.getByTestId("cue-markers").getByRole("button", {
        name: new RegExp(`^Hot cue ${cue.label}( |$)`)
      });
      const onTop = await flag.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && (hit === el || el.contains(hit));
      });
      expect(onTop, `hot cue ${cue.label} flag on top`).toBe(true);
    }

    // clicking the track already loaded plays it again (from hot cue B)
    await expect(win.getByRole("button", { name: "Play" })).toBeVisible();
    await options(win, "Set tracks").first().click();
    await expect(win.getByRole("button", { name: "Pause" })).toBeVisible();
    await win.keyboard.press("Space");
    await expect(win.getByRole("button", { name: "Play" })).toBeVisible();
    expect(await cursorPct()).toBeGreaterThanOrEqual(atPct(b.timeS) - 1);
    expect(await cursorPct()).toBeLessThan(atPct(b.timeS + 8));

    // key N plays hot cue N from its start
    const last = firstCues[firstCues.length - 1];
    await win.keyboard.press(`Digit${last.slot + 1}`);
    await expect(win.getByRole("button", { name: "Pause" })).toBeVisible();
    await win.keyboard.press("Space");
    expect(await cursorPct()).toBeGreaterThanOrEqual(atPct(last.timeS) - 1);
    expect(await cursorPct()).toBeLessThan(atPct(last.timeS + 8));
  });

  test("↓ in the suggestions moves on and plays the next track from its hot cue B", async () => {
    const recs = options(win, "Recommendations");
    const titleOf = async (i: number) => (await recs.nth(i).locator(".text-sm").innerText()).trim();
    await recs.nth(0).click();
    await expect(win.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 30_000 });

    for (const i of [1, 2]) {
      await win.keyboard.press("ArrowDown");
      const title = await titleOf(i);
      await expect(recs.nth(i)).toHaveAttribute("aria-selected", "true");
      // the player switched to it (its own waveform) and plays on its own from hot cue B
      const playerRegion = win.getByRole("region", { name: "Pre-listen" });
      await expect(playerRegion).toContainText(title);
      const track = library.find((t) => t.title === title)!;
      const cues = await call<HotCue[]>(win, "setsHotCues", { id: track.id });
      const start = cues.find((c) => c.slot === 1) ?? cues.find((c) => c.slot === 0);
      if (cues.length) await expect(playerRegion.getByTestId("cue-markers")).toBeVisible();
      await expect(playerRegion.getByRole("button", { name: "Pause" })).toBeVisible({
        timeout: 30_000
      });
      const expected = ((start?.timeS ?? 0) / track.lengthS!) * 100;
      const cursorPct = () =>
        playerRegion
          .locator('[part="cursor"]')
          .first()
          .evaluate((el) => parseFloat((el as HTMLElement).style.left));
      await expect
        .poll(cursorPct, { message: `${title} starts at hot cue ${start?.label ?? "-"}` })
        .toBeGreaterThanOrEqual(expected - 1);
      expect(await cursorPct()).toBeLessThan(expected + 4);
    }
    // a click on a cue button (or play) doesn't stop ↓ from moving on in the list
    const region = win.getByRole("region", { name: "Pre-listen" });
    const cueButton = region
      .getByRole("button", { name: /^\d · [A-H]$/ })
      .and(region.locator("button:enabled"));
    if (await cueButton.count()) await cueButton.first().click();
    else await region.getByRole("button", { name: /^(Play|Pause)$/ }).click();
    await win.keyboard.press("ArrowDown");
    await expect(recs.nth(3)).toHaveAttribute("aria-selected", "true");
    await expect(region).toContainText(await titleOf(3));
    await expect(region.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 30_000 });
    await win.keyboard.press("ArrowUp"); // back to the third, for the steps below
    await expect(recs.nth(2)).toHaveAttribute("aria-selected", "true");
    // playing before Space pauses it: a Space while it still loads would be overtaken by its start
    await expect(region).toContainText(await titleOf(2));
    await expect(region.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 30_000 });

    // ↑ goes back to tracks heard already (cached): they play again too
    for (const i of [1, 0]) {
      await win.keyboard.press("Space"); // paused, so playing again is the new track's doing
      await expect(win.getByRole("button", { name: "Play" })).toBeVisible();
      await win.keyboard.press("ArrowUp");
      await expect(recs.nth(i)).toHaveAttribute("aria-selected", "true");
      await expect(win.getByRole("region", { name: "Pre-listen" })).toContainText(await titleOf(i));
      await expect(win.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 30_000 });
    }
    await win.keyboard.press("Space");
    await expect(win.getByRole("button", { name: "Play" })).toBeVisible();
  });

  test("adds recommendations, reorders, removes; the set is saved", async () => {
    const recs = options(win, "Recommendations");
    const second = (await recs.first().locator(".text-sm").innerText()).trim();
    await recs.first().getByRole("button", { name: "Add to set" }).click();
    await expect(options(win, "Set tracks")).toHaveCount(2);
    await expect(win.getByText(`After ${second}`, { exact: false })).toBeVisible();
    const third = (await recs.first().locator(".text-sm").innerText()).trim();
    await recs.first().getByRole("button", { name: "Add to set" }).click();
    await expect(options(win, "Set tracks")).toHaveCount(3);

    // drag the last row above the first
    const rows = options(win, "Set tracks");
    await rows.nth(2).dragTo(rows.nth(0), { targetPosition: { x: 40, y: 2 } });
    await expect(rows.nth(0)).toContainText(third);

    await rows.nth(1).hover();
    await rows.nth(1).getByRole("button", { name: "Remove from set" }).click();
    await expect(options(win, "Set tracks")).toHaveCount(2);

    const [summary] = await call<{ id: string }[]>(win, "setsList");
    await expect
      .poll(async () => (await call<DjSet>(win, "setsGet", { id: summary.id })).trackIds.length)
      .toBe(2);
    const saved = await call<DjSet>(win, "setsGet", { id: summary.id });
    expect(library.find((t) => t.id === saved.trackIds[0])?.title).toBe(third);
    expect(saved.trackIds[1]).toBe(
      library.find((t) => t.title === second && saved.trackIds.includes(t.id))?.id
    );
  });

  test("a picked set track gets the recommendations; adding inserts right after it", async () => {
    const rows = options(win, "Set tracks");
    const first = (await rows.nth(0).locator(".text-sm").innerText()).trim();
    const following = (await rows.nth(1).locator(".text-sm").innerText()).trim();
    await rows.nth(0).click();
    await expect(win.getByText("Insert after #1")).toBeVisible();
    await expect(win.getByText(`After ${first}, before ${following}`)).toBeVisible();
    await expect(win.getByTestId("insert-point")).toBeVisible();
    const recs = options(win, "Recommendations");
    await expect(recs.first()).toBeVisible();
    await expect(recs.first().getByText(/^then /)).toBeVisible(); // scored into the next track too

    const inserted = (await recs.first().locator(".text-sm").innerText()).trim();
    await recs.first().getByRole("button", { name: "Add to set" }).click();
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toContainText(inserted);
    await expect(rows.nth(2)).toContainText(following);
    // the inserted track is the new insert point
    await expect(win.getByText("Insert after #2")).toBeVisible();
    await expect(win.getByText(`After ${inserted}, before ${following}`)).toBeVisible();

    // removing it goes back to following the last track
    await rows.nth(1).hover();
    await rows.nth(1).getByRole("button", { name: "Remove from set" }).click();
    await expect(rows).toHaveCount(2);
    await expect(win.getByText("Next track")).toBeVisible();
    await expect(win.getByTestId("insert-point")).toHaveCount(0);
  });

  test("a suggestion in the player shows on the energy flow, pulsing while it plays", async () => {
    await options(win, "Set tracks").nth(0).click(); // insert after #1
    await expect(win.getByTestId("energy-ghost")).toHaveCount(0); // a set track: no ghost
    await options(win, "Recommendations").first().click();
    const ghost = win.getByTestId("energy-ghost");
    await expect(ghost).toBeVisible();
    await expect(win.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 30_000 });
    const pulsing = ghost.locator(".energy-ping, .energy-breathe");
    await expect(pulsing.first()).toBeAttached();
    if (process.env.ENERGY_SHOT) {
      await win.locator("svg:has([data-testid=energy-ghost])").screenshot({
        path: process.env.ENERGY_SHOT
      });
    }
    await win.keyboard.press("Space");
    await expect(win.getByRole("button", { name: "Play" })).toBeVisible();
    await expect(pulsing).toHaveCount(0);
    // back to following the last track, for the steps below
    await options(win, "Set tracks").last().click();
    await expect(win.getByText("Next track")).toBeVisible();
    await expect(win.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 30_000 });
    await win.keyboard.press("Space");
  });

  test("marks where the next track starts on the track in the player", async () => {
    const rows = options(win, "Set tracks");
    const next = (await rows.nth(1).locator(".text-sm").innerText()).trim();
    await rows.nth(0).click();
    const marker = win.getByTestId("next-marker").getByRole("button");
    await expect(marker).toBeVisible({ timeout: 30_000 });
    await expect(marker).toHaveAccessibleName(`Next track starts here: ${next}`);
    // back to following the last track, for the steps below
    await rows.last().click();
    await expect(win.getByText("Next track")).toBeVisible();
    await expect(win.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 30_000 });
    await win.keyboard.press("Space");
    await expect(win.getByRole("button", { name: "Play" })).toBeVisible();
  });

  test("exports the sets as rekordbox XML with a NEXT memory cue on each followed track", async () => {
    test.skip(!hasHotCueB, NO_CUE_B);
    await win.getByRole("button", { name: /XML \+ cues/ }).click();
    const dialog = win.getByRole("alertdialog");
    await expect(dialog).toContainText("Sets exported for rekordbox");
    const xmlPath = path.join(userData, "rekordbox.xml");
    await expect(dialog).toContainText(xmlPath);
    const xml = fs.readFileSync(xmlPath, "utf8");
    const [summary] = await call<{ id: string }[]>(win, "setsList");
    const set = await call<DjSet>(win, "setsGet", { id: summary.id });
    // every set track is in the collection, by its file
    for (const id of set.trackIds) {
      const t = library.find((x) => x.id === id)!;
      const location =
        "file://localhost/" +
        t.filePath
          .replace(/\\/g, "/")
          .replace(/^\/+/, "") // a macOS path: one slash after localhost
          .split("/")
          .map((p, i) => (i === 0 ? p : encodeURIComponent(p)))
          .join("/");
      expect(xml).toContain(`Location="${location.replace(/&/g, "&amp;")}"`);
    }
    // the first track (followed by the second) has a NEXT cue at a downbeat after its hot cue B
    const firstTrack = xml.split("<TRACK ").find((t) => t.includes(`Name="`) && t.includes("NEXT"));
    expect(firstTrack).toBeTruthy();
    const next = Number(/Name="NEXT" Type="0" Start="([\d.]+)" Num="-1"/.exec(xml)![1]);
    const t0 = library.find((x) => x.id === set.trackIds[0])!;
    expect(next).toBeGreaterThan(t0.mix?.mixInS ?? 0);
    expect(next).toBeLessThan(t0.lengthS!);
    // the grid and the hot cues go along, so the import keeps them
    expect(firstTrack).toMatch(/<TEMPO Inizio="[\d.]+" Bpm="[\d.]+" Metro="4\/4" Battito="\d"\/>/);
    expect(firstTrack).toMatch(/Num="1"\/>/);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("the recommendations can be hidden and turned back on in Settings", async () => {
    const recs = win.getByRole("listbox", { name: "Recommendations" });
    await expect(recs).toBeVisible();
    await win.getByRole("button", { name: "Hide recommendations" }).click();
    await expect(recs).toHaveCount(0);
    await expect(win.getByRole("listbox", { name: "Library" })).toBeVisible();
    await expect(win.getByRole("listbox", { name: "Set tracks" })).toBeVisible();
    // remembered for the next start
    expect(
      await win.evaluate(
        () => JSON.parse(localStorage.getItem("ledroom.setBuilder")!).showRecommendations
      )
    ).toBe(false);

    await win.getByRole("button", { name: "Settings" }).click();
    const toggle = win.getByRole("switch", { name: "Track recommendations" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await win.keyboard.press("Escape");
    await expect(recs).toBeVisible();
  });

  test("sets are named, renamed, kept over a reload and deleted", async () => {
    await win.getByRole("button", { name: "Rename set" }).click();
    await win.getByPlaceholder("Set name").fill("E2E set");
    await win.getByPlaceholder("Set name").press("Enter");
    await expect(win.getByRole("combobox", { name: "Set" })).toContainText("E2E set (2)");

    await win.reload();
    // the page and the set are remembered
    await expect(options(win, "Set tracks")).toHaveCount(2, { timeout: 60_000 });
    await expect(win.getByRole("combobox", { name: "Set" })).toContainText("E2E set");

    await win.getByRole("button", { name: "Delete set" }).click();
    await win.getByRole("alertdialog").getByRole("button", { name: "Delete set" }).click();
    await expect(win.getByText("Create a set with + to start.")).toBeVisible();
    expect(await call<unknown[]>(win, "setsList")).toEqual([]);
  });
});
