import { keyRelation, parseKey, POWER_MOVES } from "./camelot";
import {
  PHASES,
  type LibraryTrack,
  type Phase,
  type Reason,
  type Recommendation,
  type RecommendOptions
} from "./set-builder.schemas";

const PHASE_LABEL: Record<Phase, string> = {
  warmup: "Warmup",
  building: "Building",
  peak: "Peak",
  hard: "Hard"
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Tempo difference (%) of a candidate to the target, the closest of normal, half
 * and double time (a 70 BPM dubstep track mixes into 140).
 */
export function bpmDistance(target: number, bpm: number): { pct: number; factor: 1 | 0.5 | 2 } {
  let best = { pct: Infinity, factor: 1 as 1 | 0.5 | 2 };
  for (const factor of [1, 2, 0.5] as const) {
    const pct = (Math.abs(bpm * factor - target) / target) * 100;
    if (pct < best.pct - 1e-9) best = { pct, factor };
  }
  return best;
}

const fmtBpm = (bpm: number) => (Math.round(bpm * 10) / 10).toString();

/** Where in the night's flow a track sits (its highest phase), -1 when in none. */
const phaseIndex = (t: LibraryTrack) =>
  t.phases.length ? Math.max(...t.phases.map((p) => PHASES.indexOf(p))) : -1;

interface Targets {
  bpm: number | null;
  energy: number | null;
  /** The candidate's energy must be above (1) / below (-1) the last track's. */
  energyDirection: 1 | -1 | 0;
  bpmTolerancePct: number;
  weights: { bpm: number; key: number; energy: number; phase: number };
  /** Criteria the scenario switches on even when the toggle is off. */
  forced: { bpm: boolean; key: boolean; energy: boolean };
}

function targetsFor(last: LibraryTrack, o: RecommendOptions): Targets {
  const baseEnergy = o.targetEnergy ?? last.energy;
  const t: Targets = {
    bpm: last.bpm,
    energy: baseEnergy,
    energyDirection: 0,
    bpmTolerancePct: o.bpmTolerancePct,
    weights: { bpm: 1, key: 1.2, energy: 1, phase: 0.3 },
    forced: { bpm: false, key: false, energy: false }
  };
  switch (o.scenario) {
    case "surprise-hard":
      // a different world on purpose: energy matters, key and tempo only a little
      t.energy =
        last.energy !== null ? clamp(Math.max(baseEnergy ?? 0, last.energy + 2), 1, 10) : 9;
      t.energyDirection = last.energy !== null ? 1 : 0;
      t.bpmTolerancePct = Math.max(o.bpmTolerancePct * 2, 8);
      t.weights = { bpm: 0.4, key: 0.3, energy: 1.5, phase: 0 };
      t.forced.energy = true;
      break;
    case "energy-up":
      t.energy =
        last.energy !== null
          ? clamp(Math.max(baseEnergy ?? 0, last.energy + 1), 1, 10)
          : baseEnergy;
      t.energyDirection = 1;
      t.weights.energy = 1.5;
      t.forced.energy = true;
      break;
    case "energy-down":
      t.energy =
        last.energy !== null
          ? clamp(Math.min(baseEnergy ?? 10, last.energy - 1), 1, 10)
          : baseEnergy;
      t.energyDirection = -1;
      t.weights.energy = 1.5;
      t.forced.energy = true;
      break;
    case "key-jump":
      t.weights.key = 1.5;
      t.forced.key = true;
      break;
    case "bpm-ramp":
      if (last.bpm !== null && o.rampTargetBpm !== null) {
        t.bpm = last.bpm + clamp(o.rampTargetBpm - last.bpm, -o.rampStepBpm, o.rampStepBpm);
      }
      t.weights.bpm = 1.5;
      t.forced.bpm = true;
      break;
  }
  return t;
}

/** Weights of how well a candidate leads into the following track (an insert mid-set). */
const NEXT_WEIGHTS = { key: 0.6, bpm: 0.4 };

/**
 * Candidates for the track after `last`, best first. Each switched-on criterion
 * (BPM, key, energy) both filters out what can't follow and scores the rest; the
 * scenario reshapes the targets (a surprise jump to the Hard playlist, an energy
 * lift, a harmonic power move, a tempo ramp). With `next` (a track inserted into
 * the middle of the set) how well a candidate leads into it counts as well, as a
 * preference only: it filters nothing out. Pure: the library comes in.
 */
export function recommend(
  last: LibraryTrack | null,
  library: LibraryTrack[],
  o: RecommendOptions,
  next: LibraryTrack | null = null
): Recommendation[] {
  if (!last) return [];
  const t = targetsFor(last, o);
  const use = {
    bpm: (o.criteria.bpm || t.forced.bpm) && t.bpm !== null,
    key: o.criteria.key || t.forced.key,
    energy: (o.criteria.energy || t.forced.energy) && t.energy !== null
  };
  const exclude = new Set(o.excludeIds);
  exclude.add(last.id);
  if (next) exclude.add(next.id);
  const lastKey = parseKey(last.camelot ?? last.key);
  const lastPhase = phaseIndex(last);
  const nextKey = next ? parseKey(next.camelot ?? next.key) : null;

  const out: Recommendation[] = [];
  for (const c of library) {
    if (exclude.has(c.id)) continue;
    if (o.scenario === "surprise-hard") {
      if (!c.phases.includes("hard")) continue;
    } else if (o.phases.length && !c.phases.some((p) => o.phases.includes(p))) continue;

    const reasons: Reason[] = [];
    let sum = 0;
    let weight = 0;
    const add = (w: number, score: number) => {
      sum += w * score;
      weight += w;
    };

    if (use.bpm && t.bpm !== null) {
      if (c.bpm === null) continue;
      const { pct, factor } = bpmDistance(t.bpm, c.bpm);
      if (pct > t.bpmTolerancePct) continue;
      const note =
        (factor === 2 ? " (½×)" : factor === 0.5 ? " (2×)" : "") +
        (t.bpm !== last.bpm ? ` (target ${fmtBpm(t.bpm)})` : "");
      reasons.push({
        kind: "bpm",
        label: `${fmtBpm(last.bpm!)}→${fmtBpm(c.bpm)} BPM${note}`,
        good: pct <= o.bpmTolerancePct
      });
      add(t.weights.bpm, 1 - pct / t.bpmTolerancePct);
    }

    if (use.key) {
      const key = parseKey(c.camelot ?? c.key);
      if (!lastKey || !key) {
        reasons.push({ kind: "key", label: "key unknown", good: false });
        add(t.weights.key, 0.2);
      } else {
        const rel = keyRelation(lastKey, key);
        let score = rel.score;
        if (o.scenario === "key-jump") {
          const power = POWER_MOVES[rel.move];
          if (power === undefined) continue;
          score = power;
        } else if (o.scenario !== "surprise-hard" && rel.move === "clash") {
          continue;
        }
        reasons.push({ kind: "key", label: rel.label, good: score >= 0.5 });
        add(t.weights.key, score);
      }
    }

    if (use.energy && t.energy !== null) {
      if (c.energy === null) {
        reasons.push({ kind: "energy", label: "energy unknown", good: false });
        add(t.weights.energy, 0.3);
      } else {
        if (last.energy !== null) {
          if (t.energyDirection === 1 && c.energy <= last.energy) continue;
          if (t.energyDirection === -1 && c.energy >= last.energy) continue;
        }
        const diff = c.energy - t.energy;
        const from = last.energy ?? "?";
        reasons.push({
          kind: "energy",
          label: `E${from}→E${c.energy}${o.targetEnergy !== null ? ` (target ${t.energy})` : ""}`,
          good: Math.abs(diff) <= 1
        });
        add(t.weights.energy, Math.max(0, 1 - Math.abs(diff) / 3));
      }
    }

    // the night's flow: staying in the phase or moving one on reads as natural
    const cPhase = phaseIndex(c);
    if (o.scenario === "surprise-hard") {
      reasons.push({ kind: "phase", label: "Hard surprise", good: true });
    } else if (cPhase >= 0 && t.weights.phase > 0) {
      const step = lastPhase >= 0 ? cPhase - lastPhase : 0;
      const score = step === 0 || step === 1 ? 1 : step === -1 ? 0.5 : 0.1;
      reasons.push({
        kind: "phase",
        label: PHASE_LABEL[PHASES[cPhase]],
        good: score >= 0.5
      });
      add(t.weights.phase, score);
    }

    // inserted mid-set: it has to hand over to the track after it too
    if (next) {
      const parts: string[] = [];
      let fits = true;
      const key = use.key && nextKey ? parseKey(c.camelot ?? c.key) : null;
      if (key && nextKey) {
        const rel = keyRelation(key, nextKey);
        parts.push(rel.label);
        add(NEXT_WEIGHTS.key, rel.score);
        if (rel.score < 0.5) fits = false;
      }
      if (use.bpm && next.bpm !== null && c.bpm !== null) {
        const { pct } = bpmDistance(next.bpm, c.bpm);
        parts.push(`${fmtBpm(c.bpm)}→${fmtBpm(next.bpm)} BPM`);
        add(NEXT_WEIGHTS.bpm, Math.max(0, 1 - pct / (o.bpmTolerancePct * 2)));
        if (pct > o.bpmTolerancePct) fits = false;
      }
      if (parts.length)
        reasons.push({ kind: "next", label: `then ${parts.join(", ")}`, good: fits });
    }

    out.push({ track: c, score: weight > 0 ? sum / weight : 0.5, reasons });
  }

  out.sort((a, b) => b.score - a.score || (a.track.title ?? "").localeCompare(b.track.title ?? ""));
  return out.slice(0, o.limit);
}
