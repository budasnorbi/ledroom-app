import { useRef } from "react";
import { setVolume, useVolume } from "../volume";

/** One volume slider for all SoundCloud players. Click the icon to mute / unmute. */
export function VolumeControl() {
  const volume = useVolume();
  const lastAudible = useRef(volume || 70);
  const icon = volume === 0 ? "🔇" : volume < 40 ? "🔈" : volume < 75 ? "🔉" : "🔊";

  return (
    <div className="flex items-center gap-2 text-sm text-foreground">
      <button
        aria-label={volume === 0 ? "Unmute" : "Mute"}
        className="w-7 text-lg leading-none"
        onClick={() => {
          if (volume > 0) {
            lastAudible.current = volume;
            setVolume(0);
          } else setVolume(lastAudible.current);
        }}
      >
        {icon}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        value={volume}
        aria-label="Volume"
        onChange={(e) => setVolume(Number(e.target.value))}
        className="w-24 accent-primary sm:w-32"
      />
      <span className="hidden w-8 tabular-nums text-xs text-muted-foreground sm:inline">{volume}%</span>
    </div>
  );
}
