import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { performance } from "perf_hooks";
import type { DeckStateInfo, TrackState } from "rekordbox-reader";

/** One rekordbox deck as published by StemMixer (packages/rekordbox-reader). */
export interface DeckState {
  /** Channel fader, 0 (down) .. 1 (up). */
  fader: number;
  /** Track position in ms at `readAt` (see deckTimeMs for the current position). */
  timeMs: number;
  /** Current (pitched) BPM. */
  bpm: number;
  /** Audio is running (false when paused or the track has played to its end). */
  playing: boolean;
  /** djmdContent.ID of the loaded track, as a string like the rest of the app (null = none). */
  songId: string | null;
  low: number;
  mid: number;
  high: number;
  /**
   * Color FX knob, -1 (left) .. 0 (center) .. 1 (right). 0 while the reader
   * doesn't report it (its valid bit is clear, e.g. no COLOR FX panel).
   */
  cfx: number;
  /** performance.now() of the reading. */
  readAt: number;
  /** Playback speed measured between readings (1 = normal; follows pitch). */
  rate: number;
  /** Speed the tempo slider sets (1 = normal), exact; missing while the reader doesn't report it. */
  pitch?: number;
}

/** Decks the app follows (the reader publishes 4). */
const DECKS = 2;
/**
 * DeckStateInfo.valid bits (rekordbox-reader's DeckStateValid; repeated here so
 * the native addon is only loaded at runtime, in onModuleInit).
 */
const VALID = {
  position: 1 << 0,
  bpm: 1 << 1,
  pitch: 1 << 2,
  contentId: 1 << 3,
  playing: 1 << 4,
  fader: 1 << 5,
  eqHi: 1 << 7,
  eqMid: 1 << 8,
  eqLow: 1 << 9,
  cfx: 1 << 10
} as const;
/** Readings closer than this don't update the measured rate (ms of wall time). */
const RATE_MIN_SPAN_MS = 40;
/** Smoothing of the measured playback rate (share of a new measurement). */
const RATE_SMOOTHING = 0.2;

/**
 * A playing deck's position moves every ~43 ms; standing still longer than this it is held
 * (a hand on the platter), and the lights hold with it.
 */
const MAX_RUN_ON_MS = 250;

/** Whether a playing deck's position stands still. */
export const deckHeld = (d: DeckState, now = performance.now()): boolean =>
  d.playing && now - d.readAt > MAX_RUN_ON_MS;

type Reader = { trackState: (cb: (state: TrackState | null) => void) => () => void };

/**
 * Follows rekordbox's decks through the native rekordbox-reader addon, which
 * reads the deck state StemMixer (installed into rekordbox) publishes in shared
 * memory. rekordbox moves its position in ~43 ms steps, so the current time is
 * extrapolated from the last reading at the measured playback rate.
 */
@Injectable()
export class DeckReaderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeckReaderService.name);
  private decks: (DeckState | null)[] = [null, null];
  private connected = false;
  private readonly listeners = new Set<() => void>();
  private unsubscribe: (() => void) | null = null;

  onModuleInit(): void {
    let reader: Reader;
    try {
      // Native addon: loaded at runtime so the app still starts without it (e.g. macOS).
      reader = require("rekordbox-reader") as Reader;
    } catch (err) {
      this.logger.warn(`rekordbox reader unavailable: ${(err as Error).message}`);
      return;
    }
    this.unsubscribe = reader.trackState((state) => this.update(state));
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** rekordbox is running and readable. */
  isConnected(): boolean {
    return this.connected;
  }

  getDecks(): (DeckState | null)[] {
    return this.decks;
  }

  /** Current position of a deck in ms, extrapolated between readings while playing. */
  deckTimeMs(index: number, now = performance.now()): number | null {
    const d = this.decks[index];
    if (!d) return null;
    return d.playing && !deckHeld(d, now) ? d.timeMs + (now - d.readAt) * d.rate : d.timeMs;
  }

  /** Deck state for the renderer, with positions as of now (it moves them on by `rate`). */
  snapshot(): DjDecksPush {
    const now = performance.now();
    return {
      connected: this.connected,
      decks: this.decks.map((d, i) =>
        d
          ? {
              songId: d.songId,
              timeMs: this.deckTimeMs(i, now) ?? d.timeMs,
              bpm: d.bpm,
              playing: d.playing,
              fader: d.fader,
              rate: deckHeld(d, now) ? 0 : d.rate
            }
          : null
      )
    };
  }

  /** Called after every reading. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private update(state: TrackState | null): void {
    if (!state) {
      if (this.connected) this.logger.log("rekordbox closed");
      this.connected = false;
      this.decks = [null, null];
      this.emit();
      return;
    }
    if (!this.connected) this.logger.log("rekordbox connected");
    this.connected = true;
    const now = performance.now();
    this.decks = this.decks.map((prev, i) =>
      i < DECKS ? this.deckFrom(state.decks[i], prev, now) : null
    );
    this.emit();
  }

  /** One deck of a reading; null without a position (no deck / not published). */
  private deckFrom(d: DeckStateInfo, prev: DeckState | null, now: number): DeckState | null {
    const has = (bit: number) => (d.valid & bit) !== 0;
    if (!has(VALID.position) || !Number.isFinite(d.positionSec)) return null;
    const timeMs = d.positionSec * 1000;
    const playing = has(VALID.playing) && d.playing;
    // playback rate from position progress (pitch), smoothed; reset on jumps and pauses
    let rate = prev?.rate ?? 1;
    if (prev && playing && prev.playing && prev.timeMs !== timeMs) {
      const span = now - prev.readAt;
      const measured = (timeMs - prev.timeMs) / span;
      if (span >= RATE_MIN_SPAN_MS && measured > 0.5 && measured < 2) {
        rate += (measured - rate) * RATE_SMOOTHING;
      }
    }
    const knob = (bit: number, v: number) => (has(bit) && Number.isFinite(v) ? v : 0.5);
    return {
      fader: has(VALID.fader) && Number.isFinite(d.fader) ? d.fader : 1,
      timeMs,
      bpm: has(VALID.bpm) && d.bpm > 0 ? d.bpm : 120,
      playing,
      songId: has(VALID.contentId) && d.contentId > 0 ? String(d.contentId) : null,
      low: knob(VALID.eqLow, d.eqLow),
      mid: knob(VALID.eqMid, d.eqMid),
      high: knob(VALID.eqHi, d.eqHi),
      // the reader reports the knob as 0..1 with 0.5 = center
      cfx: has(VALID.cfx) && Number.isFinite(d.cfx) ? Math.max(-1, Math.min(1, d.cfx * 2 - 1)) : 0,
      // keep extrapolating from the last change while the reported time stands still
      readAt: prev && prev.timeMs === timeMs && prev.playing === playing ? prev.readAt : now,
      rate,
      ...(has(VALID.pitch) && d.pitchPercent > -100 && { pitch: 1 + d.pitchPercent / 100 })
    };
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
