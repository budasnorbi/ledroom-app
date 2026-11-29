import { PHASES, type Phase } from "@backend/nest/features/set-builder/set-builder.schemas";
import type { CSSProperties } from "react";
import { ToggleGroupItem } from "../ui/toggle-group";
import { PHASE_STYLE } from "./TrackBits";

/**
 * The Warmup / Building / Peak / Hard chips of a phase ToggleGroup, each pressed
 * one in its phase colour.
 */
export const phaseItems = (title: (label: string) => string) =>
  PHASES.map((p: Phase) => (
    <ToggleGroupItem
      key={p}
      value={p}
      aria-label={PHASE_STYLE[p].label}
      title={title(PHASE_STYLE[p].label)}
      style={{ "--phase": PHASE_STYLE[p].color } as CSSProperties}
      className="data-[state=on]:border-(--phase) data-[state=on]:bg-(--phase) data-[state=on]:text-white data-[state=on]:hover:bg-(--phase)/90"
    >
      <span className="size-2 rounded-full bg-(--phase) in-data-[state=on]:bg-white" aria-hidden />
      {PHASE_STYLE[p].label}
    </ToggleGroupItem>
  ));
