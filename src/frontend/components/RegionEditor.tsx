import { useQuery, useMutation } from "@tanstack/react-query";
import { isAppSegment, MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import type {
  AutomationParam,
  Region as LedRegion,
  Rgb,
  WledEffect
} from "@backend/nest/features/led/led.types";
import { trpc } from "@render/utils/trpc";
import { effectWithDefaults, parseEffectControls, sortedEffects } from "@render/utils/wled-fxdata";
import { alignToBars, fitPeriod, PARAM_RANGE } from "@backend/nest/features/led/automation";
import {
  beatsText,
  defaultClockPeriod,
  fitLabel,
  isClockEffect,
  PERIOD_SHAPES,
  periodText,
  REGION_FITS,
  STRAIGHT_PERIODS
} from "@render/utils/wled-timing";
import { childrenOf } from "@backend/nest/features/led/region-links";
import { asOwnStep, undo } from "../utils/region-history";
import {
  LucideGroup,
  LucideLink,
  LucideSlidersHorizontal,
  LucideTriangleAlert,
  LucideUngroup,
  LucideUnlink
} from "lucide-react";
import { effectIssue, effectIssueText } from "../utils/effect-status";
import { Popover } from "radix-ui";
import { FC, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { previewAnchor } from "../utils/preview-anchor";
import { cn } from "../utils/cn";
import { focusPlayer } from "../utils/player-focus";
import { clashes } from "../utils/region-clash";
import { linkTo, unlinkAllCopies } from "../utils/region-link-actions";
import { Input } from "./ui/input";
import { NativeSelect } from "./ui/native-select";
import { Spinner } from "./ui/spinner";
import { Switch } from "./ui/switch";
import { InfoTip } from "./ui/info-tip";
import { paramHelp, paramLabel } from "../utils/param-help";
import { regionKind } from "../utils/learned-taste";
import { cachedSongStructure } from "../utils/use-song-structure";
import { useSongColors } from "../utils/use-song-main-color";
import { melodyNotes, type MelodyStem } from "../utils/melody-notes";
import { effectParams } from "./curve-lanes/lane-params";
import { PumpSelect } from "./PumpSelect";
import { WledEffectSelect } from "./WledEffectSelect";

/** Delay before an edit is saved (and previewed), so slider drags don't flood the device. */
const SEND_DEBOUNCE_MS = 100;

/** Fade in / out lengths offered (beats; 0 = none). */
const FADE_BEATS = [0, 1, 2, 4, 8, 16];

/**
 * Settings of one region: name, strip (WLED device), segment, effect and its
 * on/off options and palette. The effect's other parameters are set in the curve
 * lanes. The fields sit side by side and wrap when the space is narrow.
 */
/** The fields of a region's look: on a linked copy they are its original's (region-links.ts). */
const LOOK_KEYS: (keyof LedRegion)[] = ["label", "effect", "automation", "notes"];

export const RegionEditor: FC<{ region: LedRegion }> = ({ region }) => {
  const setLedRegion = useWavesurferStore((s) => s.setLedRegion);
  const ledRegions = useWavesurferStore((s) => s.ledRegions);
  /** Moving the region there would overlap another region on that segment. */
  const occupied = (deviceId: string, segId: number) =>
    clashes(ledRegions, { ...region, deviceId, segId });
  /** Sending the region to all strips would overlap a region on another strip. */
  const broadcastTaken = !region.allStrips && clashes(ledRegions, { ...region, allStrips: true });
  /** Playing on all the strip's segments would overlap a region on another segment. */
  const allSegmentsTaken =
    !region.allSegments && clashes(ledRegions, { ...region, allSegments: true });
  const devices = useQuery(trpc.wledListDevices.queryOptions());
  const catalog = useQuery(
    trpc.wledGetCatalog.queryOptions(
      { deviceId: region.deviceId },
      { enabled: !!region.deviceId, staleTime: Infinity, retry: false }
    )
  );
  // the picker's previews in the song's main color (its second color as the second one)
  const songColors = useSongColors(region.songId);
  const previewColors = useMemo<[Rgb, Rgb, Rgb] | undefined>(
    () => (songColors ? [songColors[0], [0, 0, 0], songColors[1]] : undefined),
    [songColors]
  );
  const upsert = useMutation(trpc.ledUpsertRegion.mutationOptions());
  const preview = useMutation(trpc.wledPreview.mutationOptions());
  const recordEdits = useMutation(trpc.recordEdits.mutationOptions());

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const effects = useMemo(
    () =>
      catalog.data
        ? sortedEffects(catalog.data.effects, catalog.data.fxdata, catalog.data.is2D)
        : [],
    [catalog.data]
  );

  /** The user swapped the region's effect: counted for what the app learns (learned-taste.ts). */
  const learnFromSwap = (from: string | undefined, to: string | undefined) => {
    const structure = cachedSongStructure(region.songId);
    const beatMs = useWavesurferStore.getState().songEnergy?.beatMs;
    const kind = structure && beatMs ? regionKind(region, structure, beatMs) : null;
    if (!kind || !from || !to || from === to) return;
    recordEdits.mutate([
      { kind, as: "replaced", effect: from },
      { kind, as: "chosen", effect: to }
    ]);
  };

  const update = (patch: Partial<LedRegion>) => {
    // a linked copy's look is its original's: changing it unlinks the copy (undo links it back)
    const unlinks =
      !!region.parentId && Object.keys(patch).some((k) => LOOK_KEYS.includes(k as keyof LedRegion));
    const next = { ...region, ...patch, ...(unlinks && { parentId: undefined }) };
    if (unlinks) {
      const from = useWavesurferStore.getState().ledRegions[region.parentId!]?.label;
      toast(`Unlinked from "${from ?? "its original"}": this copy has its own look now`, {
        action: { label: "Undo", onClick: undo }
      });
    }
    // a new period needs a new phase to stay on the bars
    if (patch.effect) {
      const { beatTimesMs, barTimesMs } = useWavesurferStore.getState();
      next.effect = alignToBars(next.effect, next.startMs, beatTimesMs, barTimesMs[0]);
    }
    setLedRegion(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      upsert.mutate(next);
      // Only send to the device when live preview is on. While playing, the
      // backend scheduler owns the strip, so never preview then.
      const { ws, livePreview } = useWavesurferStore.getState();
      if (next.deviceId && livePreview && !ws?.isPlaying()) {
        preview.mutate({
          deviceId: next.deviceId,
          segId: next.segId,
          effect: next.effect,
          anchor: previewAnchor(next),
          automation: next.automation,
          allStrips: next.allStrips,
          layer: next.layer,
          allSegments: next.allSegments
        });
      }
    }, SEND_DEBOUNCE_MS);
  };

  if (devices.data && devices.data.length === 0) {
    return (
      <div className="text-sm text-muted-foreground">
        Add a strip on the Stage first (one per WLED controller).
      </div>
    );
  }

  const fx = region.effect.fx;
  const controls = parseEffectControls(catalog.data?.fxdata[fx], fx);
  // Fest effects' "Palette" switch picks palette instead of color 1: not offered either
  const options = controls.options.filter((o) => !/^palette$/i.test(o.label.trim()));

  /**
   * Clock (Fest / Beat) effects run on a period; others don't use one. The period
   * carries over between effects with the same starting period (Fest to Fest),
   * otherwise the new effect starts with its own (a breath is slower than a strobe).
   */
  const withPeriod = (effect: WledEffect, fxId: number): WledEffect => {
    const name = catalog.data?.effects[fxId];
    if (!isClockEffect(name))
      return { ...effect, period: undefined, periodFit: undefined, clock: undefined };
    const keep =
      effect.period !== undefined &&
      defaultClockPeriod(catalog.data?.effects[region.effect.fx]) === defaultClockPeriod(name);
    return keep
      ? { ...effect, clock: true }
      : { ...effect, period: defaultClockPeriod(name), periodFit: undefined, clock: true };
  };
  const clock = isClockEffect(catalog.data?.effects[fx]);
  /** The strip plays another effect than the region was made with, or the app can't draw it. */
  const issue = effectIssue(region, catalog.data);

  // a linked copy shows its original's look: an edit here unlinks it (update)
  const original = region.parentId ? ledRegions[region.parentId] : undefined;

  return (
    // label above a 32px control = 52px a line; fields shrink, then wrap in a narrow column
    <div className="flex flex-wrap items-end text-sm gap-x-2 gap-y-2">
      <RegionName key={region.id} label={region.label} onChange={(label) => update({ label })} />
      {region.parentId && (
        <LinkedCopyNote
          originalLabel={original?.label ?? region.label}
          onEditOriginal={() => {
            const { regionsPlugin, setSelectedRegion } = useWavesurferStore.getState();
            const target = regionsPlugin?.getRegions().find((r) => r.id === region.parentId);
            if (target) setSelectedRegion(target);
          }}
          onUnlink={() => {
            update({ parentId: undefined });
            toast("Copy unlinked: it keeps its look");
          }}
        />
      )}

      {catalog.isLoading && <Spinner className="size-5" />}
      {catalog.isError && (
        <div className="text-destructive">Strip unreachable: {catalog.error.message}</div>
      )}

      {catalog.data && (
        <>
          <Field
            label="Effect"
            wide
            note={
              issue && (
                <FieldWarning
                  text={issue.kind === "missing" ? "not on the strip" : "no app preview"}
                  title={effectIssueText(issue)}
                />
              )
            }
          >
            <WledEffectSelect
              effects={effects}
              fxdata={catalog.data.fxdata}
              previewColors={previewColors}
              value={fx}
              onChange={(id) => {
                learnFromSwap(catalog.data.effects[fx], catalog.data.effects[id]);
                const effect = withPeriod(
                  effectWithDefaults(catalog.data.fxdata[id], id, region.effect),
                  id
                );
                // curves of settings the new effect doesn't have would do nothing: dropped
                const { params } = effectParams({ ...region, effect }, catalog.data);
                const kept = Object.fromEntries(
                  Object.entries(region.automation ?? {}).filter(([p]) =>
                    params.includes(p as AutomationParam)
                  )
                );
                update({
                  effect,
                  automation: Object.keys(kept).length ? kept : undefined
                });
                // watch the new effect from the region's start, keys back on the player
                useWavesurferStore.getState().ws?.setTime(region.startMs / 1000);
                focusPlayer();
              }}
            />
          </Field>

          {clock && (
            <Field label="Period">
              <PeriodSelect region={region} onChange={update} />
            </Field>
          )}

          {/* palettes are not offered: effects use their colors (curve lanes) */}
          {options.length > 0 && (
            <div className="flex flex-col gap-1 text-xs shrink-0 text-muted-foreground">
              Options
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    title="Effect options"
                    className="relative inline-flex items-center justify-center rounded-md cursor-pointer size-8 text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground"
                  >
                    <LucideSlidersHorizontal className="size-4" />
                    {/* dot: at least one option is on */}
                    {options.some(({ key }) => region.effect[key]) && (
                      <span className="absolute rounded-full top-1 right-1 size-1.5 bg-primary" />
                    )}
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 flex flex-col gap-2.5 p-3 text-sm border rounded-lg shadow-xl w-52 bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=open]:fade-in-0"
                  >
                    <h3 className="text-xs font-semibold tracking-wider uppercase text-muted-foreground">
                      Effect options
                    </h3>
                    {options.map(({ key, label }) => {
                      const help = paramHelp(key, label, catalog.data?.effects[fx]);
                      return (
                        <div key={key} className="flex items-center justify-between gap-2">
                          <Switch
                            checked={region.effect[key]}
                            onChange={(checked) =>
                              update({ effect: { ...region.effect, [key]: checked } })
                            }
                            label={paramLabel(label)}
                          />
                          {help && <InfoTip text={help} />}
                        </div>
                      );
                    })}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </div>
          )}

          <Field label="Pump with">
            <PumpSelect effect={region.effect} onChange={(effect) => update({ effect })} />
          </Field>

          {(["fadeIn", "fadeOut"] as const).map((key) => (
            <Field key={key} label={key === "fadeIn" ? "Fade in" : "Fade out"}>
              <NativeSelect
                aria-label={key === "fadeIn" ? "Fade in" : "Fade out"}
                title={
                  key === "fadeIn"
                    ? "Beats the region fades in from black at its start"
                    : "Beats the region fades out to black at its end"
                }
                value={region.effect[key] ?? 0}
                onChange={(e) =>
                  update({
                    effect: { ...region.effect, [key]: Number(e.target.value) || undefined }
                  })
                }
              >
                {FADE_BEATS.map((b) => (
                  <option key={b} value={b}>
                    {b === 0 ? "None" : `${b} beat${b > 1 ? "s" : ""}`}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ))}

          {/* upper layers add light (screen) or darken what is under them (multiply) */}
          {!!region.layer && (
            <Field label="Blend">
              <NativeSelect
                aria-label="Blend"
                title="Add light: the layer shines over the ones under it. Darken: it dims or cuts them (white = untouched, black = cut), as strongly as its brightness."
                value={region.effect.blend ?? "light"}
                onChange={(e) =>
                  update({
                    effect: {
                      ...region.effect,
                      blend: e.target.value === "darken" ? "darken" : undefined
                    }
                  })
                }
              >
                <option value="light">Add light</option>
                <option value="darken">Darken</option>
              </NativeSelect>
            </Field>
          )}
        </>
      )}

      {/* on all strips, the strip only picks whose effect list is shown: hidden */}
      {!region.allStrips && (
        <Field label="Strip">
          <NativeSelect
            value={region.deviceId}
            onChange={(e) => update({ deviceId: e.target.value, segId: 0 })}
          >
            {!region.deviceId && <option value="">—</option>}
            {/* a strip change goes to its first segment */}
            {devices.data?.map((d) => {
              const taken = d.id !== region.deviceId && occupied(d.id, 0);
              return (
                <option key={d.id} value={d.id} disabled={taken}>
                  {d.name}
                  {taken ? " (occupied)" : ""}
                </option>
              );
            })}
          </NativeSelect>
        </Field>
      )}
      <Switch
        className="h-8 shrink-0 text-xs text-muted-foreground"
        checked={!!region.allStrips}
        onChange={(on) => {
          if (!on || !broadcastTaken) update({ allStrips: on });
        }}
        label={broadcastTaken ? "All strips (occupied)" : "All strips"}
      />
      <Switch
        className="h-8 shrink-0 text-xs text-muted-foreground"
        checked={!!region.allSegments}
        onChange={(on) => {
          if (!on || !allSegmentsTaken) update({ allSegments: on || undefined });
        }}
        label={allSegmentsTaken ? "All segments (occupied)" : "All segments"}
      />
      {/* on all segments, each one plays its own copy of the effect: no segment to pick */}
      {!region.allSegments && (
        <Field label="Segment">
          <NativeSelect
            value={region.segId}
            onChange={(e) => update({ segId: Number(e.target.value) })}
          >
            {(
              catalog.data?.segments.filter((s) => !isAppSegment(s.name)) ?? [
                { id: region.segId, start: 0, stop: 0 }
              ]
            ).map((s) => {
              const taken = s.id !== region.segId && occupied(region.deviceId, s.id);
              return (
                <option key={s.id} value={s.id} disabled={taken}>
                  {s.name || `Segment ${s.id}`} ({s.start}–{s.stop}){taken ? " (occupied)" : ""}
                </option>
              );
            })}
          </NativeSelect>
        </Field>
      )}
      <Field label="Layer">
        <NativeSelect
          aria-label="Layer"
          title="Regions on different layers may overlap: the strip blends them (screen)"
          value={region.layer ?? 0}
          onChange={(e) => update({ layer: Number(e.target.value) || undefined })}
        >
          {Array.from({ length: MAX_REGION_LAYER + 1 }, (_, layer) => {
            const taken =
              layer !== (region.layer ?? 0) && clashes(ledRegions, { ...region, layer });
            return (
              <option key={layer} value={layer} disabled={taken}>
                {layer === 0 ? "1 (base)" : layer + 1}
                {taken ? " (occupied)" : ""}
              </option>
            );
          })}
        </NativeSelect>
      </Field>
      <RegionActions region={region} />
    </div>
  );
};

/** The selected region's settings, or a hint when no region is selected. */
export const SelectedRegionEditor: FC = () => {
  const region = useWavesurferStore((s) =>
    s.selectedRegion ? s.ledRegions[s.selectedRegion.id] : undefined
  );
  const preview = useMutation(trpc.wledPreview.mutationOptions());

  // With live preview on, selecting another region shows its effect on the device.
  useEffect(() => {
    const { livePreview, ws } = useWavesurferStore.getState();
    if (!livePreview || !region?.deviceId || ws?.isPlaying()) return;
    preview.mutate({
      deviceId: region.deviceId,
      segId: region.segId,
      effect: region.effect,
      anchor: previewAnchor(region),
      automation: region.automation,
      allStrips: region.allStrips,
      layer: region.layer,
      allSegments: region.allSegments
    });
    // Only on selection change; edits preview through RegionEditor.
  }, [region?.id]);

  return region ? (
    <RegionEditor region={region} />
  ) : (
    <div className="text-sm truncate text-muted-foreground" title="Select a region to edit it.">
      Select a region to edit it.
    </div>
  );
};

/** A labelled field; it takes a share of the row's width and wraps when narrow. */
const Field: FC<{ label: string; wide?: boolean; note?: ReactNode; children: ReactNode }> = ({
  label,
  wide,
  note,
  children
}) => (
  <label
    className={cn(
      "flex flex-col gap-1 min-w-0 text-xs text-muted-foreground",
      wide ? "flex-[2_1_12rem]" : "flex-[1_1_8rem]"
    )}
  >
    <span className="flex items-center gap-1.5 min-w-0">
      {label}
      {note}
    </span>
    {children}
  </label>
);

/** Small red warning after a field's label; the full explanation on hover. */
const FieldWarning: FC<{ text: string; title: string }> = ({ text, title }) => (
  <span title={title} className="inline-flex items-center gap-1 min-w-0 text-destructive">
    <LucideTriangleAlert className="size-3 shrink-0" />
    <span className="truncate">{text}</span>
  </span>
);

/** Melody stems a clock effect can follow, as offered in the period picker. */
const MELODY_STEMS: { stem: MelodyStem; label: string }[] = [
  { stem: "other", label: "Melody notes (synths, keys)" },
  { stem: "vocals", label: "Vocal notes" }
];

/**
 * Cycle length of a clock effect: a fit to the region (whole region, half …, kept
 * when the region is resized), a straight note length, or a dotted / triplet one.
 * A period curve lane would override it, so picking a period removes that curve.
 * Or the cycles follow a melody stem: one cycle per note (needs the song's stems);
 * period and direction curves don't apply then and go.
 */
const PeriodSelect: FC<{ region: LedRegion; onChange: (patch: Partial<LedRegion>) => void }> = ({
  region,
  onChange
}) => {
  const bpm = useWavesurferStore((s) => s.bpm);
  const stems = useQuery(
    trpc.songStems.queryOptions({ songId: region.songId }, { staleTime: Infinity })
  );
  const e = region.effect;
  const lengthMs = region.endMs - region.startMs;
  const regionBeats = bpm ? (lengthMs * bpm) / 60000 : null;
  const named = STRAIGHT_PERIODS;
  const curved = !!region.automation?.period?.length;
  const value = e.follow
    ? `melody:${e.follow}`
    : curved
      ? "curve"
      : e.periodFit
        ? `fit:${e.periodFit}`
        : named.some((o) => Math.abs(o.beats - (e.period ?? 0)) < 1e-6)
          ? `beats:${e.period}`
          : "custom";

  /** Apply a picked period; the period curve, if any, and a followed melody go. */
  const pick = (effect: WledEffect) => {
    const { period: _curve, ...rest } = region.automation ?? {};
    onChange({
      effect: { ...effect, follow: undefined },
      notes: undefined,
      automation: Object.keys(rest).length ? rest : undefined
    });
  };

  /** Follow a melody stem's notes; the period and direction curves go. */
  const follow = (stem: MelodyStem) => {
    if (!stems.data) return;
    const { period: _period, dir: _dir, ...rest } = region.automation ?? {};
    onChange({
      effect: { ...e, follow: stem, periodFit: undefined },
      notes: melodyNotes(stems.data, stem),
      automation: Object.keys(rest).length ? rest : undefined
    });
  };

  /** Replace the period curve with a preset shape, starting from the current period. */
  const applyShape = (id: string) => {
    const shape = PERIOD_SHAPES.find((s) => s.id === id);
    if (!shape) return;
    const { min, max } = PARAM_RANGE.period;
    const from = Math.log2(e.period ?? 1);
    const keys = shape.points(from).map((p) => ({
      t: p.at * lengthMs,
      v: Math.max(min, Math.min(max, p.v)),
      bend: p.bend
    }));
    onChange({ automation: { ...region.automation, period: keys } });
  };

  return (
    <NativeSelect
      value={value}
      title={curved ? "Set by the period curve; picking a period removes the curve" : undefined}
      onChange={(ev) => {
        const [kind, n] = ev.target.value.split(":");
        if (kind === "fit") pick(fitPeriod({ ...e, periodFit: Number(n) }, lengthMs, bpm));
        else if (kind === "beats") pick({ ...e, period: Number(n), periodFit: undefined });
        else if (kind === "shape") applyShape(n);
        else if (kind === "melody") follow(n as MelodyStem);
      }}
    >
      {curved && <option value="curve">Period curve</option>}
      {value === "custom" && (
        <option value="custom">{e.period ? periodText(e.period) : "—"}</option>
      )}
      <optgroup label="Fit to region">
        {REGION_FITS.map((n) => (
          <option key={n} value={`fit:${n}`} disabled={!regionBeats}>
            {fitLabel(n)}
            {regionBeats ? ` (${beatsText(regionBeats / n)})` : ""}
          </option>
        ))}
      </optgroup>
      <optgroup label="Straight">
        {STRAIGHT_PERIODS.map((o) => (
          <option key={o.beats} value={`beats:${o.beats}`}>
            {o.label}
          </option>
        ))}
      </optgroup>
      <optgroup label="Curve over the region">
        {PERIOD_SHAPES.map((s) => (
          <option key={s.id} value={`shape:${s.id}`}>
            {s.label}
          </option>
        ))}
      </optgroup>
      <optgroup
        label={stems.data ? "Follow the melody" : "Follow the melody (split the song first)"}
      >
        {MELODY_STEMS.map((m) => (
          <option key={m.stem} value={`melody:${m.stem}`} disabled={!stems.data}>
            {m.label}
          </option>
        ))}
      </optgroup>
    </NativeSelect>
  );
};

/**
 * The selected region's actions, kept off the waveform so a click on a region
 * never starts one by mistake: its linked copies are unlinked, or the other
 * selected regions are linked to it.
 */
const RegionActions: FC<{ region: LedRegion }> = ({ region }) => {
  const upsert = useMutation(trpc.ledUpsertRegion.mutationOptions());
  const ledRegions = useWavesurferStore((s) => s.ledRegions);
  const selectedIds = useWavesurferStore((s) => s.selectedIds);
  const copies = region.parentId ? 0 : childrenOf(Object.values(ledRegions), region.id).length;
  const others = selectedIds.filter((id) => id !== region.id);

  /** Puts link changes in the store (linked copies re-fitted there) and saves them. */
  const apply = (changed: LedRegion[], message: string) => {
    if (!changed.length) return;
    const store = useWavesurferStore.getState();
    // a button: its own undo step, not merged with a drag right after it
    asOwnStep(() =>
      store.setLedRegions({
        ...store.ledRegions,
        ...Object.fromEntries(changed.map((r) => [r.id, r]))
      })
    );
    const saved = useWavesurferStore.getState().ledRegions;
    for (const r of changed) if (saved[r.id]) upsert.mutate(saved[r.id]);
    toast(message);
  };

  // the selection is exactly one group: offered to ungroup, else (several selected) to group
  const groupId = region.groupId;
  const members = groupId ? Object.values(ledRegions).filter((r) => r.groupId === groupId) : [];
  const wholeGroup =
    members.length > 1 &&
    selectedIds.length === members.length &&
    members.every((r) => selectedIds.includes(r.id));

  const button =
    "inline-flex items-center gap-1 px-2 border rounded-md cursor-pointer h-8 shrink-0 text-sm hover:bg-muted disabled:opacity-50 disabled:cursor-default";
  return (
    <div className="flex items-end gap-2 shrink-0">
      {wholeGroup ? (
        <button
          type="button"
          className={button}
          title="The regions are no longer selected and moved as one"
          onClick={() =>
            apply(
              members.map((r) => ({ ...r, groupId: undefined })),
              `${members.length} regions ungrouped`
            )
          }
        >
          <LucideUngroup className="size-4" />
          Ungroup {members.length}
        </button>
      ) : (
        others.length > 0 && (
          <button
            type="button"
            className={button}
            title="A click on one selects them all, they move and copy as one (Alt + click: just one)"
            onClick={() => {
              const id = crypto.randomUUID();
              apply(
                [region.id, ...others].map((r) => ({ ...ledRegions[r], groupId: id })),
                `${others.length + 1} regions grouped`
              );
            }}
          >
            <LucideGroup className="size-4" />
            Group {others.length + 1}
          </button>
        )
      )}
      {others.length > 0 && (
        <button
          type="button"
          className={button}
          title={`The other selected regions become linked copies of "${region.label}" and take its look`}
          onClick={() =>
            apply(
              linkTo(ledRegions, region.id, others),
              `${others.length} region${others.length > 1 ? "s" : ""} linked to "${region.label}"`
            )
          }
        >
          <LucideLink className="size-4" />
          Link {others.length}
        </button>
      )}
      {copies > 0 && others.length === 0 && (
        <button
          type="button"
          className={button}
          title="Every linked copy gets its own look (the one it shows now)"
          onClick={() =>
            apply(unlinkAllCopies(ledRegions, region.id), "Copies unlinked: each keeps its look")
          }
        >
          <LucideUnlink className="size-4" />
          Unlink {copies} cop{copies > 1 ? "ies" : "y"}
        </button>
      )}
    </div>
  );
};

/**
 * Next to a linked copy's name: its look is its original's, edited there; an edit
 * here (or Unlink) gives the copy a look of its own.
 */
const LinkedCopyNote: FC<{
  originalLabel: string;
  onEditOriginal: () => void;
  onUnlink: () => void;
}> = ({ originalLabel, onEditOriginal, onUnlink }) => (
  <div className="flex flex-col gap-1 min-w-0 text-xs text-muted-foreground flex-[2_1_12rem]">
    Linked copy · an edit unlinks it
    <div className="flex items-center h-8 gap-2 text-sm text-foreground">
      <span className="truncate" title="Its look follows the original">
        of &quot;{originalLabel}&quot;
      </span>
      <button
        type="button"
        className="px-2 rounded-md cursor-pointer h-7 shrink-0 bg-primary text-primary-foreground hover:opacity-90"
        onClick={onEditOriginal}
      >
        Edit original
      </button>
      <button
        type="button"
        className="px-2 border rounded-md cursor-pointer h-7 shrink-0 hover:bg-muted"
        title="This copy gets its own look (the one it shows now)"
        onClick={onUnlink}
      >
        Unlink
      </button>
    </div>
  </div>
);

/**
 * Required region name: saved while typing as long as it is not empty; an empty
 * field is flagged and the last name is kept.
 */
const RegionName: FC<{ label: string; onChange: (label: string) => void }> = ({
  label,
  onChange
}) => {
  const [draft, setDraft] = useState(label);
  const empty = draft.trim() === "";
  return (
    <Field label={empty ? "Name (required)" : "Name"}>
      <Input
        value={draft}
        required
        aria-invalid={empty}
        onChange={(e) => {
          setDraft(e.target.value);
          if (e.target.value.trim()) onChange(e.target.value.trim());
        }}
        onBlur={() => empty && setDraft(label)}
      />
    </Field>
  );
};
