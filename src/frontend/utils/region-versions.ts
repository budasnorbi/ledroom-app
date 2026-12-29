import { COLOR_PARAMS, effectAt, regionClockAt } from "@backend/nest/features/led/automation";
import { effectWithDefaults } from "@backend/nest/features/led/effect-defaults";
import type { Region as LedRegion, Rgb, WledCatalog } from "@backend/nest/features/led/led.types";
import { hueOf } from "@backend/nest/features/led/song-palette";
import type { Tempo } from "@backend/nest/features/led/tempo";
import type { VersionPick } from "@backend/nest/features/led/version-picks";
import { canRenderInApp, paletteLut, renderFest } from "./fest-render";
import { isNeutral, recolorRegions } from "./recolor";
import { splitRegion } from "./region-split";
import openings from "./openings.json";
import { OWN_SETTINGS } from "./own-settings";
import { freeLayer } from "./region-clash";
import { reversePixels, screenOver } from "./stage-frames";

/**
 * Versions only have the song's own two colors: as they are, or main and accent the other way
 * round. SONG brings a part that has other colors back to them.
 */
const SONG = "Song";
const SWAPPED = "Swapped";
type Colors = typeof SONG | typeof SWAPPED | undefined;

export type Look = [effect: string, period: number, set?: Partial<LedRegion["effect"]>];

/**
 * What Robin (24, an invented rave fan) likes in each kind of part: slow wide light in breaks, one
 * big movement on the kick; no small random sparkle or fast strobes. All in the song's own two
 * colors: with others for each part a show looked chaotic (the DJ, 2026-12-28).
 */
const TASTE: {
  kind: RegExp;
  looks: Look[];
  /** When the DJ wants others: these, or (a number) the strip's effect families at that many beats. */
  more: Look[] | number;
  /** Parts with a beat: bolder effects too, and two at once (the DJ, 2026-12-28). */
  bold?: boolean;
}[] = [
  {
    kind: /^build/i,
    looks: [
      ["Fest Spotlight", 1, { c3: 16 }],
      ["Fest Center Burst", 1],
      ["Fest Ends", 1]
    ],
    // only effects that open (OPENS) or rise over their cycle
    more: [
      ...Object.entries(openings).map(([name, o]): Look => [name, o.period]),
      ["Fest Meter", 1, { c1: 40, c2: 120 }],
      ["Fest Fill Up", 8],
      ["Fest Ramp", 8]
    ]
  },
  {
    // a drop's down bar: quick sparkles, fading over the silent beats with the curve it has
    kind: /^drop fill/i,
    looks: [
      ["Fest Ripple", 0.5],
      ["Fest Sparks", 0.25],
      ["Fest Chase Sparkle", 0.25]
    ],
    more: [
      ["Fest Twinkle", 0.25],
      ["Fest Sparkle Base", 0.25],
      ["Fest Glitter", 0.25],
      ["Fest Sparks Mix", 0.25],
      ["Fest Sparks Fade Duo", 0.25]
    ]
  },
  {
    // a move on every beat (the DJ, 2026-12-28)
    kind: /^drop/i,
    looks: [
      ["Fest Collide", 1],
      ["Fest Counter Waves", 1],
      ["Fest Bars Jump Out Duo", 1],
      ["Fest Laser", 1],
      ["Fest Shutter", 1]
    ],
    more: 1,
    bold: true
  },
  {
    kind: /^(break|intro|outro|vocal|synth)/i,
    looks: [
      ["Fest Aurora", 16],
      ["Fest Drift", 8],
      ["Fest Phaser", 8],
      ["Fest Gradient", 8]
    ],
    more: 8
  },
  {
    kind: /^heartbeat/i,
    looks: [
      ["Fest Bump", 1],
      ["Fest Heartbeat", 1]
    ],
    // the whole strip on the beat
    more: [
      ["Fest Center Burst", 1],
      ["Fest Pulse Wave", 1]
    ]
  },
  {
    // mostly into a drop: from dark to full by its first beat; always Comet and a strobe was too much
    // the same (the DJ, 2026-12-28)
    kind: /^(fill|rise)/i,
    looks: [
      ["Fest Ends", 1],
      ["Fest Fills Sweep Out Spread", 2],
      ["Fest Center Burst", 1],
      ["Fest Shake Fill", 2]
    ],
    more: [
      // the ones that open calmly within a few beats
      ...Object.entries(openings).flatMap(([name, o]): Look[] =>
        o.period === 1 ? [[name, 1]] : []
      ),
      ["Fest Fills Rush Mix", 2],
      ["Fest Fills Sweep In Duo", 2],
      ["Fest Ramp", 2],
      ["Fest Fill Up", 2]
    ]
  },
  {
    // grooves, kick pulses and names of the DJ's own
    kind: /^/,
    looks: [
      ["Fest Pulse Wave", 2],
      ["Fest Beams Sway Mix", 2],
      ["Fest Counter Waves", 2],
      ["Fest Bars Pulse", 2]
    ],
    more: 2,
    bold: true
  }
];
/** The slider that opens an effect over a build or into a drop, and the beats a cycle takes then. */
const OPENS = openings as Record<string, { slider: "ix" | "c1" | "c2"; period: number }>;

/** The families `more` draws from: clear moving shapes; none that flash or chop. */
const FAMILIES =
  /^Fest (?!.*\b(Flash|Gate)\b)(Beams|Bars|Dots|Fills|Waves|Clouds|Meteor|Comet|Scanner|Bounce|Phaser|Aurora|Drift|Tide|Curtains|Flood|Kaleido)\b/;
/** Stronger shapes for the parts with a beat. */
const BOLD =
  /^Fest (Beam Burst|Big Bang|Center Burst|Collide|Color Blocks|Color Step|Counter Waves|Cradle|Crash|Echo|Fire|Firework|Gradient Flip|Laser|Noise|Odd Even|Plasma|Pulse Wave|Rope|Shake Fill|Shockwave|Shutter|Sinelon|Step Chase|Storm|Stripes|Supernova|Vortex)$/;
/** There and back in one cycle, so two moves: at one beat a cycle they would flicker. */
const TWO_MOVES = /^Fest (Waves|Clouds|Sinelon)\b|\b(Sway|Swing|Bounce|Orbit)\b/;
const familyOf = (effect: string) => effect.split(" ")[1] ?? effect;
/** Versions shown together. */
export const ROUND = 4;

/** Fills and rises: they climb from dark to full over their whole length. */
const CLIMBS = /^(fill|rise): /i;
/** Short looks between the parts, always the same few in every show: offered too. */
const SHORT = /^(fill|rise|drop fill): /i;
const MIN_PART_MS = 4000;

export interface Version {
  /** The same at every opening: picks are kept by it. "now" = the show as it is. */
  key: string;
  look?: Look;
  /** Plays over `look`, in its colors the other way round. */
  second?: Look;
  colors?: Colors;
  /** Whose first choice it is: the DJ's by their earlier picks, else Robin's. */
  favourite?: "dj" | "robin";
}

/** Base regions that play the same look, and the versions to choose from for all of them. */
export interface Part {
  base: LedRegion;
  ids: string[];
  versions: Version[];
  /** Two effects at once fit here: a layer is free over every one of its regions. */
  canMix: boolean;
}

/** Picked: none of those so far, the DJ asked for others. */
export const MORE = "more";

/** Kind of part a region is, from its name ("Drop: Laser"). */
export const kindOf = (r: Pick<LedRegion, "label">) => r.label.split(":")[0];

const tasteFor = (kind: string) => TASTE.find((t) => t.kind.test(kind))!;

/**
 * How much the DJ liked an effect in this kind of part (picked +1, passed over for
 * another -1/3, all of them refused -1), and half of how much its whole family: 1 liked, 0 not
 * known or only passed over, -1 refused. Not the sum itself: by it the same few led in every song.
 */
function likedIn(kind: RegExp, picks: readonly VersionPick[]) {
  const score = new Map<string, number>();
  for (const p of picks.filter((p) => !p.auto && tasteFor(p.kind).kind === kind))
    for (const o of p.offers)
      for (const name of o.effect.split(MIX).flatMap((e) => [e, `~${familyOf(e)}`])) {
        const n = p.picked === o.key ? 1 : p.picked === "none" || p.picked === MORE ? -1 : -1 / 3;
        score.set(name, (score.get(name) ?? 0) + n);
      }
  return (name: string) => {
    const sum = (score.get(name) ?? 0) + (score.get(`~${familyOf(name)}`) ?? 0) / 2;
    return sum > 0 ? 1 : sum <= -1 ? -1 : 0;
  };
}

/** Between the names of two effects at once. */
const MIX = " + ";
/** The effects of a version by name; undefined when it keeps the part's own. */
export const effectsOf = (v: Pick<Version, "look" | "second">): string | undefined =>
  v.look && [v.look, v.second].flatMap((l) => l?.[0] ?? []).join(MIX);
const keyOf = (look: Look | undefined, colors: Colors, second?: Look) =>
  [effectsOf({ look, second }), colors].filter(Boolean).join("|");

/** A fixed number for a text, to mix by; stirred, or every song gets one order, only started elsewhere. */
const hash = (s: string) => {
  let h = [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  for (const by of [0x85ebca6b, 0xc2b2ae35]) h = Math.imul(h ^ (h >>> 15), by);
  return (h ^ (h >>> 16)) >>> 0;
};

/** A region's own colors in the order of its slots, then of its color curves. */
const ownColors = ({ effect, automation }: LedRegion): Rgb[] => {
  const curves = COLOR_PARAMS.flatMap((param) => automation?.[param]?.map((k) => k.v) ?? []);
  const all = [...effect.col, ...curves].filter(Array.isArray) as Rgb[];
  const own = all.map(([r, g, b]) => [r, g, b] as Rgb).filter((c) => !isNeutral(c));
  return [...new Map(own.map((c) => [c.join(), c])).values()];
};
const hasOnly = (r: LedRegion, show: [Rgb, Rgb]) =>
  ownColors(r).every((c) => show.some((s) => s.join() === c.join()));

function inColors(r: LedRegion, colors: Colors, show: [Rgb, Rgb]): LedRegion {
  if (!colors) return r;
  const own = ownColors(r);
  const from: [Rgb, Rgb] = hasOnly(r, show) ? show : [own[0], own[1] ?? own[0]];
  const to: [Rgb, Rgb] = colors === SWAPPED ? [show[1], show[0]] : show;
  return recolorRegions({ [r.id]: r }, from, to)[r.id];
}

/** The colors a part can have: swapped only where that changes its main one. */
const colorsFor = (base: LedRegion, show: [Rgb, Rgb]): Colors[] => {
  const first = hasOnly(base, show) ? undefined : SONG;
  const main = (colors: Colors) => inColors(base, colors, show).effect.col[0].join();
  return main(SWAPPED) === main(first) ? [first] : [first, SWAPPED];
};

/**
 * The parts of a show with their versions in a fixed mixed order, today's look among them.
 * `picks`: what the DJ picked before, in any song.
 */
export function partsOf(
  regions: Record<string, LedRegion>,
  catalog: Pick<WledCatalog, "effects">,
  show: [Rgb, Rgb],
  picks: readonly VersionPick[] = []
): Part[] {
  const parts = new Map<string, LedRegion[]>();
  for (const r of Object.values(regions).sort((a, b) => a.startMs - b.startMs)) {
    if (r.layer || r.hidden) continue;
    if (r.endMs - r.startMs < MIN_PART_MS && !SHORT.test(r.label)) continue;
    const alike = `${r.label}|${r.effect.fx}|${r.effect.col.join()}`;
    parts.set(alike, [...(parts.get(alike) ?? []), r]);
  }
  const seen = new Map<RegExp, number>();
  return [...parts.values()].map((alike) => {
    const base = alike[0];
    const taste = tasteFor(kindOf(base));
    const n = (seen.get(taste.kind) ?? 0) + 1;
    seen.set(taste.kind, n);
    // from every look for this kind, mixed anew for each song and part: out of the few in `looks`
    // every song got the same ones (the DJ, 2026-12-29)
    const mixed = (name: string) => hash(`${base.songId}${n}${name}`);
    const [first, swapped] = colorsFor(base, show);
    const liked = likedIn(taste.kind, picks);
    // of a kind with only a few looks, refused ones too: else the one left came in every song
    const few = typeof taste.more !== "number";
    const refused = (name: string) => Number(!few && liked(name) < 0);
    const all = looksFor(base, catalog).sort(
      ([a], [b]) => refused(a) - refused(b) || mixed(a) - mixed(b)
    );
    // one like the DJ's picks, else one of Robin's; then any other: that is how new favourites are found
    const dj = all.find(([name]) => liked(name) > 0);
    const best = dj ?? all.find(([name]) => taste.looks.some((l) => l[0] === name)) ?? all.at(0);
    const fresh = all.find(([name]) => best && familyOf(name) !== familyOf(best[0]));
    const canMix = !!taste.bold && alike.every((r) => layerOver(regions, r) !== null);
    const made: Omit<Version, "key">[] = [
      { look: best, colors: first, favourite: dj ? "dj" : "robin" },
      { look: fresh, colors: swapped ?? first },
      // in colors not the song's, today's look in the song's own is always on offer
      canMix && fresh && !first
        ? { look: best, second: fresh, colors: first }
        : { colors: first ?? swapped }
    ];
    const versions = new Map<string, Version>([["now", { key: "now" }]]);
    for (const v of made) {
      const key = keyOf(v.look, v.colors, v.second);
      if (key && !versions.has(key)) versions.set(key, { ...v, key });
    }
    const part = { base, ids: alike.map((r) => r.id), versions: [...versions.values()], canMix };
    const missing = moreVersions(part, catalog, show, picks).slice(0, ROUND - versions.size);
    const order = (v: Version) => hash(base.id + v.key);
    part.versions = [...part.versions, ...missing].sort((a, b) => order(a) - order(b));
    return part;
  });
}

/**
 * An effect with sliders of the song's own: picked in many songs with its stock ones, the DJ's
 * favourites looked the same in all of them. Builds and short fills keep theirs: those open or fade.
 */
function ownLook(look: Look, songId: string): Look {
  const [name, period, set] = look;
  const own = OWN_SETTINGS[name] ?? [];
  const mine = own[hash(`${songId}${name}`) % (own.length + 1)]; // one in so many keeps the stock ones
  return set || !mine ? look : [name, period, mine];
}

/** Every look the strip has for this kind of part besides the one it plays now. */
function looksFor(base: LedRegion, catalog: Pick<WledCatalog, "effects">): Look[] {
  const { looks, more, bold } = tasteFor(kindOf(base));
  const others: Look[] =
    typeof more === "number"
      ? catalog.effects
          .filter((name) => FAMILIES.test(name) || (bold && BOLD.test(name)))
          .map((name) => [name, more === 1 && TWO_MOVES.test(name) ? 2 : more])
      : more;
  const all = new Map([...others, ...looks].map((look) => [look[0], look]));
  all.delete(catalog.effects[base.effect.fx]);
  const drawn = [...all.values()].filter(
    ([name]) => catalog.effects.includes(name) && canRenderInApp(name)
  );
  return typeof more === "number" ? drawn.map((look) => ownLook(look, base.songId)) : drawn;
}

/**
 * Up to ROUND more versions of a part, none of them shown yet: different effects from different
 * families, those like what the DJ picked before first. Every other one is two effects at once
 * where that fits.
 */
export function moreVersions(
  part: Part,
  catalog: Pick<WledCatalog, "effects">,
  show: [Rgb, Rgb],
  picks: readonly VersionPick[] = []
): Version[] {
  const { base, versions } = part;
  const liked = likedIn(tasteFor(kindOf(base)).kind, picks);
  const shown = new Set(versions.map((v) => v.key));
  const times = (effect: string) => versions.filter((v) => v.look?.[0] === effect).length;
  const order = (name: string) => hash(`${base.id}${versions.length}${name}`);
  const looks = looksFor(base, catalog)
    .map((look) => ({
      look,
      times: times(look[0]),
      score: liked(look[0])
    }))
    .sort((a, b) => a.times - b.times || b.score - a.score || order(a.look[0]) - order(b.look[0]))
    .map((l) => l.look);
  const colors = colorsFor(base, show);
  const out: Version[] = [];
  // one of a family first, then any other effect, then the same ones with the colors swapped
  const passes = [familyOf, (effect: string) => effect, ...colors.map(() => null)];
  for (const taken of passes)
    for (const look of looks) {
      if (out.length === ROUND) return out;
      if (taken && out.some((v) => taken(v.look![0]) === taken(look[0]))) continue;
      const free = colors.map((_, i) => colors[(out.length + i) % colors.length]);
      const color = free.find((c) => !shown.has(keyOf(look, c)));
      const key = keyOf(look, color);
      if (shown.has(key)) continue;
      // the partner: of another family, not in this round yet
      const second =
        part.canMix && out.length % 2 === 1
          ? looks.find(
              (l) =>
                familyOf(l[0]) !== familyOf(look[0]) &&
                !out.some((v) => effectsOf(v)!.split(MIX).includes(l[0])) &&
                !shown.has(keyOf(look, color, l))
            )
          : undefined;
      const v: Version = { key: keyOf(look, color, second), look, second, colors: color };
      shown.add(v.key);
      out.push(v);
    }
  return out;
}

/**
 * Picks for the parts the DJ left open: an effect like the ones they picked in that kind of part
 * (`learned`), of a family the song doesn't show yet. Where none is, the part stays as it is.
 */
export function restPicks(
  parts: Part[],
  picks: Record<string, string | undefined>,
  catalog: Pick<WledCatalog, "effects">,
  show: [Rgb, Rgb],
  learned: readonly VersionPick[]
): { part: Part; picked: string }[] {
  const names = (part: Part, v?: Version) =>
    ((v && effectsOf(v)) ?? catalog.effects[part.base.effect.fx] ?? "").split(MIX);
  const chosen = (part: Part) => part.versions.find((v) => v.key === picks[part.base.id]);
  const used = new Set(parts.flatMap((p) => names(p, chosen(p)).map(familyOf)));
  return parts
    .filter((part) => !picks[part.base.id])
    .map((part) => {
      const { base, versions } = part;
      const liked = likedIn(tasteFor(kindOf(base)).kind, learned);
      if (liked(names(part)[0]) > 0) return { part, picked: "now" };
      const order = ([name]: Look) => hash(`${base.songId}${base.id}${name}`);
      const look = looksFor(base, catalog)
        .filter(([name]) => liked(name) > 0 && !used.has(familyOf(name)))
        .sort((a, b) => order(a) - order(b))[0];
      if (!look) return { part, picked: "now" };
      used.add(familyOf(look[0]));
      const colors = colorsFor(base, show)[0];
      const picked = keyOf(look, colors);
      if (versions.some((v) => v.key === picked)) return { part, picked };
      // not on offer yet: it opens a round of others
      const wider = { ...part, versions: [...versions, { key: picked, look, colors }] };
      const others = moreVersions(wider, catalog, show, learned).slice(0, ROUND - 1);
      return { part: { ...part, versions: [...wider.versions, ...others] }, picked };
    });
}

/** The part with the versions shown for it earlier, beyond its first ones. */
export function withOffers(
  part: Part,
  offers: VersionPick["offers"],
  catalog: Pick<WledCatalog, "effects">
): Part {
  const looks = looksFor(part.base, catalog);
  const more = offers.flatMap(({ key, effect, colors }): Version[] => {
    if (part.versions.some((v) => v.key === key)) return [];
    // offers from when versions had colors of their own are left out
    if (colors && colors !== SWAPPED && colors !== SONG) return [];
    // the part's own effect in other colors
    if (key === colors) return [{ key, colors: colors as Colors }];
    const [look, second] = effect.split(MIX).map((e) => looks.find(([name]) => name === e));
    if (!look || (effect.includes(MIX) && !second)) return [];
    return [{ key, look, second, colors: colors as Colors }];
  });
  return more.length ? { ...part, versions: [...part.versions, ...more] } : part;
}

const COLORS_TEXT = { same: "same colors", Song: "the song's colors", Swapped: "colors swapped" };

/** What a version is, in words. */
export function versionText(base: LedRegion, v: Version, catalog: Pick<WledCatalog, "effects">) {
  const effect = effectsOf(v) ?? catalog.effects[base.effect.fx] ?? base.effect.fxName ?? "";
  const text = `${effect.replace(/\bFest /g, "")}, ${COLORS_TEXT[v.colors ?? "same"]}`;
  return v.key === "now" ? `Today's show: ${effect.replace(/^Fest /, "")}` : text;
}

/** LEDs of the previews. */
export const PREVIEW_LEDS = 146;

/** All regions' light together at song time `t`, as the strip shows it. */
export function lightAt(regions: LedRegion[], catalog: WledCatalog, tempo: Tempo, t: number) {
  const strip = new Uint8Array(PREVIEW_LEDS * 3);
  const on = regions.filter((r) => !r.hidden && r.startMs <= t && t < r.endMs);
  for (const r of on.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))) {
    const effect = effectAt(r.effect, r.automation, t - r.startMs);
    const name = catalog.effects[effect.fx];
    let rgb: Uint8Array | null;
    if (name === "Solid") {
      rgb = new Uint8Array(PREVIEW_LEDS * 3).map((_, i) => effect.col[0][i % 3]);
    } else {
      const { position, mirrored } = regionClockAt(r, tempo, t - r.startMs);
      const cycle = Math.floor(position);
      const palette = paletteLut(effect.pal, catalog.paletteDefs[String(effect.pal)], effect.col);
      const at = { cycle, frac: position - cycle, palette, newCycle: false };
      rgb = renderFest({ name, effect, len: PREVIEW_LEDS, ...at });
      if (rgb && mirrored) reversePixels(rgb);
    }
    const bri = effect.bri ?? 255;
    if (rgb)
      screenOver(
        strip,
        rgb.map((v) => (v * bri) / 255),
        0
      );
  }
  return strip;
}

/** Regions of the show whose light was asked for: every version of a part asks again. */
const lightOfRegion = new WeakMap<LedRegion, number>();

/** Mean light of one region alone (0-1). */
function meanLight(r: LedRegion, catalog: WledCatalog, tempo: Tempo): number {
  const steps = 200;
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const rgb = lightAt([r], catalog, tempo, r.startMs + ((r.endMs - r.startMs) * i) / steps);
    for (let k = 0; k < rgb.length; k += 3) sum += Math.max(rgb[k], rgb[k + 1], rgb[k + 2]);
  }
  return sum / steps / PREVIEW_LEDS / 255;
}

/**
 * Where in its cycle (0-1) a look has to start for its light to peak on the beat, not between two
 * (the DJ: "I need to show red light on the beat"); undefined where it does or hardly pulses, or
 * lights up at once at its start (Pulse Wave): that is its hit, however much it grows after.
 */
function startOnBeat({ effect, automation, label }: LedRegion, catalog: WledCatalog) {
  if (CLIMBS.test(label) || /^build/i.test(label)) return undefined; // one climb over the whole part
  const STEPS = 48;
  const CYCLES = 4;
  const now = effectAt(effect, automation, 0);
  const palette = paletteLut(now.pal, catalog.paletteDefs[String(now.pal)], now.col);
  const light = Array.from({ length: STEPS }, (_, step) => {
    let sum = 0;
    for (let cycle = 0; cycle < CYCLES; cycle++) {
      const at = { cycle, frac: step / STEPS, palette, newCycle: step === 0 };
      const rgb = renderFest({ name: effect.fxName!, effect: now, len: PREVIEW_LEDS, ...at });
      for (let i = 0; rgb && i < rgb.length; i += 3)
        sum += Math.max(rgb[i], rgb[i + 1], rgb[i + 2]);
    }
    return sum;
  });
  const top = Math.max(...light);
  const peak = light.indexOf(top) / STEPS;
  const pulses = Math.min(...light) < 0.7 * top;
  const late = Math.min(peak, 1 - peak) * (effect.period ?? 1) > 1 / 12;
  const hits = light[0] - light[STEPS - 1] >= 0.25 * top;
  return pulses && late && !hits ? peak : undefined;
}

/** Curves that mean the same on every effect. */
const KEPT = ["bri", "dir", "col0", "col1", "col2"] as const;

/** `region` with another effect, about as bright as before. */
function withLook(
  region: LedRegion,
  [name, period, set]: Look,
  catalog: WledCatalog,
  tempo: Tempo
): LedRegion {
  const fx = catalog.effects.indexOf(name);
  const automation: NonNullable<LedRegion["automation"]> = {};
  for (const param of KEPT) {
    const curve = region.automation?.[param];
    if (curve) Object.assign(automation, { [param]: curve });
  }
  const climbs = CLIMBS.test(region.label);
  // a build has to open, and so does a fill
  const opens = (climbs || /^build/i.test(region.label)) && OPENS[name]?.slider;
  if (opens)
    automation[opens] = region.automation?.ix ??
      region.automation?.c1 ??
      region.automation?.c2 ?? [
        { t: 0, v: 10, bend: 0 },
        { t: region.endMs - region.startMs, v: 255, bend: 0 }
      ];
  // a half-time drop's look takes two beats a move, and so do the others there
  const now = region.effect;
  const halfTime =
    /^drop/i.test(region.label) && now.period === 2 && !TWO_MOVES.test(now.fxName ?? "");
  const next: LedRegion = {
    ...region,
    label: region.label.includes(": ")
      ? region.label.replace(/: .*/, `: ${name.replace(/^Fest /, "")}`)
      : region.label,
    automation,
    effect: {
      ...effectWithDefaults(catalog.fxdata[fx], fx, region.effect),
      ...set,
      fxName: name,
      clock: true,
      period: halfTime ? period * 2 : period,
      periodFit: undefined,
      phase: undefined,
      startCycle: undefined
    }
  };
  if (climbs) {
    // it climbs, whatever the light of the look before; the others once over its whole length
    const endMs = region.endMs - region.startMs;
    automation.bri = [
      { t: 0, v: 100, bend: 0 },
      { t: endMs, v: 180, bend: 0 }
    ];
    if (!opens) {
      next.effect.periodFit = 1;
      next.effect.period = Math.max(1, Math.round(endMs / tempo[0].beatMs));
    }
    return next;
  }
  // an effect the app can't draw has no light to match
  const before = lightOfRegion.get(region) ?? meanLight(region, catalog, tempo);
  lightOfRegion.set(region, before);
  const factor = before > 0.005 ? before / Math.max(0.01, meanLight(next, catalog, tempo)) : 1;
  const scaled = (bri: number) => Math.round(Math.max(0, Math.min(255, bri * factor)));
  next.effect.bri = scaled(next.effect.bri ?? 255);
  if (automation.bri)
    automation.bri = automation.bri.map((k) => ({ ...k, v: scaled(k.v as number) }));
  return next;
}

/** A line on top reaching this little over a part's edge (ms) isn't cut there. */
const EDGE_MS = 100;

/** Looks lying on `base` in a color; white hits and flashes follow the music, not the look. */
const linesOn = (regions: Record<string, LedRegion>, base: LedRegion) =>
  Object.values(regions).filter(
    (r) =>
      r.layer &&
      !r.hidden &&
      hueOf(r.effect.col[0]).s >= 0.15 &&
      r.startMs < base.endMs - EDGE_MS &&
      r.endMs > base.startMs + EDGE_MS
  );

/** The layer a second effect over `base` can play on; null when white hits and others take them all. */
function layerOver(regions: Record<string, LedRegion>, base: LedRegion): number | null {
  const lines = new Set(linesOn(regions, base).map((r) => r.id));
  const others = Object.fromEntries(Object.entries(regions).filter(([id]) => !lines.has(id)));
  return freeLayer(others, { ...base, id: "second", layer: undefined }, 1);
}

/** Two effects together are about as bright as one: each gets this share of its light. */
const MIX_SHARE = 0.6;
const dimmed = (r: LedRegion): LedRegion => {
  const dim = (bri: number) => Math.round(bri * MIX_SHARE);
  const bri = r.automation?.bri?.map((k) => ({ ...k, v: dim(k.v as number) }));
  return {
    ...r,
    effect: { ...r.effect, bri: dim(r.effect.bri ?? 255) },
    automation: bri ? { ...r.automation, bri } : r.automation
  };
};

/**
 * The show with one version in the place of `base`. Another effect comes alone: a line on top was
 * made for the old look and hides it. With only other colors, the line gets them too. A line that
 * runs on into other parts is cut at this one's edges and goes on there as it was.
 */
export function versionOf(
  regions: Record<string, LedRegion>,
  base: LedRegion,
  v: Version,
  catalog: WledCatalog,
  tempo: Tempo,
  show: [Rgb, Rgb]
): Record<string, LedRegion> {
  if (!v.look && !v.colors) return regions;
  const colored = (r: LedRegion) => inColors(r, v.colors, show);
  const onBeat = (r: LedRegion): LedRegion => ({
    ...r,
    effect: { ...r.effect, startCycle: startOnBeat(r, catalog) }
  });
  const out = { ...regions };
  out[base.id] = v.look ? onBeat(colored(withLook(base, v.look, catalog, tempo))) : colored(base);
  for (const line of linesOn(regions, base)) {
    const before = line.startMs < base.startMs - EDGE_MS;
    const after = line.endMs > base.endMs + EDGE_MS;
    if (v.look || before || after)
      // its copies keep the look they have
      for (const r of Object.values(out))
        if (r.parentId === line.id) out[r.id] = { ...r, parentId: undefined };
    let inside = line;
    delete out[line.id];
    if (before) {
      const [left, rest] = splitRegion(inside, base.startMs, tempo, crypto.randomUUID());
      out[left.id] = left;
      inside = rest;
    }
    if (after) {
      const [rest, right] = splitRegion(inside, base.endMs, tempo, crypto.randomUUID());
      out[right.id] = right;
      inside = rest;
    }
    if (!v.look) out[inside.id] = colored(inside);
  }
  const layer = v.second ? layerOver(regions, base) : null;
  if (v.second && layer !== null) {
    out[base.id] = dimmed(out[base.id]);
    const top = withLook(base, v.second, catalog, tempo);
    const id = crypto.randomUUID();
    const turned = inColors(top, v.colors === SWAPPED ? SONG : SWAPPED, show);
    out[id] = dimmed({ ...onBeat(turned), id, parentId: undefined, layer });
  }
  return out;
}

/** The show with the picked versions in it, for every region that plays a picked part's look. */
export function withPicks(
  regions: Record<string, LedRegion>,
  parts: Part[],
  picks: Record<string, string | undefined>,
  catalog: WledCatalog,
  tempo: Tempo,
  show: [Rgb, Rgb]
): Record<string, LedRegion> {
  let changed = regions;
  for (const part of parts) {
    const version = part.versions.find((v) => v.key === picks[part.base.id]);
    if (!version) continue;
    for (const id of part.ids)
      if (changed[id]) changed = versionOf(changed, changed[id], version, catalog, tempo, show);
  }
  const out = { ...changed };
  for (const [id, r] of Object.entries(changed)) {
    const { parentId } = r;
    if (!parentId || r === regions[id]) continue;
    // a linked copy follows its original; when that stays as it is, the copy gets a look of its own
    const follows = changed[parentId] && changed[parentId] !== regions[parentId];
    out[id] = follows ? regions[id] : { ...r, parentId: undefined };
  }
  return out;
}
