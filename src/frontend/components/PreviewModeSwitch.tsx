import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, trpc } from "@render/utils/trpc";
import { FC } from "react";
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

const MODES: { mode: PreviewMode; label: string; title: string }[] = [
  {
    mode: "off",
    label: "Off",
    title:
      "Nothing is shown: no effects during playback or editing, in the app or on the LED strip."
  },
  {
    mode: "app",
    label: "App only",
    title:
      "Playback and edits show in the Stage view only; the LED strip stays dark. Needs the festival_fx usermod."
  },
  {
    mode: "strip",
    label: "App + Strip",
    title: "Playback and edits show in the Stage view and on the LED strip."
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
      <span className="text-muted-foreground">Preview</span>
      <Segmented<PreviewMode>
        aria-label="Preview"
        value={mode}
        onChange={setMode}
        options={MODES.map((m) => ({ value: m.mode, label: m.label, title: m.title }))}
      />
    </div>
  );
};
