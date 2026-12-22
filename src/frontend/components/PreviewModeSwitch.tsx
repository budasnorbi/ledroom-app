import { useMutation } from "@tanstack/react-query";
import { trpc } from "@render/utils/trpc";
import { FC, useEffect } from "react";
import { LucideLightbulb, LucideMonitor, LucidePowerOff, type LucideIcon } from "lucide-react";
import { SHOW_LIGHTS_KEY, useWavesurferStore } from "../store/wavesurfer.store";
import { Segmented } from "./ui/segmented";
import { previewAnchor } from "../utils/preview-anchor";

/**
 * Show modes, for playback and editing alike:
 *  - off:   nothing is sent to the devices; segments the app lit are switched off
 *  - app:   nothing is sent to the devices; the Stage view draws the show itself
 *  - strip: effects run on the devices and the strips
 */
type PreviewMode = "off" | "app" | "strip";

const MODES: { mode: PreviewMode; label: string; icon: LucideIcon; title: string }[] = [
  {
    mode: "off",
    label: "Off",
    icon: LucidePowerOff,
    title:
      "Lights off: no effects during playback or editing, neither in the Stage panel nor on the LED strips. After about 30 s the strips are free for Home Assistant again."
  },
  {
    mode: "app",
    label: "Stage only",
    icon: LucideMonitor,
    title:
      "Watch the show in the Stage panel only; nothing is sent to the LED strips. Only Fest and Solid effects can be drawn in the panel."
  },
  {
    mode: "strip",
    label: "Stage + LEDs",
    icon: LucideLightbulb,
    title: "The show plays in the Stage panel and on the real LED strips."
  }
];

/** Top-bar switch for where the show is shown: nowhere, in the app only, or also on the strip. */
export const PreviewModeSwitch: FC = () => {
  const {
    selectedRegion,
    ledRegions,
    livePreview,
    setLivePreview,
    stripsOn,
    setStripsOn,
    setPreviewClock
  } = useWavesurferStore();
  const preview = useMutation(trpc.wledPreview.mutationOptions());
  const setEnabled = useMutation(trpc.ledSetEnabled.mutationOptions());

  const mode: PreviewMode = !livePreview ? "off" : stripsOn ? "strip" : "app";

  // The backend starts with the show on: tell it the remembered mode once.
  useEffect(() => {
    setEnabled.mutate({ enabled: mode === "strip" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setMode = (next: PreviewMode) => {
    if (next === mode) return;
    localStorage.setItem(SHOW_LIGHTS_KEY, next);
    setLivePreview(next !== "off");
    setStripsOn(next === "strip");
    // Only "Stage + LEDs" sends to the devices (playback effects as well as previews);
    // the Stage panel draws the show itself.
    setEnabled.mutate({ enabled: next === "strip" });
    if (next === "off") {
      setPreviewClock(null);
    } else if (next === "strip") {
      // Show the selected region right away.
      const region = selectedRegion ? ledRegions[selectedRegion.id] : undefined;
      if (region?.deviceId && !useWavesurferStore.getState().ws?.isPlaying()) {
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
      }
    }
  };

  return (
    <div className="flex items-center gap-2 text-sm shrink-0">
      <span className="hidden 2xl:inline text-muted-foreground">Show lights</span>
      <Segmented<PreviewMode>
        aria-label="Show lights"
        value={mode}
        onChange={setMode}
        options={MODES.map(({ mode, label, icon: Icon, title }) => ({
          value: mode,
          label: (
            <>
              <Icon className="size-3.5" aria-hidden />
              {label}
            </>
          ),
          title
        }))}
      />
    </div>
  );
};
