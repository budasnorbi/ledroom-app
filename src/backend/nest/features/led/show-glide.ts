import { glideBlock, holdBlock, ShowFrame, sameGlide } from "./wled.stream";

/** Shortest piece of a curve (ms): the strip draws a frame about this often. */
const MIN_PIECE_MS = 8;
/** Shortest piece while the clock's speed follows a curve, and how often that is checked (ms). */
const CLOCK_PIECE_MS = 40;
/** Where a piece is compared with its curve, the middle first: it is off most there. */
const EIGHTHS = [4, 2, 6, 1, 3, 5, 7].map((n) => n / 8);
/** A curve's value just before a hard step or the region's end is read this long before it (ms). */
const BEFORE_MS = 1;

/**
 * Keyframes for one region's stretch `from`..`to` (song ms) such that the strip,
 * gliding in straight lines between them, shows what `at` gives at any moment to
 * within the smallest step of each value. `at(t)` is the segment block at song time
 * t; `cuts` are the curve points inside the stretch. `dense`: the clock's speed
 * follows a curve, so every CLOCK_PIECE_MS is checked instead of a few points per piece
 * (between two points the other curves bend one way only). In steps, see buildShowSteps().
 */
export function* glideFrames(
  from: number,
  to: number,
  cuts: number[],
  at: (t: number) => Buffer,
  dense: boolean
): Generator<void, ShowFrame[]> {
  const frames: ShowFrame[] = [];
  const times = [from, ...[...new Set(cuts)].filter((t) => t > from && t < to), to].sort(
    (a, b) => a - b
  );
  const checks = (a: number, b: number) => {
    if (!dense) return EIGHTHS.map((u) => a + (b - a) * u);
    const list: number[] = [];
    for (let t = a + CLOCK_PIECE_MS; t < b; t += CLOCK_PIECE_MS) list.push(t);
    return list;
  };
  /** Frames of the piece a..b, whose last one glides (true) or holds up to b. */
  function* fit(a: number, b: number, end: Buffer): Generator<void, boolean> {
    yield;
    const start = at(a);
    const inner = checks(a, b);
    const holds = (block: Buffer, since: number) =>
      sameGlide(holdBlock(block, b - since), end) &&
      inner.every((t) => sameGlide(holdBlock(block, t - since), at(t)));
    const last = frames[frames.length - 1];
    // the frame before holds through this piece too: nothing new to tell
    if (last && !last.glides && sameGlide(holdBlock(last.block, a - last.ms), start))
      if (holds(last.block, last.ms)) return false;
    if (holds(start, a)) {
      frames.push({ ms: a, block: start });
      return false;
    }
    const straight = inner.every((t) =>
      sameGlide(glideBlock(start, end, (t - a) / (b - a), t - a), at(t))
    );
    if (straight || b - a <= (dense ? CLOCK_PIECE_MS : MIN_PIECE_MS)) {
      frames.push({ ms: a, block: start, glides: true });
      return true;
    }
    const mid = (a + b) / 2;
    yield* fit(a, mid, at(mid));
    return yield* fit(mid, b, end);
  }
  for (let i = 0; i + 1 < times.length; i++) {
    const a = times[i];
    const b = times[i + 1];
    const before = b - BEFORE_MS;
    if (before <= a) {
      frames.push({ ms: a, block: at(a) });
      continue;
    }
    const end = at(before);
    // the curve runs through b (no step there, and the region goes on): glide right up to it
    if (b < to && sameGlide(end, at(b), true)) yield* fit(a, b, at(b));
    else if (yield* fit(a, before, end)) frames.push({ ms: before, block: end });
  }
  return frames;
}
