import { useMutation, useQuery } from "@tanstack/react-query";
import { isColorParam } from "@backend/nest/features/led/automation";
import type {
  AutomationParam,
  Keyframe,
  Region as LedRegion,
  Rgb
} from "@backend/nest/features/led/led.types";
import type { MusicPattern } from "@backend/nest/features/song-analysis/song-patterns";
import { queryClient, trpc } from "@render/utils/trpc";
import { rgbToHex } from "@render/utils/wled-fxdata";
import { LucideAudioLines } from "lucide-react";
import { Popover } from "radix-ui";
import { FC, useEffect, useState } from "react";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { cn } from "../../utils/cn";
import { showColors } from "../../utils/recolor";
import { Button } from "../ui/button";
import { Slider } from "../ui/slider";
import { baseValue, formatValue, laneScale } from "./lane-params";
import { musicCurve, smoothed } from "./music-curve";

/** Sounds shown before "More". */
const SHOWN = 4;
/** Step (ms) of the patterns: the backend's PATTERN_STEP_MS (its module needs Node). */
const STEP_MS = 20;
/** How often a running analysis is looked at. */
const POLL_MS = 3000;
// out here: the query cache keeps it for minutes, and inside it would hold the closed song's player
const pollInterval = (query: { state: { data?: { analysis: { running: boolean } } } }) =>
  query.state.data?.analysis.running ? POLL_MS : false;
const PREVIEW = { width: 120, height: 24 };

/** A sound's course as a small line. */
const Sparkline: FC<{ values: number[] }> = ({ values }) => {
  const { width, height } = PREVIEW;
  // the highest value per pixel: a short hit must not fall between two of them
  const per = Math.max(1, values.length / width);
  const points = Array.from({ length: Math.min(width, values.length) }, (_, i) => {
    const v = Math.max(...values.slice(Math.floor(i * per), Math.floor((i + 1) * per)));
    const x = values.length < width ? (i / Math.max(1, values.length - 1)) * width : i;
    return `${x.toFixed(1)},${(height - 1 - v * (height - 2)).toFixed(1)}`;
  });
  return (
    <svg width={width} height={height} aria-hidden className="shrink-0 text-primary">
      <polyline points={points.join(" ")} fill="none" stroke="currentColor" strokeWidth={1.25} />
    </svg>
  );
};

/**
 * "From the music": what plays during the region (voice, melody, bass...), to put on this lane
 * as an ordinary curve. The picked sound's curve is drawn in the lane (onPreview) until it is added.
 */
export const MusicCurvePopover: FC<{
  param: AutomationParam;
  region: LedRegion;
  onPreview: (keys: Keyframe[] | null) => void;
  onAdd: (keys: Keyframe[]) => void;
  /** Takes the lane's curve off; missing while it has none. */
  onClear?: () => void;
}> = ({ param, region, onPreview, onAdd, onClear }) => {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [smooth, setSmooth] = useState(0.3);
  const color = isColorParam(param);
  const { range } = laneScale(param);
  const [ends, setEnds] = useState<[number, number]>([range.min, range.max]);
  const [swapped, setSwapped] = useState(false);

  const where = { songId: region.songId, startMs: region.startMs, endMs: region.endMs };
  const { data, isError } = useQuery(
    trpc.musicPatterns.queryOptions(where, {
      enabled: open,
      refetchInterval: pollInterval
    })
  );
  const analyse = useMutation(
    trpc.analyseSong.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.musicPatterns.queryKey() })
    })
  );
  const settings = useQuery(
    trpc.songSettings.queryOptions({ songId: region.songId }, { enabled: open && color })
  );

  const patterns = data?.patterns ?? [];
  const picked = patterns.find((p) => p.id === pickedId);

  /** Color lanes go between the region's color and the song's other one. */
  const colorEnds = (): [Rgb, Rgb] => {
    const own = baseValue(region, param) as Rgb;
    const song =
      settings.data?.palette ??
      showColors(Object.values(useWavesurferStore.getState().ledRegions)) ??
      [];
    const other = song.find((c) => rgbToHex(c) !== rgbToHex(own)) ?? ([255, 255, 255] as Rgb);
    return swapped ? [other, own] : [own, other];
  };
  const [low, high] = color ? colorEnds() : ends;
  const curveOf = (pattern: MusicPattern) =>
    musicCurve(param, pattern, STEP_MS, region.endMs - region.startMs, { smooth, low, high });

  const shape = JSON.stringify([pickedId, smooth, low, high, region.startMs, region.endMs]);
  useEffect(() => {
    onPreview(open && picked ? curveOf(picked) : null);
  }, [open, shape, picked]);
  useEffect(() => () => onPreview(null), []);

  const analysis = data?.analysis;
  const failed = analyse.error?.message ?? analysis?.error;
  const row = (pattern: MusicPattern) => (
    <button
      key={pattern.id}
      type="button"
      aria-pressed={pattern.id === pickedId}
      onClick={() => setPickedId(pattern.id)}
      className="flex items-center justify-between gap-3 px-2 py-1 text-left rounded-md hover:bg-accent aria-pressed:bg-accent"
    >
      <span>{pattern.label}</span>
      <Sparkline values={smoothed(pattern, STEP_MS, smooth)} />
    </button>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="rounded-sm pointer-events-auto shrink-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-primary"
          // a press here must not reach the lane under it
          onPointerDown={(e) => e.stopPropagation()}
          aria-label="Curve from the music"
          title="From the music: a curve that follows the voice, the melody, the bass..."
        >
          <LucideAudioLines className="size-3.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          collisionPadding={8}
          // React passes its events on to the lane it was opened from
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-label="Curve from the music"
          className="z-50 flex flex-col gap-2 p-3 text-sm border rounded-lg shadow-xl w-80 max-h-[max(17rem,var(--radix-popover-content-available-height))] overflow-y-auto bg-popover text-popover-foreground"
        >
          <div className="font-medium">From the music</div>
          {isError && <p>The song&apos;s analysis could not be read.</p>}
          {data && !patterns.length && (
            <p className="text-muted-foreground">
              {data.complete
                ? "Nothing in this region moves enough for a curve."
                : "This song is not analysed yet."}
            </p>
          )}
          {/* unfolded in a small window it scrolls: half a row more than folded shows that */}
          <div
            className={cn(
              "flex flex-col shrink-0",
              more && "overflow-y-auto shrink min-h-36 max-h-72"
            )}
          >
            {(more ? patterns : patterns.slice(0, SHOWN)).map(row)}
          </div>
          {patterns.length > SHOWN && (
            <Button variant="ghost" size="sm" onClick={() => setMore(!more)}>
              {more ? "Less" : `More (${patterns.length - SHOWN})`}
            </Button>
          )}
          {picked && (
            <>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">Smoothness</span>
                <Slider
                  aria-label="Smoothness"
                  min={0}
                  max={1}
                  step={0.05}
                  value={[smooth]}
                  onValueChange={([v]) => setSmooth(v)}
                />
              </label>
              {color ? (
                <div className="flex items-center gap-2 text-xs">
                  Quiet
                  <span
                    className="border rounded size-5"
                    style={{ background: rgbToHex(low as Rgb) }}
                  />
                  loud
                  <span
                    className="border rounded size-5"
                    style={{ background: rgbToHex(high as Rgb) }}
                  />
                  <Button variant="outline" size="sm" onClick={() => setSwapped(!swapped)}>
                    Swap
                  </Button>
                </div>
              ) : (
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">
                    Lowest {formatValue(param, ends[0])}, highest {formatValue(param, ends[1])}
                  </span>
                  <Slider
                    aria-label="Lowest and highest value"
                    min={range.min}
                    max={range.max}
                    step={1}
                    value={ends}
                    onValueChange={([a, b]) => setEnds([a, b])}
                  />
                </label>
              )}
              <Button
                size="sm"
                onClick={() => {
                  onAdd(curveOf(picked));
                  setOpen(false);
                }}
              >
                Add as curve
              </Button>
            </>
          )}
          {onClear && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onClear();
                // the picked sound's preview would look like a curve still there
                setPickedId(null);
              }}
            >
              Clear curve
            </Button>
          )}
          {data && !data.complete && analysis?.available && (
            <div className="flex flex-col gap-1.5 pt-2 border-t">
              {patterns.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  An older analysis: melody and bass are missing or rough.
                </p>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={analysis.running || analyse.isPending}
                onClick={() => analyse.mutate({ songId: region.songId })}
              >
                {analysis.running ? "Analysing, takes a few minutes..." : "Analyse this song"}
              </Button>
              {failed && !analysis.running && (
                <p className="text-xs text-destructive break-words" title={failed}>
                  The analysis failed: {failed.split("\n").at(-1)}
                </p>
              )}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};
