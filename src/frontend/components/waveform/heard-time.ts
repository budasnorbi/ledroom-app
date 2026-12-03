import type WebAudioPlayer from "wavesurfer.js/dist/webaudio.js";

/**
 * Song time (ms) the listener hears now. The player's own time only advances in
 * audio-callback steps (~10 ms on Windows) and is ahead of the speakers by the
 * output latency (sound card, more with Bluetooth). The audio clock's output
 * timestamp gives the moment actually being played, and performance.now()
 * interpolates between callbacks, so the lights follow the sound smoothly.
 */
export function heardTimeOf(audio: WebAudioPlayer): () => number {
  const player = audio as unknown as {
    paused: boolean;
    playbackPosition: number;
    playStartTime: number;
    audioContext: AudioContext;
  };
  return () => {
    if (player.paused) return audio.currentTime * 1000;
    const ctx = player.audioContext;
    const ts = ctx.getOutputTimestamp();
    if (!ts.contextTime || ts.performanceTime === undefined) {
      const latencyS = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
      return Math.max(0, (audio.currentTime - latencyS) * 1000);
    }
    const songS =
      player.playbackPosition +
      (ts.contextTime - player.playStartTime) +
      (performance.now() - ts.performanceTime) / 1000;
    return Math.max(0, songS * 1000);
  };
}
