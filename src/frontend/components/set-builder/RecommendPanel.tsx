import { useQuery } from "@tanstack/react-query";
import type {
  LibraryTrack,
  Phase,
  Scenario
} from "@backend/nest/features/set-builder/set-builder.schemas";
import { LucidePlus } from "lucide-react";
import { FC, useMemo } from "react";
import { useSetBuilderStore } from "../../store/set-builder.store";
import { cn } from "../../utils/cn";
import { rowId, TRACK_LIST_ATTR, trackListKeys } from "../../utils/list-nav";
import { sortTracks } from "../../utils/track-sort";
import { trpc } from "../../utils/trpc";
import { NumberField } from "../ui/number-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { phaseItems } from "./PhaseItems";
import { SortBar } from "./SortBar";
import { TrackLine } from "./TrackBits";

const SCENARIOS: { value: Scenario; label: string; title: string }[] = [
  { value: "normal", label: "Smooth flow", title: "Best harmonic, tempo and energy match" },
  {
    value: "surprise-hard",
    label: "Surprise: go Hard",
    title: "Jump to a track from the Hard playlist with more energy; key and tempo only loosely"
  },
  { value: "energy-up", label: "Energy ↑", title: "Only tracks with more energy than the last" },
  { value: "energy-down", label: "Energy ↓ (breather)", title: "Only tracks with less energy" },
  {
    value: "key-jump",
    label: "Key power move",
    title: "Harmonic lifts: +2, +7 (a semitone up), +1, relative major/minor"
  },
  { value: "bpm-ramp", label: "BPM ramp", title: "Move the tempo step by step to a target BPM" }
];

const CRITERIA: { key: "bpm" | "key" | "energy"; label: string; title: string }[] = [
  { key: "bpm", label: "BPM", title: "Match the tempo (half / double time counts)" },
  { key: "key", label: "Key", title: "Harmonic mixing on the Camelot wheel" },
  { key: "energy", label: "Energy", title: "Match the energy" }
];

/**
 * What could come after the picked set track (else the last one): BPM / key /
 * energy each on or off, a scenario on top, every suggestion with the reasons it
 * was picked. Going between two tracks (`next`), how a suggestion leads into the
 * following one counts too.
 */
export const RecommendPanel: FC<{
  /** The track the suggestion follows. */
  last: LibraryTrack | null;
  /** The track after the insert point (null: the end of the set). */
  next?: LibraryTrack | null;
  excludeIds: string[];
  previewId: string | null;
  onPreview: (id: string) => void;
  onAdd: (id: string) => void;
}> = ({ last, next = null, excludeIds, previewId, onPreview, onAdd }) => {
  const s = useSetBuilderStore();
  const query = useQuery(
    trpc.setsRecommend.queryOptions(
      {
        lastId: last?.id ?? null,
        nextId: next?.id ?? null,
        criteria: s.criteria,
        bpmTolerancePct: s.bpmTolerancePct,
        scenario: s.scenario,
        phases: s.recommendPhases,
        targetEnergy: null,
        rampTargetBpm: s.scenario === "bpm-ramp" ? s.rampTargetBpm : null,
        rampStepBpm: s.rampStepBpm,
        excludeIds,
        limit: 60
      },
      { enabled: !!last, placeholderData: (prev) => prev, refetchOnWindowFocus: false }
    )
  );
  const sorted = useMemo(
    () => (query.data ? sortTracks(query.data, (r) => r.track, s.recommendSort) : undefined),
    [query.data, s.recommendSort]
  );

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="flex flex-wrap items-center gap-1.5 p-2 border-b">
        <ToggleGroup
          type="multiple"
          variant="pill"
          size="sm"
          aria-label="Match on"
          value={CRITERIA.filter((c) => s.criteria[c.key]).map((c) => c.key)}
          onValueChange={(on) =>
            s.set({
              criteria: {
                bpm: on.includes("bpm"),
                key: on.includes("key"),
                energy: on.includes("energy")
              }
            })
          }
        >
          {CRITERIA.map((c) => (
            <ToggleGroupItem key={c.key} value={c.key} title={c.title}>
              {c.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <NumberField
          aria-label="BPM tolerance"
          title="Largest tempo difference (half / double time counts)"
          value={s.bpmTolerancePct}
          onChange={(bpmTolerancePct) => s.set({ bpmTolerancePct })}
          min={0.5}
          max={20}
          step={0.5}
          prefix="±"
          suffix="%"
          inputClassName="w-8"
        />
        <span className="flex-1" />
        <Select value={s.scenario} onValueChange={(v) => s.set({ scenario: v as Scenario })}>
          <SelectTrigger size="sm" aria-label="Scenario" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end" className="w-72">
            {SCENARIOS.map((x) => (
              <SelectItem key={x.value} value={x.value} description={x.title}>
                {x.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
          From
          <ToggleGroup
            type="multiple"
            variant="pill"
            size="xs"
            aria-label="Recommend from phase"
            value={s.recommendPhases}
            onValueChange={(v) => s.set({ recommendPhases: v as Phase[] })}
            disabled={s.scenario === "surprise-hard"}
          >
            {phaseItems((label) => `Suggest from the ${label} playlist (more than one can be on)`)}
          </ToggleGroup>
          <span className="truncate">
            {s.scenario === "surprise-hard"
              ? "Hard (surprise)"
              : s.recommendPhases.length
                ? ""
                : "any playlist"}
          </span>
        </div>
        {s.scenario === "bpm-ramp" && (
          <div className="flex w-full items-center justify-end gap-1.5 text-xs text-muted-foreground">
            Ramp to
            <NumberField
              aria-label="Ramp target BPM"
              value={s.rampTargetBpm}
              onChange={(rampTargetBpm) => s.set({ rampTargetBpm })}
              min={60}
              max={200}
              step={1}
              suffix="BPM"
            />
            by
            <NumberField
              aria-label="Ramp step"
              title="How far one track moves the tempo"
              value={s.rampStepBpm}
              onChange={(rampStepBpm) => s.set({ rampStepBpm })}
              min={0.5}
              max={10}
              step={0.5}
              suffix="per track"
              inputClassName="w-8"
            />
          </div>
        )}
      </div>

      <div className="px-3 py-1.5 text-xs text-muted-foreground border-b truncate">
        {last ? (
          <>
            After <span className="text-foreground">{last.title}</span>
            {next && (
              <>
                , before <span className="text-foreground">{next.title}</span>
              </>
            )}
            {query.data && <> · {query.data.length} matches</>}
          </>
        ) : (
          "Add a track to the set to get recommendations"
        )}
      </div>
      <div className="px-2 py-1 border-b">
        <SortBar
          sort={s.recommendSort}
          onChange={(recommendSort) => s.set({ recommendSort })}
          defaultLabel="Match"
        />
      </div>

      <div
        role="listbox"
        aria-label="Recommendations"
        tabIndex={0}
        {...{ [TRACK_LIST_ATTR]: "" }}
        aria-activedescendant={
          previewId && sorted?.some((r) => r.track.id === previewId)
            ? rowId("rec", previewId)
            : undefined
        }
        onKeyDown={trackListKeys({
          ids: last ? (sorted ?? []).map((r) => r.track.id) : [],
          selectedId: previewId,
          onSelect: onPreview,
          onEnter: onAdd,
          scrollTo: (i) =>
            document
              .getElementById(rowId("rec", sorted![i].track.id))
              ?.scrollIntoView({ block: "nearest" })
        })}
        className="flex-1 min-h-0 overflow-y-auto p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        {query.error && <p className="p-4 text-sm text-destructive">{query.error.message}</p>}
        {last && query.data?.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">
            Nothing fits. Loosen the BPM tolerance
            {s.recommendPhases.length && s.scenario !== "surprise-hard"
              ? ", switch a criterion off or add a playlist."
              : " or switch a criterion off."}
          </p>
        )}
        {last &&
          sorted?.map((r) => (
            <TrackLine
              key={r.track.id}
              id={rowId("rec", r.track.id)}
              track={r.track}
              selected={previewId === r.track.id}
              onSelect={() => onPreview(r.track.id)}
              onActivate={() => onAdd(r.track.id)}
              extra={
                <span className="flex flex-wrap gap-1 mt-0.5">
                  {r.reasons.map((reason, i) => (
                    <span
                      key={i}
                      className={cn(
                        "px-1 rounded text-[10px] leading-4",
                        reason.good ? "bg-success/15 text-success" : "bg-warning/15 text-warning"
                      )}
                    >
                      {reason.label}
                    </span>
                  ))}
                </span>
              }
              leading={
                <span
                  className="w-8 text-right text-xs tabular-nums text-muted-foreground"
                  title="Match score"
                >
                  {Math.round(r.score * 100)}
                </span>
              }
              trailing={
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAdd(r.track.id);
                  }}
                  className="grid place-items-center size-6 rounded hover:bg-primary hover:text-primary-foreground"
                  aria-label="Add to set"
                  title={next ? `Add to set after ${last.title}` : "Add to set"}
                >
                  <LucidePlus className="size-4" />
                </button>
              }
            />
          ))}
      </div>
    </div>
  );
};
