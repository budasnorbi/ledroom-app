import { LucideVolume1, LucideVolume2, LucideVolumeX } from "lucide-react";
import { FC, useEffect, useState } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";

/** Player volume (0–1) and whether it is muted, kept per user in this browser profile. */
const VOLUME_KEY = "ledroom.volume";

const readVolume = (): { volume: number; muted: boolean } => {
  try {
    const stored = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? "null");
    if (typeof stored?.volume === "number")
      return { volume: Math.max(0, Math.min(1, stored.volume)), muted: !!stored.muted };
  } catch {
    // unreadable: the default below
  }
  return { volume: 1, muted: false };
};

/**
 * Top-bar volume of the song player: a slider and a mute button. Applied to every
 * player as it is created (a new song) and remembered across restarts.
 */
export const VolumeControl: FC = () => {
  const ws = useWavesurferStore((s) => s.ws);
  const [{ volume, muted }, setState] = useState(readVolume);

  useEffect(() => {
    ws?.setVolume(muted ? 0 : volume);
    try {
      localStorage.setItem(VOLUME_KEY, JSON.stringify({ volume, muted }));
    } catch {
      // not kept: the volume still applies until the app restarts
    }
  }, [ws, volume, muted]);

  const Icon = muted || volume === 0 ? LucideVolumeX : volume < 0.5 ? LucideVolume1 : LucideVolume2;
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      <button
        type="button"
        className="inline-flex items-center justify-center rounded-md cursor-pointer size-7 text-muted-foreground hover:bg-muted hover:text-foreground"
        title={muted ? "Unmute" : "Mute"}
        aria-label="Mute"
        aria-pressed={muted}
        onClick={() => setState({ volume, muted: !muted })}
      >
        <Icon className="size-4" />
      </button>
      <input
        type="range"
        aria-label="Volume"
        title={`Volume ${Math.round(volume * 100)} %`}
        min={0}
        max={100}
        value={Math.round((muted ? 0 : volume) * 100)}
        onChange={(e) => setState({ volume: Number(e.target.value) / 100, muted: false })}
        className="w-16 2xl:w-24 cursor-pointer accent-primary"
      />
    </div>
  );
};
