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
  /** Steps at playing speed while rekordbox says the deck stands (see LOOP_STEPS). */
  loopSteps?: number;
  /** The loop the deck goes round in; not `sure` yet, it may be a jump back to a cue. */
  loop?: { startMs: number; endMs: number; sure: boolean };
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
  /** StemMixer's levels of vocals, instruments, bass and drums, 0..1 (STEM_UNITY = as recorded). */
  stems?: number[];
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
  cfx: 1 << 10,
  stems: 1 << 11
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

/**
 * In some loops, and with a hand on the platter, rekordbox says the deck doesn't play. So a deck has
 * only stopped once its position also stands still for this long: a scratch keeps its lights.
 */
const STOPPED_MS = 500;
/** Such a deck standing still for longer than this is held: a step takes ~43 ms. */
const STANDS_MS = 100;
/**
 * A loop shorter than this (a roll of 1/8 beat or less) is over in a step or two of the position:
 * the lights hold at its start.
 */
const ROLL_MS = 90;
/** How far (ms) a position may be past its loop's measured end and still be in the loop. */
const LOOP_SLACK_MS = 20;
/** Two rounds this much alike (ms, the measuring is that rough) are a loop. */
const SAME_LOOP_MS = 40;
/** A paused deck started again inside its loop: known by this many steps at playing speed. */
const LOOP_STEPS = 4;

/** Whether a deck goes round in a roll: its lights hold at the roll's start. */
export const inRoll = (d: DeckState): boolean =>
  !!d.loop?.sure && d.loop.endMs - d.loop.startMs < ROLL_MS;

/** Whether a playing deck's lights hold: its position stands still, or a roll goes round. */
export const deckHeld = (d: DeckState, now = performance.now()): boolean =>
  d.playing &&
  (inRoll(d) || now - d.readAt > (d.loopSteps === undefined ? MAX_RUN_ON_MS : STANDS_MS));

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
  private stopCheck: NodeJS.Timeout | undefined;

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
    clearTimeout(this.stopCheck);
  }

  /** rekordbox is running and readable. */
  isConnected(): boolean {
    return this.connected;
  }

  getDecks(): (DeckState | null)[] {
    return this.decks;
  }

  /**
   * Position of a deck in ms, extrapolated between readings while playing, and `aheadMs` on
   * from there. Past the end of its loop it is back at the start, as the audio will be.
   */
  deckTimeMs(index: number, now = performance.now(), aheadMs = 0): number | null {
    const d = this.decks[index];
    if (!d) return null;
    if (d.loop && inRoll(d)) return d.loop.startMs;
    const t =
      (d.playing && !deckHeld(d, now) ? d.timeMs + (now - d.readAt) * d.rate : d.timeMs) + aheadMs;
    if (!d.loop?.sure || t < d.loop.endMs) return t;
    const { startMs, endMs } = d.loop;
    return startMs + ((t - endMs) % (endMs - startMs));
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
              readMs: d.timeMs,
              bpm: d.bpm,
              playing: d.playing,
              fader: d.fader,
              // just reported standing: the cursor waits. The last step may come with the
              // report, only a second one shows that the deck goes on in a loop.
              rate: deckHeld(d, now) || (d.loopSteps ?? 2) < 2 ? 0 : d.rate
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
    clearTimeout(this.stopCheck);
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
    // the reader only calls on changes: a deck that stopped may not change any more
    if (this.decks.some((d) => d?.playing && d.loopSteps !== undefined))
      this.stopCheck = setTimeout(() => this.update(state), STOPPED_MS + 1);
    this.emit();
  }

  /** One deck of a reading; null without a position (no deck / not published). */
  private deckFrom(d: DeckStateInfo, prev: DeckState | null, now: number): DeckState | null {
    const has = (bit: number) => (d.valid & bit) !== 0;
    if (!has(VALID.position) || !Number.isFinite(d.positionSec)) return null;
    const timeMs = d.positionSec * 1000;
    const songId = has(VALID.contentId) && d.contentId > 0 ? String(d.contentId) : null;
    const reported = has(VALID.playing) && d.playing;
    let loopSteps: number | undefined;
    if (
      !reported &&
      prev?.songId === songId &&
      (prev.timeMs !== timeMs || now - prev.readAt <= STOPPED_MS)
    ) {
      const speed = (timeMs - prev.timeMs) / (now - prev.readAt);
      loopSteps = prev.loopSteps ?? 0;
      if (speed > 0.5 && speed < 2) loopSteps++;
      else if (speed > 0) loopSteps = 0; // sought by hand
    }
    const looping = loopSteps !== undefined && (prev?.playing || loopSteps >= LOOP_STEPS);
    const playing = reported || looping;
    // playback rate from position progress (pitch), smoothed; reset on jumps and pauses
    let rate = prev?.rate ?? 1;
    if (prev && playing && prev.playing && prev.timeMs !== timeMs) {
      const span = now - prev.readAt;
      const measured = (timeMs - prev.timeMs) / span;
      if (span >= RATE_MIN_SPAN_MS && measured > 0.5 && measured < 2) {
        rate += (measured - rate) * RATE_SMOOTHING;
      }
    }
    const playsOn = playing && prev?.playing && prev.songId === songId;
    // reported again: it left a loop it was reported as standing in
    const left = reported && prev?.loopSteps !== undefined;
    let loop = playsOn && !left ? prev.loop : undefined;
    if (playsOn && timeMs < prev.timeMs) {
      // went round: where it would be without the loop is past the loop's end, by less than a step
      const straightOn = prev.timeMs + (now - prev.readAt) * rate;
      const endMs = Math.max(prev.timeMs, Math.min(straightOn, loop?.endMs ?? Infinity));
      const startMs = endMs - (straightOn - timeMs);
      const again =
        !!loop &&
        Math.abs(loop.endMs - endMs) < SAME_LOOP_MS &&
        Math.abs(loop.startMs - startMs) < SAME_LOOP_MS;
      loop = { startMs, endMs, sure: looping || again };
    } else if (loop && timeMs > loop.endMs + LOOP_SLACK_MS) loop = undefined; // another loop
    const knob = (bit: number, v: number) => (has(bit) && Number.isFinite(v) ? v : 0.5);
    return {
      fader: has(VALID.fader) && Number.isFinite(d.fader) ? d.fader : 1,
      timeMs,
      bpm: has(VALID.bpm) && d.bpm > 0 ? d.bpm : 120,
      playing,
      songId,
      low: knob(VALID.eqLow, d.eqLow),
      mid: knob(VALID.eqMid, d.eqMid),
      high: knob(VALID.eqHi, d.eqHi),
      // the reader reports the knob as 0..1 with 0.5 = center
      cfx: has(VALID.cfx) && Number.isFinite(d.cfx) ? Math.max(-1, Math.min(1, d.cfx * 2 - 1)) : 0,
      // keep extrapolating from the last change while the reported time stands still
      readAt: prev && prev.timeMs === timeMs && prev.playing === playing ? prev.readAt : now,
      rate,
      ...(has(VALID.stems) && { stems: d.stems }),
      ...(loopSteps !== undefined && { loopSteps }),
      ...(loop && { loop }),
      ...(has(VALID.pitch) && d.pitchPercent > -100 && { pitch: 1 + d.pitchPercent / 100 })
    };
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
