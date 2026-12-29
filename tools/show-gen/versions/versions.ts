/** The page build.mjs makes: versions of a song's regions side by side, drawn as the strip shows them. */
import type { Region, Rgb, WledCatalog } from "../../../src/backend/nest/features/led/led.types";
import { effectAt, regionClockAt } from "../../../src/backend/nest/features/led/automation";
import { effectWithDefaults } from "../../../src/backend/nest/features/led/effect-defaults";
import { tempoOf, type Tempo } from "../../../src/backend/nest/features/led/tempo";
import { paletteLut, renderFest } from "../../../src/frontend/utils/fest-render";
import { recolorRegions } from "../../../src/frontend/utils/recolor";
import { screenOver } from "../../../src/frontend/utils/stage-frames";

interface Version {
  effect?: string;
  period?: number;
  colors?: string;
  set?: Record<string, number>;
  /** The persona's place for it (1 = best); without one it was left out by them. */
  rank?: number;
  why?: string;
}
declare const DATA: {
  songId: string;
  title: string;
  audio: string;
  bpm: number;
  beats: number[];
  palette: [Rgb, Rgb];
  catalog: WledCatalog;
  regions: Region[];
  all: boolean;
  persona: { name: string; about: string; likes: string[]; dislikes: string[] };
  palettes: Record<string, [Rgb, Rgb]>;
  versions: Record<string, Version[]>;
};

const LEDS = 146;
const { catalog } = DATA;
const persona = DATA.persona.name.split(",")[0];
const tempo: Tempo = tempoOf({
  bpm: DATA.bpm,
  beats: DATA.beats.map((offsetMs) => ({ offsetMs })),
  encoderDelayMs: 0
} as Parameters<typeof tempoOf>[0]);
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const e = document.createElement(tag);
  e.textContent = text;
  e.className = cls;
  return e;
};

/** The strip at time t with all layers on it, as the app mixes them (light.ts stripAt()). */
function stripAt(regions: Region[], t: number): Uint8Array {
  const strip = new Uint8Array(LEDS * 3);
  const on = regions.filter((r) => !r.hidden && r.startMs <= t && t < r.endMs);
  for (const r of on.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))) {
    const effect = effectAt(r.effect, r.automation, t - r.startMs);
    let rgb: Uint8Array | null;
    if (effect.fx === 0)
      rgb = Uint8Array.from({ length: LEDS * 3 }, (_, i) => effect.col[0][i % 3]);
    else {
      const { position } = regionClockAt(r, tempo, t - r.startMs);
      const cycle = Math.floor(position);
      const palette = paletteLut(effect.pal, catalog.paletteDefs[`${effect.pal}`], effect.col);
      const name = effect.fxName ?? catalog.effects[effect.fx];
      const at = { cycle, frac: position - cycle, palette, newCycle: false };
      rgb = renderFest({ name, effect, len: LEDS, ...at });
    }
    if (!rgb) throw new Error(`The app cannot draw ${effect.fxName}`);
    const bri = effect.bri ?? 255;
    screenOver(
      strip,
      rgb.map((v) => (v * bri) / 255),
      0
    );
  }
  return strip;
}

/** Mean light of one region alone (0-1). */
function lightOf(r: Region): number {
  let sum = 0;
  const n = 400;
  for (let i = 0; i < n; i++) {
    const s = stripAt([r], r.startMs + ((r.endMs - r.startMs) * i) / n);
    for (let k = 0; k < s.length; k += 3) sum += Math.max(s[k], s[k + 1], s[k + 2]);
  }
  return sum / n / LEDS / 255;
}

/** The regions on air during `base`, with the version's look in its place, about as bright as now. */
function stackOf(base: Region, v: Version): Region[] {
  let mine = base;
  if (v.effect) {
    const fx = catalog.effects.indexOf(v.effect);
    if (fx < 0) throw new Error(`No ${v.effect} on the strip`);
    const effect = effectWithDefaults(catalog.fxdata[fx], fx, base.effect);
    mine = {
      ...base,
      effect: { ...effect, ...v.set, fxName: v.effect, period: v.period, clock: true }
    };
    const factor = lightOf(base) / Math.max(0.01, lightOf(mine));
    const scaled = (bri: number) => Math.round(Math.max(0, Math.min(255, bri * factor)));
    mine.effect.bri = scaled(mine.effect.bri ?? 255);
    const curve = mine.automation?.bri;
    if (curve)
      mine.automation = {
        ...mine.automation,
        bri: curve.map((p) => ({ ...p, v: scaled(p.v as number) }))
      } as Region["automation"];
  }
  const stack = DATA.regions
    .filter((r) => r.effect && r.startMs < base.endMs - 5 && r.endMs > base.startMs + 5)
    .map((r) => (r.id === base.id ? mine : r));
  if (!v.colors) return stack;
  const byId = Object.fromEntries(stack.map((r) => [r.id, r]));
  return Object.values(recolorRegions(byId, DATA.palette, DATA.palettes[v.colors]));
}

const storeKey = `versions:${DATA.songId}`;
type Pick = { pick?: string; note?: string };
const picks: Record<string, Pick> = JSON.parse(localStorage.getItem(storeKey) ?? "{}");
const nameOf = (r: Region, v: Version) =>
  [
    (v.effect ?? r.effect.fxName ?? "").replace(/^Fest /, ""),
    v.colors ? `${v.colors} colors` : "today's colors"
  ].join(", ");
const barAt = (ms: number) => {
  const beat = DATA.beats.findIndex((b) => b >= ms - 5);
  return Math.floor((beat < 0 ? DATA.beats.length : beat) / 4) + 1;
};

const audio = new Audio(DATA.audio);
let playing: Region | null = null;
const live: { base: Region; stack: Region[]; canvas: HTMLCanvasElement }[] = [];
const paint = (canvas: HTMLCanvasElement, rows: Uint8Array[]) => {
  canvas.width = LEDS;
  canvas.height = rows.length;
  const image = new ImageData(LEDS, rows.length);
  rows.forEach((s, y) => {
    for (let i = 0; i < LEDS; i++)
      image.data.set([s[i * 3], s[i * 3 + 1], s[i * 3 + 2], 255], (y * LEDS + i) * 4);
  });
  canvas.getContext("2d")!.putImageData(image, 0, 0);
};

document.title = `${DATA.title}: versions`;
const head = el("header");
head.append(
  el("h1", DATA.title),
  el(
    "p",
    `Play a part, watch its versions run together, pick the one you like. One of them is today's show. ${persona}'s favourite and what each version is show up after your pick.`
  )
);
const progress = el("strong");
const copy = el("button", "Copy my picks");
copy.onclick = async () => {
  await navigator.clipboard.writeText(JSON.stringify({ songId: DATA.songId, picks }, null, 1));
  copy.textContent = "Copied: paste them in the chat";
};
const bar = el("div", "", "bar");
bar.append(progress, copy);
document.body.append(head, bar);
const count = () => {
  const done = Object.values(picks).filter((p) => p.pick !== undefined).length;
  progress.textContent = `${done} of ${Object.keys(DATA.versions).length} parts picked`;
};
const save = () => {
  localStorage.setItem(storeKey, JSON.stringify(picks));
  count();
};

const players: (() => void)[] = [];
for (const [prefix, all] of Object.entries(DATA.versions)) {
  const base = DATA.regions.find((r) => r.id.startsWith(prefix));
  if (!base) throw new Error(`Region ${prefix} is gone from the song`);
  const versions: (Version & { id: string })[] = [
    { id: "now" },
    ...all.map((v, i) => ({ ...v, id: `v${i + 1}` })).filter((v) => DATA.all || v.rank)
  ];
  // the same mixed order at every opening: today's look has no fixed place
  const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 997;
  if (!DATA.all) versions.sort((a, b) => hash(prefix + a.id) - hash(prefix + b.id));
  const kind = base.label.split(":")[0];
  const section = el("section");
  const title = el("div", "", "title");
  const play = el("button", "Play");
  play.onclick = () => {
    if (playing === base) {
      audio.pause();
      playing = null;
    } else {
      playing = base;
      audio.currentTime = base.startMs / 1000;
      void audio.play().catch((e: Error) => {
        playing = null;
        progress.textContent = `The song cannot be played: ${e.message}`;
      });
    }
    players.forEach((p) => p());
  };
  players.push(() => (play.textContent = playing === base ? "Stop" : "Play"));
  title.append(
    play,
    el("h2", kind),
    el("span", `bars ${barAt(base.startMs)} to ${barAt(base.endMs) - 1}`)
  );
  section.append(title);
  const state = (picks[prefix] ??= {});
  const list = el("div", "", "versions");
  const show: (() => void)[] = [];
  const choose = (id: string) => {
    state.pick = id;
    save();
    show.forEach((s) => s());
  };
  versions.forEach((v, i) => {
    const stack = stackOf(base, v);
    const row = el("div", "", "version");
    const strip = el("canvas", "", "strip");
    const map = el("canvas", "", "map");
    // 16 beats from the start, or the last 16 of a build: it is about where it goes
    const from = kind === "Build" ? base.endMs - (16 * 60000) / DATA.bpm : base.startMs;
    const rows = Array.from({ length: 128 }, (_, y) =>
      stripAt(stack, from + (y * 7500) / DATA.bpm)
    );
    paint(map, rows);
    paint(strip, [rows[0]]);
    live.push({ base, stack, canvas: strip });
    const pick = el("button", DATA.all ? v.id : `Pick ${"ABCDEF"[i]}`);
    pick.onclick = () => choose(v.id);
    const what = el("p");
    show.push(() => {
      const mine = state.pick === v.id;
      row.classList.toggle("picked", mine);
      pick.setAttribute("aria-pressed", String(mine));
      const from = v.id === "now" ? "Today's show: " : "";
      const rank = v.rank === 1 ? ` ${persona}'s favourite.` : "";
      what.textContent =
        DATA.all || state.pick !== undefined
          ? `${from}${nameOf(base, v)}.${rank} ${v.why ?? ""}`
          : "";
    });
    row.append(strip, map, pick, what);
    list.append(row);
  });
  const none = el("button", "None of these");
  none.onclick = () => choose("none");
  show.push(() => none.setAttribute("aria-pressed", String(state.pick === "none")));
  const note = el("input");
  note.placeholder = "What is off, or what would be better?";
  note.setAttribute("aria-label", `Note for ${kind}`);
  note.value = state.note ?? "";
  note.oninput = () => {
    state.note = note.value;
    save();
  };
  const foot = el("div", "", "foot");
  foot.append(none, note);
  section.append(list, foot);
  document.body.append(section);
  show.forEach((s) => s());
}
const about = el("details");
about.append(
  el("summary", `Who is ${DATA.persona.name}?`),
  el("p", DATA.persona.about),
  el("p", `Likes: ${DATA.persona.likes.join(". ")}.`),
  el("p", `Dislikes: ${DATA.persona.dislikes.join(". ")}.`)
);
document.body.append(about);
count();

const frame = () => {
  requestAnimationFrame(frame);
  if (!playing) return;
  // the part loops
  if (audio.ended || audio.currentTime * 1000 >= playing.endMs) {
    audio.currentTime = playing.startMs / 1000;
    if (audio.paused) void audio.play();
  }
  const t = audio.currentTime * 1000;
  for (const l of live) if (l.base === playing) paint(l.canvas, [stripAt(l.stack, t)]);
};
frame();
