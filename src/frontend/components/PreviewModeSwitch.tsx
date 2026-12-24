import { useMutation } from "@tanstack/react-query";
import { trpc } from "@render/utils/trpc";
import { FC } from "react";
import { LucideLightbulb, LucideMonitor, LucidePowerOff, type LucideIcon } from "lucide-react";
import { SHOW_LIGHTS_KEY, useWavesurferStore } from "../store/wavesurfer.store";
import { useDjStore } from "../store/dj.store";
import { Segmented } from "./ui/segmented";
import { previewRegion } from "../utils/preview-anchor";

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
  const { livePreview, setLivePreview, stripsOn, setStripsOn, setPreviewClock } =
    useWavesurferStore();
  const previewAt = useMutation(trpc.ledPreviewAt.mutationOptions());
  const setEnabled = useMutation(trpc.ledSetEnabled.mutationOptions());

  const mode: PreviewMode = !livePreview ? "off" : stripsOn ? "strip" : "app";

  const setMode = (next: PreviewMode) => {
    if (next === mode) return;
    localStorage.setItem(SHOW_LIGHTS_KEY, next);
    setLivePreview(next !== "off");
    setStripsOn(next === "strip");
    // Only "Stage + LEDs" sends to the devices (playback effects as well as previews);
    // the Stage panel draws the show itself.
    if (next === "off") setPreviewClock(null);
    // the frame after the switch: the backend drops it while the lights are off
    setEnabled.mutate(
      { enabled: next === "strip" },
      { onSuccess: () => next !== "off" && showPaused(next === "strip") }
    );
  };

  /** Paused: the moment the stage shows, else the selected region or the one at the playhead. */
  const showPaused = (onStrips: boolean) => {
    const { ws, previewClock, selectedRegion, ledRegions } = useWavesurferStore.getState();
    if (!ws || ws.isPlaying() || useDjStore.getState().enabled) return;
    if (previewClock) {
      if (onStrips) previewAt.mutate({ timeMs: previewClock.atMs });
      return;
    }
    const t = ws.getCurrentTime() * 1000;
    const region =
      (selectedRegion && ledRegions[selectedRegion.id]) ??
      Object.values(ledRegions).find((r) => !r.hidden && t >= r.startMs && t < r.endMs);
    if (region) previewRegion(region);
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
