import { useQuery } from "@tanstack/react-query";
import { LucideListChecks, LucideRepeat } from "lucide-react";
import { FC, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@render/utils/trpc";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { useDjStore } from "../store/dj.store";
import { changeNote, changeReview, useReview } from "../store/review.store";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { regionSpanText } from "../utils/region-span";
import { useShowCatalog } from "../utils/show-device";
import { EMPTY_REVIEW, reviewMessage, reviewOrder } from "../utils/show-review";

/** Starts and ends the review of the open song's show. */
export const ReviewButton: FC<{ songId: string }> = ({ songId }) => {
  const { reviewing, setReviewing } = useWavesurferStore();
  const empty = useWavesurferStore((s) => Object.keys(s.ledRegions).length === 0);
  const djMode = useDjStore((s) => s.enabled);
  const { notes } = useReview(songId);
  const count = useWavesurferStore(
    (s) => Object.keys(notes).filter((id) => notes[id].trim() && s.ledRegions[id]).length
  );
  if (empty) return null;
  return (
    <Button
      variant={reviewing ? "default" : "outline"}
      size="sm"
      aria-pressed={reviewing}
      disabled={djMode && !reviewing}
      onClick={() => setReviewing(!reviewing)}
      title={
        djMode
          ? "Not in DJ mode: rekordbox plays, so nothing can be looped here"
          : "Look through the show region by region, each one looped, and write what feels off. At the end all notes are one message for Claude."
      }
    >
      <LucideListChecks aria-hidden />
      Review
      {count > 0 && <span className="opacity-70 tabular-nums">{count}</span>}
    </Button>
  );
};

/**
 * Looks through the show region by region: each plays in a loop with a box for a note,
 * Enter goes on, a click on a region in the timeline goes to that one. The last step copies every note as one message for Claude. Where the DJ
 * was and what they wrote is kept for each song until they start over.
 */
export const ShowReview: FC<{ songId: string; title: string }> = ({ songId, title }) => {
  const { ledRegions, barTimesMs, loopRegionId, setLoopRegionId, regionsPlugin } =
    useWavesurferStore();
  const regions = useMemo(() => reviewOrder(ledRegions), [ledRegions]);
  const catalog = useShowCatalog();
  const generated = useQuery(trpc.generatedShow.queryOptions({ songId }));
  const review = useReview(songId);
  /** After the last region: the whole show, and the message. */
  const [atEnd, setAtEnd] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  const index = Math.max(
    0,
    regions.findIndex((r) => r.id === review.at)
  );
  const region = atEnd ? undefined : regions[index];
  const notes = regions.filter((r) => review.notes[r.id]?.trim()).length;

  const regionId = region?.id ?? null;
  useEffect(() => {
    setLoopRegionId(regionId);
    box.current?.focus();
  }, [regionId, setLoopRegionId]);
  // closed: another song or page, the button, or the plugin switched off
  useEffect(() => () => setLoopRegionId(null), [setLoopRegionId]);

  const go = (to: number) => {
    const seen = region ? [...new Set([...review.seen, region.id])] : review.seen;
    setAtEnd(to >= regions.length);
    changeReview(songId, { seen, at: regions[Math.min(to, regions.length - 1)]?.id });
  };
  const goRef = useRef(go);
  useEffect(() => {
    goRef.current = go;
  });
  useEffect(
    () =>
      regionsPlugin?.on("region-clicked", ({ id }) => {
        const to = reviewOrder(useWavesurferStore.getState().ledRegions).findIndex(
          (r) => r.id === id
        );
        if (to >= 0) goRef.current(to);
      }),
    [regionsPlugin]
  );
  const next = () => go(index + 1);

  const effectOf = (fx: number) => catalog.data?.effects[fx]?.replace(/^Fest /, "");
  const copy = () => {
    const message = reviewMessage(songId, title, regions, review, (r) => ({
      span: regionSpanText(r, barTimesMs),
      effectName: effectOf(r.effect.fx),
      originalLabel: r.parentId ? ledRegions[r.parentId]?.label : undefined,
      why: generated.data?.why[r.id] ?? (r.parentId ? generated.data?.why[r.parentId] : undefined)
    }));
    navigator.clipboard
      .writeText(message)
      .then(() => toast("Review copied: paste it in the Claude chat (Ctrl+V)"))
      .catch(() => toast.error("Could not copy the review to the clipboard"));
  };

  return (
    <section aria-label="Show review" className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-medium tabular-nums">
          {region ? `Region ${index + 1} of ${regions.length}` : "The whole show"}
        </span>
        {region && (
          <span className="text-muted-foreground">
            {region.label} · layer {(region.layer ?? 0) + 1} · {regionSpanText(region, barTimesMs)}
          </span>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {notes === 1 ? "1 note" : `${notes} notes`}
        </span>
      </div>
      <Textarea
        ref={box}
        rows={2}
        value={region ? (review.notes[region.id] ?? "") : review.overall}
        onChange={(e) =>
          region
            ? changeNote(songId, region.id, e.target.value)
            : changeReview(songId, { overall: e.target.value })
        }
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || !region) return;
          e.preventDefault();
          if (!e.repeat) next();
        }}
        aria-label={region ? "Note about this region" : "Note about the whole show"}
        placeholder={
          region
            ? "What feels off here? Leave it empty if it is fine. Enter: next region"
            : "Anything about the show as a whole? You can leave this empty."
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!atEnd && index === 0}
          onClick={() => go(atEnd ? regions.length - 1 : index - 1)}
        >
          Back
        </Button>
        {region ? (
          <>
            <Button size="sm" onClick={next}>
              {review.notes[region.id]?.trim() ? "Next" : "Fine, next"}
            </Button>
            {loopRegionId !== region.id && (
              <Button size="sm" variant="outline" onClick={() => setLoopRegionId(region.id)}>
                <LucideRepeat aria-hidden />
                Loop it again
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => setAtEnd(true)}
              title="Stop here and copy the notes so far"
            >
              Finish now
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" onClick={copy} disabled={!notes && !review.overall.trim()}>
              Copy for Claude
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              title="Clears this song's notes and goes back to the first region"
              onClick={() => {
                const before = review;
                changeReview(songId, { ...EMPTY_REVIEW, at: undefined });
                setAtEnd(false);
                toast("Notes cleared", {
                  action: { label: "Undo", onClick: () => changeReview(songId, before) }
                });
              }}
            >
              Start over
            </Button>
          </>
        )}
      </div>
    </section>
  );
};
