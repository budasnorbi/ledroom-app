import { trpc } from "@render/utils/trpc";
import { FC, useEffect, useRef } from "react";
import WaveSurfer from "wavesurfer.js";
import Minimap from "wavesurfer.js/dist/plugins/minimap";
import Regions, { Region } from "wavesurfer.js/dist/plugins/regions";
import Zoom from "wavesurfer.js/dist/plugins/zoom";
import WebAudioPlayer from "wavesurfer.js/dist/webaudio.js";
import { useWavesurferStore } from "../store/wavesurfer.store";
import TimelinePatched from "../utils/timeline-patched";
import { Spinner } from "./ui/spinner";

const MIN_PX_PER_SEC = 100;

interface Props {
  songId: string;
}

export const WavesurferPlayer: FC<Props> = ({ songId }) => {
  const song = trpc.getSong.useQuery({ ID: songId });

  const containerRef = useRef<HTMLDivElement>(null);
  const { setWs, setRegionsPlugin, setSelectedRegion, destroy } = useWavesurferStore();

  useEffect(() => {
    if (!containerRef.current || !song.data) return;

    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: "rgba(232, 118, 26, 1)",
      progressColor: "rgba(232, 118, 26, 0.5)",
      minPxPerSec: MIN_PX_PER_SEC,
      media: new WebAudioPlayer() as unknown as HTMLMediaElement,
      url: song.data.url,
      autoCenter: false
    });

    const minimapPlugin = Minimap.create({
      height: 20,
      waveColor: "#ddd",
      progressColor: "#999"
    });

    const zoomPlugin = Zoom.create({
      scale: 0.05,
      maxZoom: MIN_PX_PER_SEC
    });

    const regionsPlugin = Regions.create();

    const beatInterval = 60 / song.data.beatGrid.bpm;
    const timeOffset = (song.data.beatGrid.startOffsetMs - song.data.encoderDelayMs) / 1000;

    const timelinePlugin = TimelinePatched.create({
      timeInterval: beatInterval,
      height: 128,
      timeOffset: timeOffset,
      primaryLabelInterval: beatInterval * 4,
      secondaryLabelInterval: beatInterval,
      primaryColor: "black",
      secondaryColor: "rgba(0, 0, 0, 0.25)",
      formatTimeCallback: () => "",
      insertPosition: "beforebegin"
    });

    // PLUGINS
    ws.registerPlugin(zoomPlugin);
    ws.registerPlugin(minimapPlugin);
    ws.registerPlugin(timelinePlugin);
    ws.registerPlugin(regionsPlugin);

    setWs(ws);
    setRegionsPlugin(regionsPlugin);

    const setTimelineOpacity = (minPxPerSec: number) => {
      const stepsOut = Math.log(100 / minPxPerSec) / Math.log(1.05);
      const opacity = Math.max(0, Math.min(1, 1 - stepsOut / 20));
      timelinePlugin.setOptions({
        primaryColor: `rgba(0, 0, 0, ${opacity.toFixed(3)})`,
        secondaryColor: `rgba(0, 0, 0, ${(opacity === 0 ? 0 : opacity * 0.25).toFixed(3)})`
      });
    };

    setTimelineOpacity(MIN_PX_PER_SEC);
    ws.on("zoom", setTimelineOpacity);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
        ws.playPause();
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    const snapToBeat = (timeS: number): number => {
      const beats = song.data.beatGrid.beats;
      const encoderDelayMs = song.data.encoderDelayMs;

      let closest = beats[0];
      let minDiff = Infinity;

      for (const beat of beats) {
        const beatTimeS = (beat.offsetMs - encoderDelayMs) / 1000;
        const diff = Math.abs(beatTimeS - timeS);
        if (diff < minDiff) {
          minDiff = diff;
          closest = beat;
        }
      }

      return (closest.offsetMs - encoderDelayMs) / 1000;
    };

    const selectRegion = (region: Region) => {
      if (useWavesurferStore.getState().selectedRegion?.id === region.id) {
        return;
      }
      setSelectedRegion(region);
    };

    let handleType: "both" | "left" | "right" | undefined;
    let leftHandleInitValue = 0;
    let rightHandleInitValue = 0;

    regionsPlugin.on("region-updated", (region) => {
      const beatInterval = 60 / song.data.beatGrid.bpm;
      const beatOffset = (song.data.beatGrid.startOffsetMs - song.data.encoderDelayMs) / 1000;

      const snap = (time: number) =>
        Math.round((time - beatOffset) / beatInterval) * beatInterval + beatOffset;

      let start: number;
      let end: number;

      switch (handleType) {
        case "both": {
          const width = rightHandleInitValue - leftHandleInitValue;
          start = snap(region.start);
          end = start + width;
          break;
        }
        case "left": {
          start = snap(region.start);
          end = region.end;
          if (start >= end) start = end - beatInterval;
          break;
        }
        case "right": {
          start = region.start;
          end = snap(region.end);
          if (end <= start) end = start + beatInterval;
          break;
        }
        default:
          return;
      }

      handleType = undefined;
      region.setOptions({ start, end });
    });

    ws.on("dblclick", () => {
      const currentTime = ws.getCurrentTime();

      const allRegion = regionsPlugin.getRegions();
      const barWidth = (60 / song.data.beatGrid.bpm) * 4;

      if (allRegion.some((region) => currentTime >= region.start && currentTime <= region.end)) {
        return;
      }

      const snappedTime = snapToBeat(currentTime);

      const randomColor = () => {
        const h = Math.floor(Math.random() * 360);
        return `hsla(${h}, 70%, 60%, 0.3)`;
      };

      const region = regionsPlugin.addRegion({
        start: snappedTime,
        end: snappedTime + barWidth,
        color: randomColor(),
        drag: true,
        resize: true
      });
      selectRegion(region);

      region.on("click", () => selectRegion(region));
      region.element?.addEventListener("mousedown", () => {
        leftHandleInitValue = region.start;
        rightHandleInitValue = region.end;
        if (!handleType) handleType = "both";
      });

      const handles = region.element?.querySelectorAll<HTMLDivElement>("div") ?? [];

      handles[0]?.addEventListener("mousedown", () => {
        if (!handleType) handleType = "left";
      });
      handles[1]?.addEventListener("mousedown", () => {
        if (!handleType) handleType = "right";
      });
    });

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      destroy();
    };
  }, [song.data]);

  if (song.isLoading) {
    return (
      <div className="flex items-center justify-center w-full h-25">
        <Spinner className="size-8" />
      </div>
    );
  }

  if (song.isError) {
    return <div>error</div>;
  }

  return (
    <div>
      <div ref={containerRef} />
    </div>
  );
};
