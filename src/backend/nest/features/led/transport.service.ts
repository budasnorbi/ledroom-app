import { Injectable } from "@nestjs/common";
import { performance } from "perf_hooks";
import { BeatGrid } from "../rekordbox-analysis-parser/rekordbox-analysis.type";
import { TransportState, TransportStatus } from "./led.types";

/**
 * Main-process virtual transport clock — the master clock for the render loop.
 *
 * The renderer's wavesurfer playback drives it via play/pause/seek, and corrects
 * drift with periodic {@link sync} calls. While playing, {@link currentTimeMs}
 * is interpolated from a wall-clock anchor so the render loop reads a smooth,
 * monotonic time between renderer updates.
 *
 * All times are in the AUDIO domain (ms of decoded playback, i.e. wavesurfer
 * currentTime * 1000) so beat-grid offsets must be encoder-delay corrected.
 */
/** Sync differences (ms) up to this are corrected gradually; larger ones at once. */
const SYNC_SNAP_MS = 50;
/** Share of a small sync difference corrected per sync report. */
const SYNC_GAIN = 0.3;

@Injectable()
export class TransportService {
  private status: TransportStatus = "stopped";

  /** Transport time captured at the last anchor point. */
  private anchorTimeMs = 0;
  /** performance.now() captured at the last anchor point. */
  private anchorWallMs = 0;

  private bpm = 120;

  /** Load the beat grid for the active song. Resets the clock to stopped@0. */
  loadGrid(grid: BeatGrid): void {
    this.bpm = grid.bpm || 120;
    this.stop();
  }

  play(fromMs?: number): void {
    if (fromMs !== undefined) this.anchorTimeMs = fromMs;
    else this.anchorTimeMs = this.currentTimeMs();
    this.anchorWallMs = performance.now();
    this.status = "playing";
  }

  pause(): void {
    this.anchorTimeMs = this.currentTimeMs();
    this.anchorWallMs = performance.now();
    this.status = "paused";
  }

  stop(): void {
    this.anchorTimeMs = 0;
    this.anchorWallMs = performance.now();
    this.status = "stopped";
  }

  seek(timeMs: number): void {
    this.anchorTimeMs = timeMs;
    this.anchorWallMs = performance.now();
  }

  /**
   * Re-anchor to an authoritative time reported by the renderer's audio clock.
   * Keeps the main clock locked to what the user actually hears. While playing,
   * small differences (timing noise of the report, slow clock drift) are corrected
   * in steps of SYNC_GAIN, so the clock never jumps for them; large ones (a missed
   * seek) are applied at once.
   */
  sync(timeMs: number): void {
    const now = this.currentTimeMs();
    const drift = timeMs - now;
    this.anchorTimeMs =
      this.status === "playing" && Math.abs(drift) < SYNC_SNAP_MS
        ? now + drift * SYNC_GAIN
        : timeMs;
    this.anchorWallMs = performance.now();
  }

  currentTimeMs(): number {
    if (this.status === "playing") {
      return this.anchorTimeMs + (performance.now() - this.anchorWallMs);
    }
    return this.anchorTimeMs;
  }

  getBpm(): number {
    return this.bpm;
  }

  getState(): TransportState {
    return { status: this.status, timeMs: this.currentTimeMs() };
  }

  isPlaying(): boolean {
    return this.status === "playing";
  }
}
