import { useQuery, useMutation } from "@tanstack/react-query";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import type {
  AutomationParam,
  Region as LedRegion,
  Rgb,
  WledEffect
} from "@backend/nest/features/led/led.types";
import { trpc } from "@render/utils/trpc";
import { useShowCatalog } from "../utils/show-device";
import { effectWithDefaults, parseEffectControls, sortedEffects } from "@render/utils/wled-fxdata";
import { alignToBars } from "@backend/nest/features/led/automation";
import { defaultClockPeriod, isClockEffect } from "@render/utils/wled-timing";
import { childrenOf } from "@backend/nest/features/led/region-links";
import { asOwnStep, undoOfEdit } from "../utils/region-history";
import {
  LucideGroup,
  LucideLink,
  LucideSlidersHorizontal,
  LucideTriangleAlert,
  LucideUngroup,
  LucideUnlink
} from "lucide-react";
import { isPlain } from "../utils/arrangement-review";
import { bankPalette } from "../utils/effect-bank";
import { isNeutral } from "../utils/recolor";
import { effectIssue, effectIssueText } from "../utils/effect-status";
import { Popover } from "radix-ui";
import { FC, ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { regionsOf, useWavesurferStore } from "../store/wavesurfer.store";
import { previewRegion } from "../utils/preview-anchor";
import { cn } from "../utils/cn";
import { focusPlayer } from "../utils/player-focus";
import { isPicking } from "../utils/shortcut-target";
import { clashes } from "../utils/region-clash";
import { linkTo, unlinkAllCopies } from "../utils/region-link-actions";
import { Input } from "./ui/input";
import { NativeSelect } from "./ui/native-select";
import { Spinner } from "./ui/spinner";
import { Switch } from "./ui/switch";
import { InfoTip } from "./ui/info-tip";
import { paramHelp, paramLabel } from "../utils/param-help";
import { useSongColors } from "../utils/use-song-main-color";
import { effectParams } from "./curve-lanes/lane-params";
import { WledEffectSelect } from "./WledEffectSelect";

/** Delay before an edit is saved (and previewed), so slider drags don't flood the device. */
const SEND_DEBOUNCE_MS = 100;
/** Period (beats) offered for an effect that starts to run through all strips. */
const FLOW_BEATS = 4;

/**
 * Settings of one region: name, how it spreads over the strips, effect and its
 * on/off options and palette. The effect's other parameters are set in the curve
 * lanes. The fields sit side by side and wrap when the space is narrow.
 */
/** The fields of a region's look: on a linked copy they are its original's (region-links.ts). */
const LOOK_KEYS: (keyof LedRegion)[] = ["label", "effect", "automation", "spread"];

export const RegionEditor: FC<{
  region: LedRegion;
  /** Only its place is checked now (arrangement-review.ts): no effect settings. */
  arrangement?: boolean;
}> = ({ region, arrangement = false }) => {
  const setLedRegion = useWavesurferStore((s) => s.setLedRegion);
  const ledRegions = useWavesurferStore((s) => s.ledRegions);
  const devices = useQuery(trpc.wledListDevices.queryOptions());
  const catalog = useShowCatalog();
  /** Connected strips whose firmware can't show a part of a spread effect. */
  const oldStrips = (useQuery(trpc.wledHealth.queryOptions()).data ?? [])
    .filter((d) => d.connected && !d.windows)
    .map((d) => d.name);
  const groups = useQuery(trpc.stripGroups.queryOptions()).data ?? [];
  const group = groups.find((g) => g.id === region.stripGroup);
  // the picker's previews in the song's main color (its second color as the second one)
  const songColors = useSongColors(region.songId);
  const kept = useQuery(trpc.songSettings.queryOptions({ songId: region.songId })).data?.palette;
  const previewColors = useMemo<[Rgb, Rgb, Rgb] | undefined>(() => {
    const pair = bankPalette(Object.values(ledRegions), songColors, kept);
    return pair ? [pair[0], [0, 0, 0], pair[1]] : undefined;
  }, [ledRegions, songColors, kept]);
  const upsert = useMutation(trpc.ledUpsertRegion.mutationOptions());

  /** The edit waiting to be saved. */
  const waiting = useRef<{ id: string; timer: ReturnType<typeof setTimeout>; save: () => void }>(
    null
  );
  const flush = () => {
    if (!waiting.current) return;
    clearTimeout(waiting.current.timer);
    const { save } = waiting.current;
    waiting.current = null;
    save();
  };
  // the editor closes (nothing selected, another song): the last edit is still saved
  useEffect(() => flush, []);

  const effects = useMemo(
    () =>
      catalog.data
        ? sortedEffects(catalog.data.effects, catalog.data.fxdata, catalog.data.is2D)
        : [],
    [catalog.data]
  );

  /** The last key changed a closed dropdown (arrows, letters): the next one is for it too. */
  const stepping = useRef(false);
  const leaveDropdown = () => {
    if (!stepping.current) focusPlayer();
  };

  /** A dropdown's pick: the player's shortcuts work again after it. */
  const pick = (patch: Partial<LedRegion>) => {
    update(patch);
    leaveDropdown();
  };

  const update = (patch: Partial<LedRegion>) => {
    // a linked copy's look is its original's: changing it unlinks the copy (undo links it back)
    const unlinks =
      !!region.parentId && Object.keys(patch).some((k) => LOOK_KEYS.includes(k as keyof LedRegion));
    const next = { ...region, ...patch, ...(unlinks && { parentId: undefined }) };
    // a new period needs a new phase to stay on the bars
    if (patch.effect) {
      const { fx, period, periodFit } = region.effect;
      const { effect } = patch;
      // another effect or speed doesn't go on from the other half of a split region
      if (effect.fx !== fx || effect.period !== period || effect.periodFit !== periodFit)
        next.effect = { ...effect, startCycle: undefined };
      const { beatTimesMs, barTimesMs } = useWavesurferStore.getState();
      next.effect = alignToBars(next.effect, next.startMs, beatTimesMs, barTimesMs[0]);
    }
    setLedRegion(next);
    if (unlinks) {
      const from = useWavesurferStore.getState().ledRegions[region.parentId!]?.label;
      const undoIt = undoOfEdit();
      toast(`Unlinked from "${from ?? "its original"}": this copy has its own look now`, {
        action: {
          label: "Undo",
          onClick: () => void (undoIt() || toast("Other edits came after it: go back with Ctrl+Z"))
        }
      });
    }
    // another region's edit is saved, this one's earlier one replaced
    if (waiting.current && waiting.current.id !== next.id) flush();
    if (waiting.current) clearTimeout(waiting.current.timer);
    const player = useWavesurferStore.getState().ws;
    const save = () => {
      // as it is now (other edits may have been saved since); not when deleted
      const now = player ? regionsOf(player)[next.id] : next;
      if (now) upsert.mutate(now);
    };
    const timer = setTimeout(() => {
      waiting.current = null;
      save();
      // Only send to the device when live preview is on. While playing, the
      // backend scheduler owns the strip, so never preview then.
      const { ws, livePreview } = useWavesurferStore.getState();
      if (livePreview && !ws?.isPlaying()) {
        previewRegion(next);
      }
    }, SEND_DEBOUNCE_MS);
    waiting.current = { id: next.id, timer, save };
  };

  /**
   * Through all strips a cycle covers more ground in the same time: a short
   * period looks hectic there, so a longer one is offered (never set by itself).
   */
  const setSpread = (value: string) => {
    const spread = value === "flow" || value === "step" ? value : undefined;
    update({ spread });
    const { period, periodFit } = region.effect;
    if (spread !== "flow" || !period || periodFit || period >= FLOW_BEATS) return;
    if (region.automation?.period) return;
    toast(`One cycle now runs through all strips in ${period} beat${period === 1 ? "" : "s"}`, {
      action: {
        label: `Use ${FLOW_BEATS} beats`,
        onClick: () => {
          // the region as it is by then (another one may be selected)
          const { ledRegions: all, beatTimesMs, barTimesMs } = useWavesurferStore.getState();
          const now = all[region.id];
          if (!now) return;
          const effect = { ...now.effect, period: FLOW_BEATS, startCycle: undefined };
          const next = {
            ...now,
            effect: alignToBars(effect, now.startMs, beatTimesMs, barTimesMs[0])
          };
          setLedRegion(next);
          upsert.mutate(next);
        }
      }
    });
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
  /** The strip plays another effect than the region was made with, or the app can't draw it. */
  const issue = effectIssue(region, catalog.data);

  // a linked copy shows its original's look: an edit here unlinks it (update)
  const original = region.parentId ? ledRegions[region.parentId] : undefined;

  return (
    // label above a 32px control = 52px a line; fields shrink, then wrap in a narrow column
    <div
      className="flex flex-wrap items-end text-sm gap-x-2 gap-y-2"
      onPointerDownCapture={() => (stepping.current = false)}
      onKeyDownCapture={(e) => {
        const opens = e.altKey || ["Enter", " ", "F4"].includes(e.key);
        stepping.current = e.target instanceof HTMLSelectElement && !opens && !isPicking(e.target);
      }}
    >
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

      {!arrangement && catalog.isLoading && <Spinner className="size-5" />}
      {!arrangement && catalog.isError && (
        <div className="text-destructive">Strip unreachable: {catalog.error.message}</div>
      )}

      {!arrangement && catalog.data && (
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
                // a plain region's color only tells it apart: its first effect gets the song's
                const plain = isPlain(region) && !isNeutral(region.effect.col[0]);
                const effect = {
                  ...withPeriod(effectWithDefaults(catalog.data.fxdata[id], id, region.effect), id),
                  ...(plain && id !== region.effect.fx && previewColors && { col: previewColors }),
                  // the one picked, also with the strip off or a name it doesn't have before
                  fxName: catalog.data.effects[id]
                };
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
                    <h3 className="text-xs font-semibold text-muted-foreground">Effect options</h3>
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
          {/* upper layers add light (screen) or darken what is under them (multiply) */}
          {!!region.layer && (
            <Field label="Blend">
              <NativeSelect
                aria-label="Blend"
                title="Add light: the layer shines over the ones under it. Darken: it dims or cuts them (white = untouched, black = cut), as strongly as its brightness."
                value={region.effect.blend ?? "light"}
                onChange={(e) =>
                  pick({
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
          )}{" "}
        </>
      )}

      <Field
        label="Strips"
        note={
          region.stripGroup &&
          !group?.onStage && (
            <FieldWarning
              text="plays on all"
              title={
                group
                  ? `No strip of this stage is in "${group.name}": the region plays on every strip here`
                  : "Its strip group was deleted: the region plays on every strip"
              }
            />
          )
        }
      >
        <NativeSelect
          aria-label="Strips"
          title="Which strips play this region. Make groups with Groups in Edit stage."
          value={region.stripGroup ?? ""}
          onChange={(e) => pick({ stripGroup: e.target.value || undefined })}
        >
          <option value="">All strips</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
          {region.stripGroup && !group && <option value={region.stripGroup}>Deleted group</option>}
        </NativeSelect>
      </Field>
      {!arrangement && (
        <Field
          label="Spread"
          note={
            // regular WLED effects keep their own state on each strip: they can't be spread
            region.spread && !(region.effect.clock && region.effect.period) ? (
              <FieldWarning
                text="this effect can't"
                title="Only Fest and Beat effects can spread over the strips: this one plays whole on each"
              />
            ) : (
              region.spread &&
              oldStrips.length > 0 && (
                <FieldWarning
                  text="old firmware"
                  title={`Plays whole on ${oldStrips.join(", ")} until its firmware is updated`}
                />
              )
            )
          }
        >
          <NativeSelect
            aria-label="Spread"
            title="Each: every strip plays the whole effect. Flow: one effect runs through all strips. Step: every strip is one big pixel, light jumps from strip to strip."
            value={region.spread ?? "each"}
            onChange={(e) => {
              setSpread(e.target.value);
              leaveDropdown();
            }}
          >
            <option value="each">Each strip</option>
            <option value="flow">Flow through strips</option>
            <option value="step">Step by strip</option>
          </NativeSelect>
        </Field>
      )}
      <Field label="Layer">
        <NativeSelect
          aria-label="Layer"
          title="Regions on different layers may overlap: the strip blends them (screen)"
          value={region.layer ?? 0}
          onChange={(e) => pick({ layer: Number(e.target.value) || undefined })}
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
export const SelectedRegionEditor: FC<{ arrangement?: boolean }> = ({ arrangement }) => {
  const region = useWavesurferStore((s) =>
    s.selectedRegion ? s.ledRegions[s.selectedRegion.id] : undefined
  );

  // With live preview on, selecting another region shows its effect on the device.
  useEffect(() => {
    const { livePreview, ws } = useWavesurferStore.getState();
    if (!livePreview || !region || ws?.isPlaying()) return;
    previewRegion(region);
    // Only on selection change; edits preview through RegionEditor.
  }, [region?.id]);

  // the hint keeps the editor's last height, so the waveform below doesn't jump when
  // the selection empties (and back when a region is picked again)
  const editor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const height = editor.current?.offsetHeight;
    if (!height || height === lastEditorHeight) return;
    lastEditorHeight = height;
    localStorage.setItem(EDITOR_HEIGHT_KEY, String(height));
  });

  return region ? (
    <div ref={editor}>
      <RegionEditor region={region} arrangement={arrangement} />
    </div>
  ) : (
    <div
      className="flex items-end pb-1 text-sm truncate text-muted-foreground"
      style={{ minHeight: lastEditorHeight }}
      title="Select a region to edit it."
    >
      Select a region to edit it.
    </div>
  );
};

const EDITOR_HEIGHT_KEY = "ledroom.regionBarHeight";
/**
 * Height (px) of the region editor when last shown, kept across songs and restarts: the first
 * click on a region must not push the waveform away from under the pointer.
 */
let lastEditorHeight = Number(localStorage.getItem(EDITOR_HEIGHT_KEY)) || 52; // one line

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
      wide ? "flex-[2_1_10rem]" : "flex-[1_1_7rem]"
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
    <div className="flex flex-wrap items-end gap-2 empty:hidden">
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
                [region.id, ...others]
                  .filter((r) => ledRegions[r])
                  .map((r) => ({ ...ledRegions[r], groupId: id })),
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
  // changed from elsewhere (undo)
  const [shown, setShown] = useState(label);
  if (shown !== label) {
    setShown(label);
    if (draft.trim() !== label) setDraft(label);
  }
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
