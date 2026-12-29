import { randomUUID } from "crypto";
import { NO_GRID, resolveRegions } from "../../src/backend/nest/features/led/region-links";
import type { Region } from "../../src/backend/nest/features/led/led.types";
import type { Tempo } from "../../src/backend/nest/features/led/tempo";
import { splitRegion } from "../../src/frontend/utils/region-split";

/** A line reaching this little into a part (ms) doesn't play over it. */
const EDGE_MS = 100;

type Span = [startMs: number, endMs: number];

/** Regions with the same one look alike: parts that sound alike get it, and are changed together. */
const lookOf = (r: Region) => `${r.label}|${r.effect.fxName}|${r.effect.col.join()}`;

/** Spans in order, those next to each other as one. */
function joined(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && span[0] - last[1] < EDGE_MS) last[1] = Math.max(last[1], span[1]);
    else out.push([...span]);
  }
  return out;
}

const over = (regions: Region[], [from, to]: Span) =>
  regions.filter((r) => r.startMs < to - EDGE_MS && r.endMs > from + EDGE_MS);

/**
 * The stretches of the song the DJ worked on: where a base region or what lies over it is not as it
 * was generated, or is a look they picked again in Versions (`liked`). Neighbours are one stretch.
 * `form` makes regions comparable.
 */
export function djSpans(
  generated: Region[],
  now: Region[],
  liked: ReadonlySet<string>,
  form: (regions: unknown[]) => string
): Span[] {
  // by what plays, not by which region: cutting a line gives its halves new ids
  const during = (all: Region[], span: Span) =>
    form(over(all, span).map((r) => ({ ...r, id: 0, parentId: 0, groupId: 0 })));
  const likedLooks = new Set(now.filter((r) => liked.has(r.id)).map(lookOf));
  // the generated ones too: where the DJ took one out, it stays dark
  let bases = [...now, ...generated].filter((r) => !r.layer);
  // on a plain-color arrangement a moved edge is no look to keep: only the effects put on it are
  if (generated.length && generated.every((r) => r.effect.fx === 0))
    bases = bases.filter((r) => r.effect.fx !== 0);
  const touched = bases.filter((r) => {
    const span: Span = [r.startMs, r.endMs];
    return likedLooks.has(lookOf(r)) || during(generated, span) !== during(now, span);
  });
  return joined(touched.map((r): Span => [r.startMs, r.endMs]));
}

/** All of the song but the base regions the DJ marked as off (`marked`) and those that look like them. */
export function unmarkedSpans(now: Region[], marked: ReadonlySet<string>): Span[] {
  const bases = now.filter((r) => !r.layer);
  const off = new Set(bases.filter((r) => marked.has(r.id)).map(lookOf));
  const spans = joined(
    bases.filter((r) => off.has(lookOf(r))).map((r): Span => [r.startMs, r.endMs])
  );
  const starts = [-Infinity, ...spans.map((s) => s[1])];
  return starts
    .map((from, i): Span => [from, spans[i]?.[0] ?? Infinity])
    .filter(([from, to]) => over(now, [from, to]).length);
}

/** `r` between two song times, playing there as it did; itself when it lies within them. */
function clip(r: Region, [from, to]: Span, tempo: Tempo | null): Region {
  let part = r;
  if (part.startMs < from) part = splitRegion(part, from, tempo, randomUUID())[1];
  if (part.endMs > to) part = splitRegion(part, to, tempo, "")[0];
  return part;
}

/**
 * The new show with the DJ's stretches as they were: `kept` from the show before, `fresh` from the new
 * one in between, each with the index it had there. `tempo` null: a look cut in its middle may start its
 * move anew.
 */
export function keepSpans(
  before: Region[],
  next: Region[],
  spans: Span[],
  tempo: Tempo | null
): { kept: { region: Region; from: number }[]; fresh: { region: Region; from: number }[] } {
  const starts = [-Infinity, ...spans.map((s) => s[1])];
  const gaps = starts.map((from, i): Span => [from, spans[i]?.[0] ?? Infinity]);
  const cutTo = (all: Region[], within: Span[]) => {
    const parts = all.flatMap((r, from) =>
      within
        .filter((span) => over([r], span).length)
        .map((span, i) => {
          const region = clip(r, span, tempo);
          return { region: i ? { ...region, id: randomUUID() } : region, from };
        })
    );
    // a copy whose original isn't there whole any more has a look of its own
    const whole = new Set(parts.filter((p) => all.includes(p.region)).map((p) => p.region.id));
    return parts.map(({ region, from }) =>
      region.parentId && !whole.has(region.parentId)
        ? { region: { ...region, parentId: undefined }, from }
        : { region, from }
    );
  };
  return { kept: cutTo(before, spans), fresh: cutTo(next, gaps) };
}

/** Regions as they play: the copies with their original's look. */
export const played = (regions: readonly unknown[]) =>
  resolveRegions(regions as Region[], NO_GRID).regions;
