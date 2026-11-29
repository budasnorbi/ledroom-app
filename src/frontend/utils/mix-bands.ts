import { AUDIO_FPS, encodeLane, type EnvelopeFile } from "@backend/nest/features/led/audio-signals";

/** Crossovers of the mix bands (Hz): lows below LOW_HZ, highs above HIGH_HZ, mids between. */
export const LOW_HZ = 150;
export const HIGH_HZ = 2500;
/** Quietest level kept (dBFS): byte 0. Same scale as the stem envelopes. */
const FLOOR_DB = -60;

/**
 * Level envelopes of a song's mix in three bands, AUDIO_FPS frames a second,
 * in the stem envelopes' format (stem "mix": low, mid, high), so the signals
 * (audio-signals.ts) read both alike. The bands are split by two-pole low-passes
 * (12 dB/octave): lows = low-pass at LOW_HZ, highs = the signal minus a low-pass
 * at HIGH_HZ, mids = the rest. Each frame's level is its RMS in dBFS.
 */
export function mixBands(channels: Float32Array[], sampleRate: number): EnvelopeFile {
  const n = channels[0]?.length ?? 0;
  const coef = (hz: number) => 1 - Math.exp((-2 * Math.PI * hz) / sampleRate);
  const aLow = coef(LOW_HZ);
  const aHigh = coef(HIGH_HZ);
  const frameLen = sampleRate / AUDIO_FPS;
  const frames = Math.floor(n / frameLen);
  const bands = [new Uint8Array(frames), new Uint8Array(frames), new Uint8Array(frames)];
  const toByte = (sum: number, count: number) => {
    const db = 10 * Math.log10(sum / count + 1e-12);
    return Math.round(255 * Math.max(0, Math.min(1, (db - FLOOR_DB) / -FLOOR_DB)));
  };
  let l1 = 0;
  let l2 = 0;
  let h1 = 0;
  let h2 = 0;
  let sample = 0;
  for (let f = 0; f < frames; f++) {
    const to = Math.min(n, Math.round((f + 1) * frameLen));
    let sumLow = 0;
    let sumMid = 0;
    let sumHigh = 0;
    const from = sample;
    for (; sample < to; sample++) {
      let x = 0;
      for (const ch of channels) x += ch[sample];
      x /= channels.length;
      l1 += aLow * (x - l1);
      l2 += aLow * (l1 - l2);
      h1 += aHigh * (x - h1);
      h2 += aHigh * (h1 - h2);
      const high = x - h2;
      const mid = h2 - l2;
      sumLow += l2 * l2;
      sumMid += mid * mid;
      sumHigh += high * high;
    }
    const count = Math.max(1, sample - from);
    bands[0][f] = toByte(sumLow, count);
    bands[1][f] = toByte(sumMid, count);
    bands[2][f] = toByte(sumHigh, count);
  }
  return {
    fps: AUDIO_FPS,
    floorDb: FLOOR_DB,
    stems: {
      mix: { low: encodeLane(bands[0]), mid: encodeLane(bands[1]), high: encodeLane(bands[2]) }
    }
  };
}
