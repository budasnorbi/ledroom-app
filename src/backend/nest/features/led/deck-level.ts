import type { DeckState } from "./deck-reader.service";

/** Sum of the three EQ knobs at their centers (0.5 each): full brightness. */
const EQ_CENTER_SUM = 1.5;

/**
 * How bright a deck's lights are, 0..1, from its channel fader and its EQ: the
 * fader times the sum of the LOW, MID and HIGH knobs over their sum at the
 * centers. Fader up and all knobs at the center is full brightness; cutting a
 * knob dims the lights, boosting one makes up for cutting another but never
 * goes past full. An unknown knob counts as centered, an unknown fader as up.
 */
export function deckLevel(deck: Pick<DeckState, "fader" | "low" | "mid" | "high">): number {
  const unit = (v: number, unknown: number) =>
    Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : unknown;
  const eq = unit(deck.low, 0.5) + unit(deck.mid, 0.5) + unit(deck.high, 0.5);
  return unit(deck.fader, 1) * Math.min(1, eq / EQ_CENTER_SUM);
}
