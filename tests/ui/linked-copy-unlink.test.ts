/** @vitest-environment jsdom */
import type { Region } from "@backend/nest/features/led/led.types";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { beforeEach, describe, expect, it } from "vitest";

const { useWavesurferStore } = await import("@render/store/wavesurfer.store");
const { resetHistory, stopHistory, undo } = await import("@render/utils/region-history");

const original: Region = {
  id: "orig",
  songId: "1",
  label: "Drop",
  startMs: 0,
  endMs: 1000,
  deviceId: "d",
  segId: 0,
  effect: DEFAULT_WLED_EFFECT,
  automation: {
    sx: [
      { t: 0, v: 10, bend: 0 },
      { t: 1000, v: 200, bend: 0 }
    ]
  }
};
const copy: Region = { ...original, id: "copy", startMs: 2000, endMs: 3000, parentId: "orig" };

describe("editing a linked copy's curve", () => {
  beforeEach(() => {
    useWavesurferStore.setState({ ledRegions: { orig: original, copy } });
    resetHistory();
    return () => stopHistory();
  });

  it("unlinks it (as AutomationLanes' update does), and undo links it back", () => {
    const store = useWavesurferStore.getState();
    const edited = {
      sx: [
        { t: 0, v: 50, bend: 0 },
        { t: 1000, v: 50, bend: 0 }
      ]
    };
    store.setLedRegion({ ...copy, parentId: undefined, automation: edited });
    expect(useWavesurferStore.getState().ledRegions.copy.parentId).toBeUndefined();
    expect(useWavesurferStore.getState().ledRegions.copy.automation).toEqual(edited);

    undo();
    const back = useWavesurferStore.getState().ledRegions.copy;
    expect(back.parentId).toBe("orig");
    expect(back.automation).toEqual(original.automation);
  });
});
