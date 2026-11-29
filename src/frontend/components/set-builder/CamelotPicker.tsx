import {
  COMPATIBLE_MOVES,
  compatibleKeys,
  ENERGY_MOVES,
  energyMoveKeys,
  relatedKeys
} from "@backend/nest/features/set-builder/camelot";
import { FC, useId } from "react";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { camelotColor } from "./TrackBits";

const SIZE = 220;
const C = SIZE / 2;
/** Ring radii: B (major) outside, A (minor) inside, a hole in the middle. */
const RINGS = { B: [68, 106], A: [34, 68] } as const;

const polar = (r: number, deg: number) => {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [C + r * Math.cos(rad), C + r * Math.sin(rad)] as const;
};

/** An annulus sector from `a0` to `a1` degrees (0 = top, clockwise). */
const sector = (r0: number, r1: number, a0: number, a1: number) => {
  const [x0, y0] = polar(r1, a0);
  const [x1, y1] = polar(r1, a1);
  const [x2, y2] = polar(r0, a1);
  const [x3, y3] = polar(r0, a0);
  return `M ${x0} ${y0} A ${r1} ${r1} 0 0 1 ${x1} ${y1} L ${x2} ${y2} A ${r0} ${r0} 0 0 0 ${x3} ${y3} Z`;
};

/**
 * The keys a pick stands for: the picked ones, plus when asked their mixable
 * neighbours (±1, relative) and the keys an energy move away (±2, ±7, diagonal).
 */
export const expandKeys = (picked: string[], compatible: boolean, energy = false): Set<string> =>
  new Set([
    ...picked,
    ...(compatible ? picked.flatMap(compatibleKeys) : []),
    ...(energy ? picked.flatMap(energyMoveKeys) : [])
  ]);

/** How a key is reached from the picked ones ("+2 boost from 8A"), for its tooltip. */
function movesTo(picked: string[], code: string, compatible: boolean, energy: boolean): string[] {
  const allowed = [...(compatible ? COMPATIBLE_MOVES : []), ...(energy ? ENERGY_MOVES : [])];
  return picked.flatMap((from) =>
    relatedKeys(from)
      .filter((k) => k.key === code && k.key !== from && allowed.includes(k.relation.move))
      .map((k) => `${k.relation.label.split(" ").slice(1).join(" ")} from ${from}`)
  );
}

/**
 * The Camelot wheel to pick keys from: 12 at the top like a clock, majors (B)
 * outside, minors (A) inside. Click a key to pick or drop it; "compatible" also
 * lights the keys that mix with the picked ones (±1, relative), "energy moves"
 * the ones a bigger jump away (+2 boost, ±7 semitone, −2, diagonal), outlined.
 */
export const CamelotPicker: FC<{
  picked: string[];
  onChange: (picked: string[]) => void;
  compatible: boolean;
  onCompatibleChange: (compatible: boolean) => void;
  energy: boolean;
  onEnergyChange: (energy: boolean) => void;
  /** How many tracks are in each key (shown on hover). */
  counts?: Map<string, number>;
  /** A key to offer as a one-click pick, e.g. the set's last track. */
  suggest?: { label: string; camelot: string } | null;
}> = ({
  picked,
  onChange,
  compatible,
  onCompatibleChange,
  energy,
  onEnergyChange,
  counts,
  suggest
}) => {
  const lit = expandKeys(picked, compatible, energy);
  const mixable = expandKeys(picked, compatible);
  const compatibleId = useId();
  const energyId = useId();
  const toggle = (code: string) =>
    onChange(picked.includes(code) ? picked.filter((k) => k !== code) : [...picked, code]);

  return (
    <div className="flex items-center gap-3">
      <svg
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="group"
        aria-label="Camelot wheel"
        className="shrink-0"
      >
        {(["B", "A"] as const).map((letter) =>
          Array.from({ length: 12 }, (_, i) => {
            const num = i === 0 ? 12 : i;
            const code = `${num}${letter}`;
            const [r0, r1] = RINGS[letter];
            const a = i * 30;
            const isPicked = picked.includes(code);
            const isLit = lit.has(code);
            // reached only by an energy move: lit fainter, with a dashed outline
            const isEnergy = isLit && !mixable.has(code);
            const moves = isLit && !isPicked ? movesTo(picked, code, compatible, energy) : [];
            const [tx, ty] = polar((r0 + r1) / 2, a);
            const count = counts?.get(code) ?? 0;
            return (
              <g
                key={code}
                role="checkbox"
                aria-checked={isPicked}
                aria-label={code}
                tabIndex={0}
                onClick={() => toggle(code)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggle(code);
                  }
                }}
                className="cursor-pointer outline-none focus-visible:[&>path]:stroke-[var(--ring)]"
              >
                <title>
                  {`${code} — ${count} track${count === 1 ? "" : "s"}` +
                    (moves.length ? `\n${moves.join("\n")}` : "")}
                </title>
                <path
                  d={sector(r0, r1, a - 15, a + 15)}
                  fill={camelotColor(code)}
                  fillOpacity={isPicked ? 1 : isEnergy ? 0.38 : isLit ? 0.6 : 0.16}
                  stroke={
                    isPicked ? "var(--foreground)" : isEnergy ? "var(--foreground)" : "var(--card)"
                  }
                  strokeOpacity={isEnergy ? 0.7 : 1}
                  strokeDasharray={isEnergy ? "3 2" : undefined}
                  strokeWidth={isPicked ? 2 : isEnergy ? 1.25 : 1}
                  data-move={
                    isPicked ? "picked" : isEnergy ? "energy" : isLit ? "compatible" : undefined
                  }
                />
                <text
                  x={tx}
                  y={ty + 3.5}
                  textAnchor="middle"
                  fontSize={letter === "B" ? 11 : 10}
                  fontWeight={isPicked || isLit ? 700 : 500}
                  fill={isPicked || isLit ? "#fff" : "var(--muted-foreground)"}
                  pointerEvents="none"
                >
                  {code}
                </text>
              </g>
            );
          })
        )}
        <text x={C} y={C + 4} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
          {picked.length ? `${lit.size} keys` : "any key"}
        </text>
      </svg>
      <div className="flex flex-col gap-2 text-xs">
        <div className="flex items-center gap-2">
          <Checkbox
            id={compatibleId}
            checked={compatible}
            onCheckedChange={(checked) => onCompatibleChange(checked === true)}
          />
          <label
            htmlFor={compatibleId}
            className="cursor-pointer select-none"
            title="Keys that mix without a clash: ±1 and the relative major / minor"
          >
            + compatible keys
          </label>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id={energyId}
            checked={energy}
            onCheckedChange={(checked) => onEnergyChange(checked === true)}
          />
          <label
            htmlFor={energyId}
            className="cursor-pointer select-none"
            title="Bigger harmonic jumps: +2 boost and +7 (a semitone up) lift the energy, −2 and −7 drop it, and the diagonal (8A→9B)"
          >
            + energy moves <span className="text-muted-foreground">(±2, ±7, diagonal)</span>
          </label>
        </div>
        {suggest && (
          <Button
            variant="outline"
            size="xs"
            className="justify-start"
            onClick={() => onChange([suggest.camelot])}
            title={`Pick ${suggest.camelot}`}
          >
            {suggest.label}: {suggest.camelot}
          </Button>
        )}
        <Button
          variant="outline"
          size="xs"
          className="justify-start"
          disabled={!picked.length}
          onClick={() => onChange([])}
        >
          Any key
        </Button>
        <span className="text-muted-foreground">
          {picked.length ? `Picked: ${picked.join(", ")}` : "Click keys to filter"}
        </span>
      </div>
    </div>
  );
};
