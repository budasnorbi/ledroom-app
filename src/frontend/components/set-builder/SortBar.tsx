import { LucideArrowDown, LucideArrowUp } from "lucide-react";
import { FC } from "react";
import { cn } from "../../utils/cn";
import { nextSort, type SortBy, type TrackSort } from "../../utils/track-sort";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

const COLUMNS: { by: Exclude<SortBy, "default">; label: string }[] = [
  { by: "bpm", label: "BPM" },
  { by: "key", label: "Key" },
  { by: "energy", label: "Energy" }
];

/**
 * Sort buttons for a track list. Click: ascending, again: descending, a third
 * time: back to the list's own order (`defaultLabel`, e.g. best match first).
 */
export const SortBar: FC<{
  sort: TrackSort;
  onChange: (sort: TrackSort) => void;
  defaultLabel: string;
  className?: string;
}> = ({ sort, onChange, defaultLabel, className }) => {
  const Arrow = sort.desc ? LucideArrowDown : LucideArrowUp;
  return (
    <div className={cn("flex items-center gap-1 text-xs text-muted-foreground", className)}>
      <span>Sort</span>
      <ToggleGroup
        type="single"
        size="xs"
        aria-label="Sort"
        className="gap-0.5"
        value={sort.by}
        // clicking the pressed column empties the group: that column's next step
        onValueChange={(by) => onChange(nextSort(sort, (by || sort.by) as SortBy))}
      >
        {[{ by: "default" as const, label: defaultLabel }, ...COLUMNS].map(({ by, label }) => {
          const active = sort.by === by;
          return (
            <ToggleGroupItem
              key={by}
              value={by}
              aria-label={label}
              title={
                by === "default"
                  ? `Back to ${defaultLabel.toLowerCase()} order`
                  : active
                    ? sort.desc
                      ? `Sorted by ${label}, highest first (click: back to ${defaultLabel.toLowerCase()})`
                      : `Sorted by ${label}, lowest first (click: highest first)`
                    : `Sort by ${label}`
              }
            >
              {label}
              {active && by !== "default" && <Arrow className="size-3" aria-hidden />}
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
    </div>
  );
};
