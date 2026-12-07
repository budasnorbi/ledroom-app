import type { FeedGroup, Rating } from "@backend/nest/features/remix-digest/digest.schemas";
import { useRef, useState } from "react";
import { fmt } from "../format";
import { TrackCard } from "./TrackCard";

interface Props {
  group: FeedGroup;
  /** Omit for unstored cards (tracklist matches): hides Like/Skip. */
  onRate?: (id: string, rating: Rating) => void;
  /** "I have this song already": shows a Remove button that hides every version of the song. */
  onRemove?: () => void;
}

const removeBtn = "shrink-0 text-xs font-medium text-muted-foreground hover:text-destructive";

/** One song: its best version as a full player, the other versions folded below. */
export function GroupCard({ group, onRate, onRemove }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const collapse = () => {
    setOpen(false);
    // Keep the group in view after the expanded list folds away.
    requestAnimationFrame(() => {
      const el = ref.current;
      const headerBottom =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--header-bottom")
        ) || 0;
      if (el && el.getBoundingClientRect().top < headerBottom)
        el.scrollIntoView({ block: "start" });
    });
  };
  const [top, ...rest] = group.items;
  if (!top) return null;
  if (rest.length === 0) {
    if (!onRemove)
      return <TrackCard key={top.id} item={top} onRate={onRate && ((r) => onRate(top.id, r))} />;
    return (
      <div className="space-y-2">
        <TrackCard key={top.id} item={top} onRate={onRate && ((r) => onRate(top.id, r))} />
        <div className="flex justify-end px-2">
          <button
            onClick={onRemove}
            className={removeBtn}
            title="I have this song already: hide all its versions, now and later"
          >
            ✕ Remove song
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={ref}
      className="space-y-2 rounded-2xl border border-border bg-card p-2"
      style={{ scrollMarginTop: "calc(var(--header-h, 0px) + 0.5rem)" }}
    >
      <div
        className={`flex items-baseline justify-between gap-2 px-2 pt-1 ${
          open
            ? "sticky z-30 -mx-2 -mt-2 rounded-t-2xl border-b border-border bg-card/95 px-4 py-2 backdrop-blur"
            : ""
        }`}
        style={open ? { top: "var(--header-h, 0px)" } : undefined}
      >
        <h3 className="min-w-0 truncate text-sm font-semibold text-foreground" title={group.label}>
          {group.label}
        </h3>
        <span className="flex shrink-0 items-baseline gap-3 text-xs text-muted-foreground">
          {group.items.length} versions
          {onRemove && (
            <button
              onClick={onRemove}
              className={removeBtn}
              title="I have this song already: hide all its versions, now and later"
            >
              ✕ Remove song
            </button>
          )}
          <button
            onClick={() => (open ? collapse() : setOpen(true))}
            className="font-medium text-primary hover:text-primary/80"
          >
            {open ? "Hide versions ▲" : "Show all ▼"}
          </button>
        </span>
      </div>
      <TrackCard key={top.id} item={top} onRate={onRate && ((r) => onRate(top.id, r))} />
      {open ? (
        <>
          {rest.map((item) => (
            <TrackCard key={item.id} item={item} onRate={onRate && ((r) => onRate(item.id, r))} />
          ))}
          <button
            onClick={collapse}
            className="w-full rounded-xl bg-card py-2 text-sm font-medium text-primary hover:bg-muted"
          >
            Hide {rest.length} version{rest.length > 1 ? "s" : ""} ▲
          </button>
        </>
      ) : (
        <button
          onClick={() => setOpen(true)}
          className="w-full space-y-1 rounded-xl bg-card px-4 py-2 text-left text-sm hover:bg-muted"
        >
          {rest.slice(0, 4).map((item) => (
            <div key={item.id} className="flex justify-between gap-3 text-muted-foreground">
              <span className="min-w-0 truncate">{item.title}</span>
              <span className="shrink-0">{fmt(item.plays)} plays</span>
            </div>
          ))}
          <div className="pt-1 font-medium text-primary">
            Show {rest.length} more version{rest.length > 1 ? "s" : ""}
          </div>
        </button>
      )}
    </div>
  );
}
