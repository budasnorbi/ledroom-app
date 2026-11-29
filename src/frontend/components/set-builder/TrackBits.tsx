import type { LibraryTrack, Phase } from "@backend/nest/features/set-builder/set-builder.schemas";
import { LucideGripVertical, LucideMusic } from "lucide-react";
import { FC, ReactNode } from "react";
import { cn } from "../../utils/cn";

export const PHASE_STYLE: Record<Phase, { label: string; color: string }> = {
  warmup: { label: "Warmup", color: "#16a34a" },
  building: { label: "Building", color: "#d97706" },
  peak: { label: "Peak", color: "#e11d48" },
  hard: { label: "Hard", color: "#7c3aed" }
};

/** Colour of a Camelot key: around the wheel, minor (A) a little darker than major (B). */
export const camelotColor = (camelot: string | null): string => {
  const m = camelot ? /^(\d+)([AB])$/.exec(camelot) : null;
  if (!m) return "var(--muted-foreground)";
  const hue = ((Number(m[1]) - 1) * 30 + 150) % 360;
  return `hsl(${hue} 70% ${m[2] === "A" ? 42 : 52}%)`;
};

export const fmtBpm = (bpm: number | null) => (bpm === null ? "—" : bpm.toFixed(bpm % 1 ? 1 : 0));

export const fmtLength = (s: number | null) => {
  if (s === null) return "";
  const whole = Math.round(s); // rounded first: 119.6 s is 2:00, not 1:60
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

export const KeyBadge: FC<{ camelot: string | null }> = ({ camelot }) => (
  <span
    className="inline-flex justify-center w-9 rounded px-1 text-xs font-semibold tabular-nums text-white"
    style={{ background: camelotColor(camelot) }}
    title="Key (Camelot)"
  >
    {camelot ?? "?"}
  </span>
);

export const EnergyBadge: FC<{ energy: number | null }> = ({ energy }) => (
  <span
    className="inline-flex items-center gap-1 w-10 text-xs tabular-nums"
    title="Energy (Mixed In Key)"
  >
    <span className="relative h-2.5 w-2 rounded-sm bg-muted overflow-hidden">
      <span
        className="absolute inset-x-0 bottom-0 bg-primary"
        style={{ height: `${((energy ?? 0) / 10) * 100}%` }}
      />
    </span>
    {energy ?? "?"}
  </span>
);

export const PhaseBadges: FC<{ phases: Phase[] }> = ({ phases }) => (
  <span className="inline-flex gap-0.5">
    {phases.map((p) => (
      <span
        key={p}
        title={PHASE_STYLE[p].label}
        className="inline-block size-2 rounded-full"
        style={{ background: PHASE_STYLE[p].color }}
      />
    ))}
  </span>
);

/**
 * Grab handle that drags the files out of the app as real files: drop them on a
 * rekordbox playlist (or in Explorer). The OS drag starts in the main process.
 */
export const DragOut: FC<{
  paths: string[];
  title?: string;
  children?: ReactNode;
  className?: string;
}> = ({ paths, title = "Drag to rekordbox", children, className }) => (
  <span
    draggable
    title={title}
    aria-label={title}
    onDragStart={(e) => {
      e.preventDefault();
      e.stopPropagation();
      window.electron.startFileDrag(paths);
    }}
    className={cn(
      "inline-flex items-center gap-1 cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground",
      className
    )}
  >
    {children ?? <LucideGripVertical className="size-4" />}
  </span>
);

export const Cover: FC<{ src: string | null; className?: string }> = ({ src, className }) =>
  src ? (
    <img
      src={src}
      alt=""
      className={cn("rounded object-cover shrink-0 bg-muted", className)}
      loading="lazy"
      decoding="async"
      draggable={false}
    />
  ) : (
    <span className={cn("rounded shrink-0 bg-muted grid place-items-center", className)}>
      <LucideMusic className="size-3.5 text-muted-foreground" />
    </span>
  );

/** One track line: artwork, title / artist, BPM, key, energy, phase dots, plus actions. */
export const TrackLine: FC<{
  track: LibraryTrack;
  selected?: boolean;
  onSelect?: () => void;
  onActivate?: () => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  extra?: ReactNode;
  className?: string;
  /** Place in a virtualized list (1-based) and its length, for screen readers. */
  posInSet?: number;
  setSize?: number;
  /** DOM id of the row (its list's aria-activedescendant points at it). */
  id?: string;
}> = ({
  id,
  track,
  selected,
  onSelect,
  onActivate,
  leading,
  trailing,
  extra,
  className,
  posInSet,
  setSize
}) => (
  <div
    id={id}
    role="option"
    aria-selected={!!selected}
    aria-posinset={posInSet}
    aria-setsize={setSize}
    onClick={onSelect}
    onDoubleClick={onActivate}
    className={cn(
      "group flex items-center gap-2 px-2 py-1 rounded-md cursor-default select-none",
      selected ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
      className
    )}
  >
    {leading}
    <DragOut paths={[track.filePath]} />
    <Cover src={track.imageUrl} className="size-8" />
    <div className="flex flex-col min-w-0 flex-1">
      <span className="text-sm truncate">{track.title}</span>
      <span className="text-xs truncate text-muted-foreground">
        {[track.artist, track.genre].filter(Boolean).join(" · ")}
      </span>
      {extra}
    </div>
    <PhaseBadges phases={track.phases} />
    <span className="w-11 text-right text-xs tabular-nums" title="BPM">
      {fmtBpm(track.bpm)}
    </span>
    <KeyBadge camelot={track.camelot} />
    <EnergyBadge energy={track.energy} />
    {trailing}
  </div>
);
