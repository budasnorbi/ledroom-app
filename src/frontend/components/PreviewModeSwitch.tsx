import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, trpc } from "@render/utils/trpc";
import { FC } from "react";
import { LucideLightbulb, LucideMonitor, LucidePowerOff, type LucideIcon } from "lucide-react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { Segmented } from "./ui/segmented";
import { previewAnchor } from "../utils/preview-anchor";

/**
 * Show modes, for playback and editing alike:
 *  - off:   nothing is sent to the devices; segments the app lit are switched off
 *  - app:   effects run on the device with its LED output muted (watch the Stage view)
 *  - strip: effects run on the device and the strip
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
      "Watch the show in the Stage panel only; the LED strips stay dark. Needs the festival_fx usermod on the strips."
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
  const { selectedRegion, ledRegions, livePreview, setLivePreview, setPreviewClock } =
    useWavesurferStore();
  const output = useQuery(trpc.wledGetOutput.queryOptions());
  const setOutput = useMutation(
    trpc.wledSetOutput.mutationOptions({
      onSuccess: (enabled) =>
        queryClient.setQueryData(trpc.wledGetOutput.queryKey(undefined), enabled)
    })
  );
  const preview = useMutation(trpc.wledPreview.mutationOptions());
  const setEnabled = useMutation(trpc.ledSetEnabled.mutationOptions());

  const outputOn = output.data ?? true;
  const mode: PreviewMode = !livePreview ? "off" : outputOn ? "strip" : "app";

  const setMode = (next: PreviewMode) => {
    if (next === mode) return;
    const outputWanted = next !== "app";
    if (outputWanted !== outputOn) setOutput.mutate({ enabled: outputWanted });
    setLivePreview(next !== "off");
    // Off stops the whole show: playback effects as well as previews.
    setEnabled.mutate({ enabled: next !== "off" });
    if (next === "off") {
      setPreviewClock(null);
    } else if (!livePreview) {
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
