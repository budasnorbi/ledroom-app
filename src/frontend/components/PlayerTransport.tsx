import { LucidePause, LucidePlay } from "lucide-react";
import { FC, useEffect, useState } from "react";
import { useDjStore } from "../store/dj.store";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { cn } from "../utils/cn";
import { formatSongTime } from "../utils/region-span";
import { Button } from "./ui/button";

/** Play / pause, and where the song is: time, length and bar (Space did this unseen before). */
export const PlayerTransport: FC = () => {
  const ws = useWavesurferStore((s) => s.ws);
  const bars = useWavesurferStore((s) => s.barTimesMs);
  const djMode = useDjStore((s) => s.enabled);
  const [playing, setPlaying] = useState(false);
  const [timeS, setTimeS] = useState(0);
  const [lengthS, setLengthS] = useState(0);

  useEffect(() => {
    setLengthS(ws?.getDuration() ?? 0);
    if (!ws) return;
    setPlaying(ws.isPlaying());
    setTimeS(ws.getCurrentTime());
    const subs = [
      ws.on("play", () => setPlaying(true)),
      ws.on("pause", () => setPlaying(false)),
      ws.on("finish", () => setPlaying(false)),
      ws.on("timeupdate", (t) => setTimeS(t)),
      ws.on("ready", (d) => setLengthS(d))
    ];
    return () => subs.forEach((off) => off());
  }, [ws]);

  // bars before the playhead = the bar it is in (1-based)
  let bar = 0;
  while (bar < bars.length && bars[bar] <= timeS * 1000) bar++;

  return (
    // hidden until the song is loaded; keeps its space, so the waveform doesn't jump
    <div
      className={cn(
        "flex items-center gap-2 shrink-0 whitespace-nowrap tabular-nums text-sm",
        !lengthS && "invisible"
      )}
    >
      <Button
        size="icon"
        className="rounded-full [&_svg]:fill-current"
        onClick={() => ws?.playPause()}
        disabled={!ws || djMode}
        aria-label={playing ? "Pause" : "Play"}
        title={djMode ? "DJ mode: rekordbox plays, this player follows" : "Play / pause (Space)"}
      >
        {playing ? <LucidePause /> : <LucidePlay />}
      </Button>
      <span className="text-xl font-medium">
        {formatSongTime(timeS * 1000)}
        <span className="text-sm font-normal text-muted-foreground">
          {" "}
          / {formatSongTime(lengthS * 1000)}
        </span>
      </span>
      {bar > 0 && <span className="text-muted-foreground">Bar {bar}</span>}
    </div>
  );
};
