import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { performance } from "perf_hooks";
import { type ClockState, regionClockAt, regionEffectAt } from "./automation";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { SongAudioService } from "../song-analysis/song-audio.service";
import { withCfx } from "./cfx";
import { deckLevel } from "./deck-level";
import { DeckReaderService, DeckState } from "./deck-reader.service";
import { LedService } from "./led.service";
import { DropGuess, genericEffect } from "./generic-look";
import { LayerSegments } from "./layer-segments";
import {
  DJ_LAYER_SEGMENT_NAME,
  isAppSegment,
  regionLayerSegmentName,
  WLED_STREAM_INTERVAL_MS
} from "./led.constants";
import { Region, WledCatalog, WledDevice, WledEffect } from "./led.types";
import { NO_GRID, resolveRegions, songGrid, type SongGrid } from "./region-links";
import { playsOn, segIdsOf } from "./region-targets";
import { TimelineRepository } from "./timeline.repository";
import { WledClient } from "./wled.client";
import { withVariation } from "./variation";
import { withAudio, type AudioSegment } from "./stream-audio";
import { StreamSegment } from "./wled.stream";

/** How often the mix is evaluated (ms). Packets go out at most every WLED_STREAM_INTERVAL_MS. */
const MIX_TICK_MS = 10;
/** A device whose effect list couldn't be read is asked again after this long (ms). */
const CATALOG_RETRY_MS = 5000;
/** Regions of a song are re-read from the store at most this often (edits show up). */
const REGIONS_TTL_MS = 2000;
/**
 * Deck 2 plays on its own WLED segments over the same LEDs, named like this so
 * a later session finds and reuses them. WLED appends new segments at the end of
 * its list (json.cpp deserializeSegment), so they follow the strip's own segments.
 */
const LAYER_NAME = DJ_LAYER_SEGMENT_NAME;

/** A deck song's beat grid as DJ mode needs it. */
interface DeckGrid {
  bpm: number;
  /** First beat on rekordbox's time line (the deck position's). */
  firstBeatMs: number;
  /** For linked regions: the beats on the decoded audio's time line. */
  fit: SongGrid;
  /** How much later rekordbox's time line runs than the decoded audio's (ms). */
  encoderDelayMs: number;
}

/**
 * DJ mode: both rekordbox decks drive the strips at once. Each deck's song
 * plays its own regions at the deck's position; deck 1 renders on the regions'
 * segments, deck 2 on overlay segments covering the same LEDs, blended by WLED.
 * Each layer's brightness follows its channel fader and EQ knobs (deck-level.ts;
 * 0 while the deck isn't playing), so the lights mix like the audio. A song without a show
 * plays a generic look (generic-look.ts) on all of the strip's segments.
 */
@Injectable()
export class DeckMixService implements OnModuleDestroy {
  private readonly logger = new Logger(DeckMixService.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly regions = new Map<string, { at: number; list: Region[] }>();
  private readonly sentAt = new Map<string, number>();
  /** Test CFX values per deck, set in the app (null: the deck's knob). */
  private readonly cfxTest: (number | null)[] = [null, null];
  /** Layer segments known to be lit per host ("segId"), so they get switched off once. */
  private readonly lit = new Map<string, Set<number>>();
  /**
   * Beat grid per song (tempo, first beat, beats for linked regions, the MP3
   * encoder delay), null when it can't be read.
   */
  private readonly grids = new Map<string, DeckGrid | null>();
  /** Effect lists of the devices, for the generic look (null while asked, or the time to ask again). */
  private readonly catalogs = new Map<string, WledCatalog | null | number>();
  /** Drop guesses per deck for songs without a show. */
  private readonly drops = [new DropGuess(), new DropGuess()];

  constructor(
    private readonly reader: DeckReaderService,
    private readonly timeline: TimelineRepository,
    private readonly wled: WledClient,
    private readonly show: LedService,
    private readonly overlays: LayerSegments,
    private readonly rekordbox: RekordboxDBService,
    /** The songs' audio signals (audio effects, brightness follow); none in tests that leave it out. */
    private readonly songAudio?: SongAudioService
  ) {}

  isEnabled(): boolean {
    return this.timer !== null;
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.isEnabled()) return;
    if (enabled) {
      this.overlays.clear();
      this.timer = setInterval(() => this.tick(), MIX_TICK_MS);
      this.logger.log("DJ mode on: following rekordbox decks");
    } else {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.switchAllOff();
      this.logger.log("DJ mode off");
    }
  }

  private regionsOf(songId: string): Region[] {
    const now = performance.now();
    const cached = this.regions.get(songId);
    if (cached && now - cached.at < REGIONS_TTL_MS) return cached.list;
    // linked children take their parent's look, fitted to the song's beats once known
    const list = resolveRegions(
      this.timeline.listRegions(songId),
      this.gridOf(songId)?.fit ?? NO_GRID
    ).regions;
    this.regions.set(songId, { at: now, list });
    return list;
  }

  /**
   * A song's beat grid, read in the background on first use (undefined until
   * then). Region periods count the song's own beats, so positions follow it
   * rather than the deck's pitched tempo.
   */
  private gridOf(songId: string): DeckGrid | null | undefined {
    if (!this.grids.has(songId)) {
      this.grids.set(songId, null);
      this.rekordbox
        .getSongDetails(songId)
        .then(({ beatGrid, encoderDelayMs }) => {
          if (beatGrid.bpm > 0)
            this.grids.set(songId, {
              bpm: beatGrid.bpm,
              firstBeatMs: beatGrid.startOffsetMs,
              fit: songGrid({ ...beatGrid, encoderDelayMs }),
              encoderDelayMs
            });
        })
        .catch(() => undefined);
      return undefined;
    }
    return this.grids.get(songId);
  }

  /** A device's effect list, fetched in the background on first use (null until then). */
  private catalogOf(device: WledDevice): WledCatalog | null {
    const known = this.catalogs.get(device.host);
    if (known === undefined || (typeof known === "number" && performance.now() >= known)) {
      this.catalogs.set(device.host, null);
      this.wled
        .getCatalog(device)
        .then((catalog) => this.catalogs.set(device.host, catalog))
        .catch(() => this.catalogs.set(device.host, performance.now() + CATALOG_RETRY_MS));
      return null;
    }
    return typeof known === "object" ? known : null;
  }

  /** How far ahead (ms) a device is sent its state: measured delay + its offset. */
  private leadMs(device: WledDevice): number {
    return (this.wled.measuredDelayMs(device.host) ?? 0) + device.latencyMs;
  }

  private tick(): void {
    // the top-bar switch on "Off": nothing is shown, in DJ mode either
    if (!this.show.isEnabled()) {
      this.switchAllOff();
      return;
    }
    const wall = Date.now();
    const decks = this.reader.getDecks();
    for (const device of this.show.listDevices()) {
      if (!this.wled.canStream(device.host)) continue;
      if (wall - (this.sentAt.get(device.host) ?? 0) < WLED_STREAM_INTERVAL_MS) continue;
      this.overlays.ensure(device, LAYER_NAME);
      const { segments, audio } = withAudio(this.deviceState(device, decks));
      if (segments.length) this.wled.streamSegments(device.host, segments, audio);
      this.sentAt.set(device.host, wall);
    }
  }

  /**
   * Every layer segment of one device: lit by its deck's region on air, or off;
   * with the song and time its audio settings follow (each deck its own track).
   */
  private deviceState(device: WledDevice, decks: (DeckState | null)[]): AudioSegment[] {
    const now = performance.now();
    const out = new Map<number, StreamSegment>();
    const audioOf = new Map<number, Omit<AudioSegment, "segment">>();
    decks.forEach((deck, index) => {
      if (!deck?.songId || !deck.playing || deck.fader <= 0) return;
      // the deck's position on rekordbox's time line, which its beat grid shares
      const deckT = (this.reader.deckTimeMs(index, now) ?? deck.timeMs) + this.leadMs(device);
      const regions = this.regionsOf(deck.songId);
      if (!regions.length) {
        this.genericState(device, index, deck, deckT, now, out);
        return;
      }
      // regions and audio signals are on the decoded audio's time line: rekordbox's
      // minus the MP3 encoder delay (as the editor's waveform has them)
      const t = deckT - (this.gridOf(deck.songId)?.encoderDelayMs ?? 0);
      // one region per segment and region layer: the one that started last, like the
      // app scheduler. Deck 1 plays its region layers on their overlay segments; deck 2
      // plays its base layer on its own overlay segments (its upper layers are left out).
      const owners = new Map<string, { region: Region; segId: number }>();
      const ownSegIds = this.wled.ownSegmentIds(device.host);
      for (const r of regions) {
        const layer = r.layer ?? 0;
        if (index > 0 && layer > 0) continue;
        if (!playsOn(r, device.id) || t < r.startMs || t >= r.endMs) continue;
        for (const segId of segIdsOf(r, ownSegIds))
          owners.set(`${segId}:${layer}`, { region: r, segId });
      }
      for (const { region, segId } of owners.values()) {
        const layer = region.layer ?? 0;
        const name = index > 0 ? LAYER_NAME : layer > 0 ? regionLayerSegmentName(layer) : null;
        if (name) this.overlays.ensure(device, name);
        // overlay segments are created on the first ticks
        const layerId = name ? this.overlays.get(device.host, name, segId) : segId;
        if (layerId === undefined) continue;
        out.set(layerId, this.layerState(layerId, region, t, deck, this.cfxOf(index, deck)));
        const songBpm = this.gridOf(deck.songId!)?.bpm ?? deck.bpm;
        audioOf.set(layerId, {
          song: this.songAudio?.signals(deck.songId!) ?? null,
          atMs: t,
          rate: deck.bpm / songBpm
        });
      }
    });
    // layers lit before and not now: off
    const lit = this.lit.get(device.host) ?? new Set<number>();
    for (const id of lit) if (!out.has(id)) out.set(id, { segId: id });
    this.lit.set(device.host, new Set([...out].filter(([, s]) => s.effect).map(([id]) => id)));
    return [...out.values()].map((s) => ({
      segment: withVariation(s, device.variation ?? undefined),
      song: null,
      atMs: 0,
      ...audioOf.get(s.segId)
    }));
  }

  /**
   * A song without a show: the generic look on every segment of the strip (deck 2
   * on its overlay segments), its cycles on the song's beat grid.
   */
  private genericState(
    device: WledDevice,
    index: number,
    deck: DeckState,
    t: number,
    now: number,
    out: Map<number, StreamSegment>
  ): void {
    const catalog = this.catalogOf(device);
    if (!catalog || !deck.songId) return;
    const drop = this.drops[index]?.update(deck.low, now, 60000 / deck.bpm) ?? false;
    const effect = genericEffect(catalog, drop);
    if (!effect?.period) return;
    const grid = this.gridOf(deck.songId);
    const songBeatMs = 60000 / (grid?.bpm ?? deck.bpm);
    const position = (t - (grid?.firstBeatMs ?? 0)) / songBeatMs / effect.period;
    if (index > 0) this.overlays.ensure(device, LAYER_NAME);
    for (const seg of catalog.segments) {
      if (isAppSegment(seg.name)) continue;
      const layerId = index > 0 ? this.overlays.get(device.host, LAYER_NAME, seg.id) : seg.id;
      if (layerId !== undefined)
        out.set(
          layerId,
          this.mixed(layerId, effect, deck, this.cfxOf(index, deck), () => ({
            position,
            periodMs: songBeatMs * effect.period!,
            hold: false
          }))
        );
    }
  }

  /**
   * The CFX knob position of deck `index`: the test value set in the app while
   * there is one, else the deck's knob.
   */
  cfxOf(index: number, deck: DeckState | null): number {
    return this.cfxTest[index] ?? deck?.cfx ?? 0;
  }

  /** Set (or clear, null) a test CFX value for a deck, standing in for its knob. */
  setCfxTest(index: number, value: number | null): void {
    this.cfxTest[index] = value;
  }

  /**
   * A region's state at song time t (ms), dimmed by its deck's channel fader and
   * EQ and colored by its deck's CFX knob (cfx.ts).
   */
  private layerState(
    layerId: number,
    region: Region,
    t: number,
    deck: DeckState,
    cfx: number
  ): StreamSegment {
    const tRel = Math.max(0, t - region.startMs);
    const grid = deck.songId ? this.gridOf(deck.songId) : null;
    const e = regionEffectAt(region, tRel, 60000 / (grid?.bpm ?? deck.bpm));
    return this.mixed(layerId, e, deck, cfx, (songBeatMs) =>
      regionClockAt(region, songBeatMs, tRel)
    );
  }

  /**
   * An effect dimmed by its deck's channel fader and EQ (deckLevel) and colored
   * by its CFX knob.
   * Clock effects get their cycle clock (from the length of one of the song's
   * beats), its period turned into wall time at the deck's pitched tempo.
   */
  private mixed(
    layerId: number,
    e: WledEffect,
    deck: DeckState,
    cfx: number,
    clockAt: (songBeatMs: number) => ClockState
  ): StreamSegment {
    const effect = withCfx({ ...e, bri: Math.round((e.bri ?? 255) * deckLevel(deck)) }, cfx);
    if (!effect.clock || !effect.period) return { segId: layerId, effect };
    const grid = deck.songId ? this.gridOf(deck.songId) : null;
    const songBpm = grid?.bpm ?? deck.bpm;
    const clock = clockAt(60000 / songBpm);
    return {
      segId: layerId,
      effect,
      clock: { periodMs: (clock.periodMs * songBpm) / deck.bpm, position: clock.position },
      hold: clock.hold || undefined,
      reverse: clock.mirrored || undefined
    };
  }

  private switchAllOff(): void {
    for (const device of this.show.listDevices()) {
      const lit = this.lit.get(device.host);
      if (!lit?.size || !this.wled.canStream(device.host)) continue;
      this.wled.streamSegments(
        device.host,
        [...lit].map((segId) => ({ segId }))
      );
    }
    this.lit.clear();
  }

  /** Quitting: what DJ mode lit goes off (confirmed by the devices) instead of looping on the strip. */
  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const off = this.show
      .listDevices()
      .map((device) =>
        this.wled.segmentsOffNow(device.host, [...(this.lit.get(device.host) ?? [])])
      );
    this.lit.clear();
    await Promise.all(off);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
