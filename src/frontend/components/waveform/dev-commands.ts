import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import { useDjStore } from "../../store/dj.store";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { formatSongTime } from "../../utils/region-span";
import type { focusLoop } from "./focus-loop";

const logError = (err: unknown) => console.error(err);

/**
 * Development control (src/backend/dev-control.ts): Claude loops a region (as the L key)
 * or goes to an exact moment, playing on or held still for a look or a photo. Returns the cleanup.
 */
export function devCommands(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  { toggleLoop, stopLoop }: ReturnType<typeof focusLoop>,
  previewAt: (atMs: number) => void
): (() => void) | undefined {
  return window.electron.onDevCommand?.((command) => {
    const state = useWavesurferStore.getState();
    const dark = state.livePreview ? "" : " (show lights are off: the strip stays dark)";
    if (command.name === "loop") {
      if (!command.regionId) {
        stopLoop();
        return "loop off";
      }
      const region = regionsPlugin.getRegions().find((r) => r.id === command.regionId);
      if (!region) return `region ${command.regionId} is not in the open song`;
      if (state.loopRegionId !== command.regionId) toggleLoop(region);
      const label = state.ledRegions[command.regionId]?.label ?? "";
      return `looping "${label}" ${formatSongTime(region.start * 1000)}-${formatSongTime(region.end * 1000)}${dark}`;
    }
    if (command.name !== "seek") return `${command.name}: done by the app, not the window`;
    if (useDjStore.getState().enabled)
      return "DJ mode is on: rekordbox moves the playhead, not this player";
    const timeS = Math.min(command.ms / 1000, ws.getDuration());
    if (!command.play && ws.isPlaying()) ws.pause();
    // already there: setTime fires no seek event, so send the held frame here
    const unmoved = Math.abs(ws.getCurrentTime() - timeS) < 0.001;
    ws.setTime(timeS);
    if (unmoved && !command.play && !ws.isPlaying()) previewAt(timeS * 1000);
    if (command.play && !ws.isPlaying()) ws.play().catch(logError);
    const onAir = Object.values(state.ledRegions)
      .filter((r) => !r.hidden && command.ms >= r.startMs && command.ms < r.endMs)
      .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0));
    const regions =
      onAir.map((r) => `layer ${(r.layer ?? 0) + 1} "${r.label}"`).join(", ") || "no region";
    return `${command.play ? "playing from" : "holding"} ${formatSongTime(timeS * 1000)} · on air: ${regions}${dark}`;
  });
}
