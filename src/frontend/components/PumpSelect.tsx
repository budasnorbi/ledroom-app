import {
  AUDIO_SIGNAL_LABELS,
  type AudioBri,
  type AudioSignal
} from "@backend/nest/features/led/audio-signals";
import type { WledEffect } from "@backend/nest/features/led/led.types";
import { FC } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { NativeSelect } from "./ui/native-select";

/** Signals offered for pumping: the ones that read clearly on a strip. */
const PUMP_SIGNALS: AudioSignal[] = ["kick", "bass", "drums", "vocals"];
/** How a region pumps: full swing down to a dim floor, a short fall-back after each hit. */
const PUMP: Omit<AudioBri, "signal"> = { amount: 1, floor: 0.15 };
const PUMP_RELEASE_MS = 120;

interface Props {
  effect: WledEffect;
  onChange: (effect: WledEffect) => void;
}

/**
 * One choice for the song's audio (audio-signals.ts): the signal the region's
 * brightness pumps with, or nothing. Amount, floor and release are fixed; audio
 * effects (Fest Audio …) render their catalog signals on their own.
 */
export const PumpSelect: FC<Props> = ({ effect, onChange }) => {
  const signal = effect.audio?.bri?.signal ?? "";
  // a signal set before this choice existed stays listed
  const signals =
    signal && !PUMP_SIGNALS.includes(signal) ? [...PUMP_SIGNALS, signal] : PUMP_SIGNALS;
  // signals the song has levels for: the others would pump nothing (said so, not offered)
  const songAudio = useWavesurferStore((s) => s.songAudio);
  const known = (s: AudioSignal) => !!songAudio?.[s]?.length;
  const none = !signals.some(known);
  return (
    <NativeSelect
      aria-label="Pump with"
      title={
        none
          ? "This song has no audio levels yet (they are computed when it opens): nothing to pump with"
          : "The region's brightness pumps with this part of the song"
      }
      value={signal}
      onChange={(e) => {
        const picked = e.target.value as AudioSignal | "";
        const { bri: _bri, releaseMs: _release, ...rest } = effect.audio ?? {};
        const audio = picked
          ? { ...rest, bri: { ...PUMP, signal: picked }, releaseMs: PUMP_RELEASE_MS }
          : rest;
        onChange({ ...effect, audio: Object.keys(audio).length ? audio : undefined });
      }}
    >
      <option value="">Off</option>
      {signals.map((s) => (
        <option key={s} value={s} disabled={!known(s) && s !== signal}>
          {known(s) ? AUDIO_SIGNAL_LABELS[s] : `${AUDIO_SIGNAL_LABELS[s]} (no audio)`}
        </option>
      ))}
    </NativeSelect>
  );
};
