import type { DeckState } from "./deck-reader.service";

/** Sum of the three EQ knobs at their centers (0.5 each): full brightness. */
const EQ_CENTER_SUM = 1.5;
/** A stem's level as recorded. */
export const STEM_UNITY = 128 / 255;
/** CFX knob positions this close to the center (of -1..1) leave the lights alone. */
const CFX_DEAD_ZONE = 0.03;

/**
 * How bright a deck's lights are, 0..1, from its channel fader, EQ, stems and Color FX: the
 * fader times the sum of the LOW, MID and HIGH knobs over their sum at the
 * centers. Fader up and all knobs at the center is full brightness; cutting a
 * knob dims the lights, boosting one makes up for cutting another but never
 * goes past full. The four stem levels count the same way. The CFX knob dims to black both ways from its center. An unknown knob counts as centered, an unknown fader as up.
 */
export function deckLevel(
  deck: Pick<DeckState, "fader" | "low" | "mid" | "high" | "cfx" | "stems">
): number {
  const unit = (v: number, unknown: number) =>
    Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : unknown;
  const eq = unit(deck.low, 0.5) + unit(deck.mid, 0.5) + unit(deck.high, 0.5);
  const stems = deck.stems?.reduce((sum, v) => sum + unit(v, STEM_UNITY) / STEM_UNITY / 4, 0) ?? 1;
  const turned = unit(Math.abs(deck.cfx), 0);
  const cfx = turned > CFX_DEAD_ZONE ? 1 - turned : 1;
  return unit(deck.fader, 1) * Math.min(1, eq / EQ_CENTER_SUM) * Math.min(1, stems) * cfx;
}
