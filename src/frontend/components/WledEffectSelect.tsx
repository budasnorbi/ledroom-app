import type { Rgb } from "@backend/nest/features/led/led.types";
import type { EffectEntry } from "@render/utils/wled-fxdata";
import { isClockEffect } from "@render/utils/wled-timing";
import {
  EFFECT_GROUPS,
  effectGroup,
  hiddenInPicker
} from "@backend/nest/features/led/effect-catalog";
import { FC, useMemo } from "react";
import { EffectPreview } from "./EffectPreview";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList
} from "./ui/combobox";

interface EffectGroup {
  value: string;
  items: EffectEntry[];
}

interface Props {
  effects: EffectEntry[];
  /** Device fxdata by effect id: default settings for the previews. */
  fxdata: string[];
  /** Colors of the previews (the song's): effect color, background, second color. */
  previewColors?: [Rgb, Rgb, Rgb];
  value: number;
  onChange: (fxId: number) => void;
}

/** WLED's Solid effect (FX_MODE_STATIC). */
const SOLID_FX = 0;

/**
 * Searchable effect picker with a moving preview per effect. Only beat-synced effects (festival_fx usermod: Fest
 * and Beat effects) are offered, plus Solid (no timing, new regions start with
 * it): stock WLED effects drift against the music. A region that still uses a
 * stock effect keeps it, listed on its own.
 */
export const WledEffectSelect: FC<Props> = ({
  effects: all,
  fxdata,
  previewColors,
  value,
  onChange
}) => {
  // the usermod's "Fest " name prefix only says where an effect comes from: not shown
  const effects = useMemo(
    () => all.map((e) => ({ ...e, label: e.label.replace(/^Fest /, "") })),
    [all]
  );
  const groups = useMemo<EffectGroup[]>(() => {
    // beat-synced effects by kind (calm, shapes, hits, …), each kind sorted by name;
    // duplicates of another effect only while the region uses them
    const synced = new Map<string, EffectEntry[]>(EFFECT_GROUPS.map((g) => [g, []]));
    for (const e of effects) {
      if (!isClockEffect(e.name) || (hiddenInPicker(e.name) && e.id !== value)) continue;
      synced.get(effectGroup(e.name))!.push(e);
    }
    const solid = effects.filter((e) => e.id === SOLID_FX);
    const current = effects.filter(
      (e) => e.id === value && e.id !== SOLID_FX && !isClockEffect(e.name)
    );
    return [
      { value: "Current (not beat-synced)", items: current },
      { value: "Static", items: solid },
      ...[...synced].map(([group, items]) => ({
        value: group,
        items: items.sort((a, b) => a.label.localeCompare(b.label))
      }))
    ].filter((g) => g.items.length > 0);
  }, [effects, value]);

  const selected = effects.find((e) => e.id === value) ?? null;

  return (
    <Combobox
      items={groups}
      value={selected}
      onValueChange={(e: EffectEntry | null) => {
        if (e) onChange(e.id);
      }}
      itemToStringLabel={(e: EffectEntry) => e.label}
      isItemEqualToValue={(a: EffectEntry, b: EffectEntry) => a.id === b.id}
    >
      <ComboboxInput placeholder="Search effects…" />
      {/* wider than the input: room for the name and a long preview strip */}
      <ComboboxContent className="min-w-[min(28rem,var(--available-width))]">
        <ComboboxEmpty>No effect found.</ComboboxEmpty>
        {/* taller than the default list: more effect previews at a glance */}
        <ComboboxList className="max-h-[min(36rem,var(--available-height))]">
          {(group: EffectGroup) => (
            <ComboboxGroup key={group.value} items={group.items}>
              <ComboboxLabel>{group.value}</ComboboxLabel>
              <ComboboxCollection>
                {(e: EffectEntry) => (
                  <ComboboxItem key={e.id} value={e}>
                    <span className="truncate">{e.label}</span>
                    <EffectPreview
                      id={e.id}
                      name={e.name}
                      fxdata={fxdata[e.id]}
                      colors={previewColors}
                    />
                  </ComboboxItem>
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
};
