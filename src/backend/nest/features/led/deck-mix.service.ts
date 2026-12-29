import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { nativeImage } from "electron";
import path from "path";
import { performance } from "perf_hooks";
import { type ClockState, effectAt, regionClockAt } from "./automation";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { shareDir } from "../rekordbox-db/rekordbox-paths";
import { COVER_SIZE, dominantColors } from "./cover-colors";
import { deckLevel } from "./deck-level";
import { deckHeld, DeckReaderService, DeckState, inRoll } from "./deck-reader.service";
import { LedService } from "./led.service";
import { DropGuess, genericEffect, sectionAt, sectionsOf, type Section } from "./generic-look";
import { LayerSegments } from "./layer-segments";
import {
  DJ_LAYER_SEGMENT_NAME,
  isAppSegment,
  layerBlendMode,
  MAX_REGION_LAYER,
  MULTIPLY_BLEND_MODE,
  regionLayerSegmentName,
  WLED_STREAM_INTERVAL_MS
} from "./led.constants";
import { Region, Rgb, WledCatalog, WledDevice, WledEffect } from "./led.types";
import { NO_GRID, resolveRegions, songGrid, type SongGrid } from "./region-links";
import { songPair } from "./song-colors";
import { TimelineRepository } from "./timeline.repository";
import { WledClient } from "./wled.client";
import { onStrip } from "./variation";
import { ShowTime, StreamSegment } from "./wled.stream";
import { beatMsAt, beatsAt, bpmAt, steadyTempo, type Tempo } from "./tempo";
import { BuiltShow, buildShowSteps, showInputs, ShowTarget } from "./show-upload";

/** How often the mix is evaluated (ms). Packets go out at most every WLED_STREAM_INTERVAL_MS. */
const MIX_TICK_MS = 10;
/** A strip last sent to longer ago (ms) was out of reach: where it is now is not known. */
const MAX_STRIP_RUN_ON_MS = 250;
/** A device whose effect list couldn't be read is asked again after this long (ms). */
const CATALOG_RETRY_MS = 5000;
/** A measured deck speed this close to 1 is no pitch, only noise. */
const RATE_NOISE = 0.005;
/** How long the measured speed of a deck needs to settle after a song starts (ms). */
const RATE_SETTLE_MS = 2000;
/** A song not played for this long starts measuring its tempo again. */
const TEMPO_GAP_MS = 500;
/** Regions of a song are re-read from the store at most this often (edits show up). */
const REGIONS_TTL_MS = 2000;
/** Time packets naming no deck a device gets once its uploaded shows end. */
const OFF_PACKETS = 5;
/**
 * A song without a show changes its look this much ahead (ms): the strip runs the old one on
 * until the next packet, and a drop's would hit once more on the beat that ends it.
 */
const SECTION_LEAD_MS = 30;
/** Time a tick may spend on building shows (ms): longer, and every strip's lights stand still. */
const BUILD_MS = 5;
/** A show that couldn't be built yet is tried again after this long (ms). */
const BUILD_RETRY_MS = 250;
/** A show upload that failed is tried again after this long (ms). */
const UPLOAD_RETRY_MS = 5000;

/**
 * A deck's show on one device (festival_fx uploaded shows): built from the regions
 * of the deck's song, uploaded once, then only the deck's time is streamed.
 */
interface DeckShow {
  songId: string;
  /** The regions list it was built from (regionsOf hands out a new one after edits). */
  from: Region[];
  /** Everything it was built from (showInputs). */
  inputs: string;
  /** The build under way, a few ms of it a tick (build()). */
  steps: Generator<void, BuiltShow | null> | null;
  built: BuiltShow | null;
  /** The show the device holds and plays. */
  ready: BuiltShow | null;
  uploading: boolean;
  retryAt: number;
  /** The next try to build it, while an overlay segment it needs is missing. */
  waitUntil: number;
}
/**
 * Deck 2 plays on its own WLED segments over the same LEDs, named like this so
 * a later session finds and reuses them. WLED appends new segments at the end of
 * its list (json.cpp deserializeSegment), so they follow the strip's own segments.
 */
const LAYER_NAME = DJ_LAYER_SEGMENT_NAME;

/** A deck song's beat grid as DJ mode needs it. */
interface DeckGrid {
  /** The beats on the decoded audio's time line (the regions'). */
  fit: SongGrid & { tempo: Tempo };
  /** How much later rekordbox's time line runs than the decoded audio's (ms). */
  encoderDelayMs: number;
  /** rekordbox's phrases, for a song without a show. */
  sections: Section[];
  /** The cover's file in rekordbox's share folder. */
  imagePath?: string | null;
  /** The cover's two colors, once a song without a show needed them. */
  cover?: [Rgb, Rgb] | null;
}

/** Whether a deck's music is heard: it plays with its fader up. */
const isHeard = (deck: DeckState | null): deck is DeckState =>
  !!deck?.songId && deck.playing && deck.fader > 0;

/** The cover's two colors; null without a readable one (it must never stop the lights). */
function coverColors(imagePath: string | null | undefined): [Rgb, Rgb] | null {
  if (!imagePath) return null;
  try {
    const image = nativeImage.createFromPath(path.join(shareDir(), imagePath));
    if (image.isEmpty()) return null;
    const pixels = image.resize({ width: COVER_SIZE, height: COVER_SIZE }).toBitmap(); // BGRA
    for (let i = 0; i < pixels.length; i += 4)
      [pixels[i], pixels[i + 2]] = [pixels[i + 2], pixels[i]];
    return dominantColors(new Uint8ClampedArray(pixels));
  } catch {
    return null;
  }
}

/**
 * DJ mode: both rekordbox decks drive the strips at once. Each deck's song
 * plays its own regions at the deck's position; deck 1 renders on the regions'
 * segments, deck 2 on overlay segments covering the same LEDs, blended by WLED.
 * Each layer's brightness follows its channel fader, EQ, stems and CFX (deck-level.ts;
 * 0 while only the other deck plays), so the lights mix like the audio. When the music stops
 * the last look stays, frozen (withFrozen). A song without a show plays a generic look
 * (generic-look.ts) on all of the strip's segments.
 */
@Injectable()
export class DeckMixService implements OnModuleDestroy {
  private readonly logger = new Logger(DeckMixService.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly regions = new Map<string, { at: number; list: Region[] }>();
  private readonly sentAt = new Map<string, number>();
  /**
   * Segments lit per host since DJ mode is on. Those not lit now are told "off" with every
   * packet: one alone may be lost (UDP), and after 30 s of silence the strip would be Home
   * Assistant's, which it isn't before DJ mode is off.
   */
  private readonly lit = new Map<string, Set<number>>();
  /** The decks heard last, standing still where they were (withFrozen). */
  private frozen: (DeckState | null)[] = [];
  /** Per "host#deck": the song position last sent, and when (performance.now()). */
  private readonly lastSent = new Map<string, { ms: number; at: number; held: boolean }>();
  /** Whether a deck was heard at the last tick. */
  private heard = false;
  /** The stage at the last tick. */
  private stage: LedService["stage"] = null;
  /**
   * Beat grid per song (tempo, first beat, beats for linked regions, the MP3
   * encoder delay), null while it is read or when it has none, a time to ask again after an error.
   */
  private readonly grids = new Map<string, DeckGrid | null | number>();
  /** Songs whose grid is being read for the first time. */
  private readonly firstReads = new Set<string>();
  /** Colors of the songs without a show, read again like the regions. */
  private readonly colors = new Map<string, { at: number; pair: [Rgb, Rgb] }>();
  /** The song on each deck at the last tick (followLoads). */
  private loaded: (string | null)[] = [];
  /** Effect lists of the devices, for the generic look (null while asked, or the time to ask again). */
  private readonly catalogs = new Map<string, WledCatalog | null | number>();
  /** Songs without a readable grid: since when each plays at `deckBpm`, and its tempo (guessedBpm). */
  private readonly tempos = new Map<
    string,
    { since: number; seen: number; deckBpm: number; bpm?: number }
  >();
  /** Drop guesses per deck for songs without a show. */
  private readonly drops: { songId: string; guess: DropGuess }[] = [];
  /** When this tick's time for building shows is over (performance.now()). */
  private buildUntil = 0;
  /** Uploaded shows per "host#deck". */
  private readonly shows = new Map<string, DeckShow>();
  /**
   * Hosts sent a time packet naming a deck, with how many packets naming none each still gets
   * once that ends (UDP: one alone may be lost, and the uploaded show run on).
   */
  private readonly timed = new Map<string, number>();

  constructor(
    private readonly reader: DeckReaderService,
    private readonly timeline: TimelineRepository,
    private readonly wled: WledClient,
    private readonly show: LedService,
    private readonly overlays: LayerSegments,
    private readonly rekordbox: RekordboxDBService
  ) {}

  isEnabled(): boolean {
    return this.timer !== null;
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.isEnabled()) return;
    this.show.holdScans(enabled);
    if (enabled) {
      this.overlays.clear();
      this.loaded = []; // the songs on the decks count as newly loaded
      this.frozen = [];
      this.heard = false;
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
    const known = this.grids.get(songId);
    if (known === undefined || (typeof known === "number" && performance.now() >= known)) {
      if (known === undefined) this.firstReads.add(songId);
      this.grids.set(songId, null);
      this.readGrid(songId);
      return undefined;
    }
    return typeof known === "number" ? undefined : known;
  }

  private readGrid(songId: string): void {
    this.rekordbox
      .getSongDetails(songId)
      .then(({ beatGrid, encoderDelayMs, phrases, ImagePath }) => {
        if (!(beatGrid.bpm > 0)) return;
        this.grids.set(songId, {
          fit: songGrid({ ...beatGrid, encoderDelayMs }),
          encoderDelayMs,
          sections: sectionsOf(phrases?.phrases ?? []),
          imagePath: ImagePath
        });
        // read without it so far: its linked regions would be fitted, and the show built again, late
        this.regions.delete(songId);
      })
      .catch(() => {
        // read again for a newly loaded song: the grid known so far stays
        if (!this.grids.get(songId)) this.grids.set(songId, performance.now() + CATALOG_RETRY_MS);
      })
      .finally(() => this.firstReads.delete(songId));
  }

  /** A song's two colors as the editor shows them: picked by the DJ, else its cover's. */
  private colorsOf(songId: string): [Rgb, Rgb] {
    const now = performance.now();
    const cached = this.colors.get(songId);
    if (cached && now - cached.at < REGIONS_TTL_MS) return cached.pair;
    const palette = this.timeline.getSongSettings(songId)?.palette;
    const grid = this.gridOf(songId);
    if (grid && !palette && grid.cover === undefined) grid.cover = coverColors(grid.imagePath);
    const pair = songPair(songId, grid?.cover, palette);
    this.colors.set(songId, { at: now, pair });
    return pair;
  }

  /** A song just loaded on a deck: its grid is read, again if it was (it may have been corrected in rekordbox). */
  private followLoads(decks: (DeckState | null)[]): void {
    decks.forEach((deck, i) => {
      const songId = deck?.songId ?? null;
      if (songId === (this.loaded[i] ?? null)) return;
      // about 0.7 MB for a big show: an evening's songs add up
      if (this.loaded[i]) this.regions.delete(this.loaded[i]);
      this.loaded[i] = songId;
      if (!songId) return;
      const known = this.grids.get(songId);
      if (known && typeof known === "object") this.readGrid(songId);
      else this.gridOf(songId);
    });
  }

  /**
   * A song's own (unpitched) tempo: its grid's, else worked out from the deck's pitched
   * tempo and speed, once that has settled, and then kept: the measured speed is noisy,
   * and any change moves the position in the song's beats.
   */
  private tempoOf(deck: DeckState): Tempo {
    const grid = deck.songId ? this.gridOf(deck.songId) : null;
    return grid?.fit.tempo ?? steadyTempo(60000 / this.guessedBpm(deck));
  }

  /**
   * How fast the deck plays its song (1 = as recorded): its tempo against the song's own where
   * the deck was read, not at the time sent ahead, which may be past a tempo change already.
   */
  private speedOf(deck: DeckState): number {
    const encoderDelayMs = (deck.songId && this.gridOf(deck.songId)?.encoderDelayMs) || 0;
    return deck.bpm / bpmAt(this.tempoOf(deck), deck.timeMs - encoderDelayMs);
  }

  private guessedBpm(deck: DeckState): number {
    if (!deck.songId) return deck.bpm;
    const now = performance.now();
    const known = this.tempos.get(deck.songId) ?? { since: now, seen: now, deckBpm: deck.bpm };
    this.tempos.set(deck.songId, known);
    if (known.bpm) return known.bpm;
    const pitched = Math.abs(deck.rate - 1) > RATE_NOISE;
    const bpm = deck.bpm / (deck.pitch ?? (pitched ? deck.rate : 1));
    if (deckHeld(deck, now)) return bpm; // standing still, its speed doesn't settle
    // the measured speed takes a while after the deck started (only asked for while it
    // plays: a gap was a pause) and after the pitch moved
    if (now - known.seen > TEMPO_GAP_MS || deck.bpm !== known.deckBpm) known.since = now;
    known.seen = now;
    known.deckBpm = deck.bpm;
    if (now - known.since >= RATE_SETTLE_MS) known.bpm = bpm;
    return bpm;
  }

  /** A device's effect list, fetched in the background on first use (null until then). */
  private catalogOf(device: WledDevice): WledCatalog | null {
    // the client's is the newest (new firmware, or back after it was off)
    const newest = this.wled.cachedCatalog(device.host);
    if (newest) return newest;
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

  /**
   * The decks as the lights show them. Once no deck is heard any more, those that stopped
   * stay as they last played, held in place, until one is heard again, whatever is loaded or
   * cued meanwhile. A deck faded out first stays dark.
   */
  private withFrozen(decks: (DeckState | null)[]): (DeckState | null)[] {
    const heard = decks.some(isHeard);
    if (heard)
      this.frozen = decks.map((d, i) =>
        isHeard(d)
          ? { ...d, timeMs: this.reader.deckTimeMs(i) ?? d.timeMs, readAt: -Infinity }
          : null
      );
    else if (this.heard) this.frozen = this.frozen.map((d, i) => (decks[i]?.playing ? null : d));
    this.heard = heard;
    return heard ? decks : decks.map((d, i) => this.frozen[i] ?? d);
  }

  private tick(): void {
    this.buildUntil = performance.now() + BUILD_MS;
    // the top-bar switch on "Off": nothing is shown, in DJ mode either
    if (!this.show.isEnabled()) {
      this.switchAllOff();
      return;
    }
    const wall = Date.now();
    const loaded = this.reader.getDecks();
    this.followLoads(loaded);
    const decks = this.withFrozen(loaded);
    const devices = this.show.listDevices();
    // strips moved or another stage: uploaded shows hold the old places, built again at once
    if (this.stage !== this.show.stage) {
      this.stage = this.show.stage;
      this.regions.clear();
    }
    // strips that left the stage (another stage picked); they may restart until they are back
    for (const key of this.shows.keys())
      if (!devices.some((d) => key.startsWith(`${d.host}#`))) this.shows.delete(key);
    for (const [host, lit] of this.lit) {
      if (devices.some((d) => d.host === host)) continue;
      void this.wled.segmentsOffNow(host, [...lit]);
      this.lit.delete(host);
    }
    // a device that lost its link may have restarted and lost its shows: upload again, also
    // when the deck is empty meanwhile
    for (const [key, entry] of this.shows) {
      const host = key.slice(0, key.lastIndexOf("#"));
      if (!this.wled.status(host).connected) entry.ready = null;
    }
    for (const device of devices) {
      if (!this.wled.canStream(device.host)) continue;
      // abs: Windows sets its clock back by seconds at times, the lights must not wait for it
      if (Math.abs(wall - (this.sentAt.get(device.host) ?? 0)) < WLED_STREAM_INTERVAL_MS) continue;
      // ahead of deck 2; with nothing playing the strip is Home Assistant's, and a set-up lights it
      if (decks.some((d) => d?.playing)) {
        // deck 1's layers before it, where they all fit: made later they'd take over deck 2's
        // segments in the middle of a mix (LayerSegments keeps deck 2 on top)
        const catalog = this.wled.cachedCatalog(device.host);
        const own = this.ownSegIds(device).length;
        if (catalog && own * (MAX_REGION_LAYER + 2) <= catalog.maxSegments)
          for (let layer = 1; layer <= MAX_REGION_LAYER; layer++)
            this.overlays.ensure(device, regionLayerSegmentName(layer));
        this.overlays.ensure(device, LAYER_NAME);
      }
      const times: ShowTime[] = [];
      const segments = this.deviceState(device, decks, times);
      if (segments.length) this.wled.streamSegments(device.host, segments);
      const left = times.length ? OFF_PACKETS + 1 : (this.timed.get(device.host) ?? 0);
      if (left) this.wled.streamTime(device.host, times);
      if (left > 1) this.timed.set(device.host, left - 1);
      else this.timed.delete(device.host);
      this.sentAt.set(device.host, wall);
    }
    for (const entry of this.shows.values()) this.build(entry);
  }

  /**
   * Every layer segment of one device: lit by its deck's region on air, or off.
   * Decks whose show the device holds (uploaded) get a time entry in `times` instead.
   */
  private deviceState(
    device: WledDevice,
    decks: (DeckState | null)[],
    times: ShowTime[]
  ): StreamSegment[] {
    const now = performance.now();
    const out = new Map<number, StreamSegment>();
    /** Segments the device's uploaded shows drive: not switched off from here. */
    const shown = new Set<number>();
    decks.forEach((deck, index) => {
      if (!deck?.songId) return;
      // the deck's position on rekordbox's time line, which its beat grid shares
      const held = deckHeld(deck, now);
      const lead = this.leadMs(device);
      let deckT =
        (deck.readAt === -Infinity ? null : this.reader.deckTimeMs(index, now, lead)) ??
        deck.timeMs + lead; // frozen: not where the deck is now
      // stopped: the strip stays where it is by now, its clock having run on since the last
      // packet. Back at the deck's own position it would jump.
      const key = `${device.host}#${index}`;
      const last = this.lastSent.get(key);
      if (held && !inRoll(deck) && last && now - last.at <= MAX_STRIP_RUN_ON_MS)
        deckT = last.held ? last.ms : last.ms + (now - last.at) * this.speedOf(deck);
      this.lastSent.set(key, { ms: deckT, at: now, held });
      // the song loaded now, which a frozen deck no longer is: its show is uploaded meanwhile
      const songId = this.reader.getDecks()[index]?.songId;
      const ready = songId ? this.showOf(device, index, songId) : null;
      // held: streamed, as the strip's clock runs on through an uploaded show
      const show = held ? null : ready;
      if (show && deck.playing) {
        const grid = this.gridOf(deck.songId)!;
        times.push({
          deck: index,
          hash: show.hash,
          playing: deck.fader > 0,
          level: deckLevel(deck),
          songMs: deckT - grid.encoderDelayMs,
          rate: this.speedOf(deck)
        });
        // faded out: off from here too, the device only switches off what the show itself lit
        if (deck.fader > 0) for (const id of show.segIds) shown.add(id);
        return;
      }
      if (!deck.playing || deck.fader <= 0) return;
      const regions = this.regionsOf(deck.songId);
      if (!regions.length) {
        this.genericState(device, index, deck, deckT, now, out);
        return;
      }
      // regions are on the decoded audio's time line: rekordbox's
      // minus the MP3 encoder delay (as the editor's waveform has them)
      const t = deckT - (this.gridOf(deck.songId)?.encoderDelayMs ?? 0);
      // one region per segment and region layer: the one that started last, like the
      // app scheduler. Deck 1 plays its region layers on their overlay segments; deck 2
      // plays its base layer on its own overlay segments (its upper layers are left out).
      const owners = new Map<string, { region: Region; segId: number }>();
      const ownSegIds = this.ownSegIds(device);
      for (const r of regions) {
        const layer = r.layer ?? 0;
        if (index > 0 && layer > 0) continue;
        if (r.hidden || t < r.startMs || t >= r.endMs) continue;
        for (const segId of ownSegIds)
          if (!r.stripGroup || this.show.placeOf(device, segId, r.stripGroup))
            owners.set(`${segId}:${layer}`, { region: r, segId });
      }
      for (const { region, segId } of owners.values()) {
        const layer = region.layer ?? 0;
        const name = index > 0 ? LAYER_NAME : layer > 0 ? regionLayerSegmentName(layer) : null;
        if (name) this.overlays.ensure(device, name);
        // overlay segments are created on the first ticks
        const layerId = name ? this.overlays.get(device.host, name, segId) : segId;
        if (layerId === undefined) continue;
        const own = { ...region, effect: this.show.effectFor(device, region.effect) };
        out.set(
          layerId,
          onStrip(
            this.layerState(layerId, own, t, deck),
            region.spread,
            this.show.placeOf(device, segId, region.stripGroup) ?? { flip: false },
            device.variation ?? undefined
          )
        );
      }
    });
    // the strip's own light under an overlay (Home Assistant's, or a look left on) would shine through
    for (const id of [...out.keys(), ...shown]) {
      const base = this.overlays.baseOf(device.host, id);
      if (!out.has(base) && !shown.has(base)) out.set(base, { segId: base });
    }
    // layers lit before and not now: off (an uploaded show's segments are the device's)
    const lit = new Set([...(this.lit.get(device.host) ?? []), ...out.keys(), ...shown]);
    for (const id of lit) if (!out.has(id) && !shown.has(id)) out.set(id, { segId: id });
    this.lit.set(device.host, lit);
    return [...out.values()];
  }

  /** The strip's own segments (not reported yet: segment 0, every strip has it). */
  private ownSegIds(device: WledDevice): number[] {
    const known = this.wled.ownSegmentIds(device.host);
    return known.length ? known : [0];
  }

  /**
   * The show of deck `index`'s song the device holds, or null (the deck streams
   * live meanwhile). Builds the show when the song or its regions change and
   * uploads it in the background; songs without regions, or without a beat grid
   * yet, aren't uploaded.
   */
  private showOf(device: WledDevice, index: number, songId: string): BuiltShow | null {
    const capacity = this.wled.showCapacity(device.host);
    if (!capacity) return null;
    const grid = this.gridOf(songId);
    const regions = this.regionsOf(songId);
    if (!grid || !regions.length) return null;
    const key = `${device.host}#${index}`;
    let entry = this.shows.get(key);
    if (!entry || entry.songId !== songId) {
      entry = {
        songId,
        from: [],
        inputs: "",
        steps: null,
        built: null,
        ready: null,
        uploading: false,
        retryAt: 0,
        waitUntil: 0
      };
      this.shows.set(key, entry);
    }
    if (performance.now() < entry.waitUntil) return null;
    if (entry.from !== regions) {
      const ownSegIds = this.ownSegIds(device);
      const target: ShowTarget = {
        deck: index,
        ownSegIds,
        placeOf: (segId, group) => this.show.placeOf(device, segId, group),
        effects: this.wled.cachedCatalog(device.host)?.effects,
        windows: this.wled.takesWindows(device.host),
        glides: this.wled.takesGlides(device.host),
        tempo: grid.fit.tempo,
        variation: device.variation ?? undefined,
        capacity,
        layerId: (segId, layer) => {
          const name = index > 0 ? LAYER_NAME : layer > 0 ? regionLayerSegmentName(layer) : null;
          if (!name) return segId;
          // a set-up lights the strip: not while it may be Home Assistant's
          if (this.reader.getDecks().some((d) => d?.playing)) this.overlays.ensure(device, name);
          return this.overlays.get(device.host, name, segId);
        }
      };
      // the regions are read again every 2 s: built only when something in it changed
      const inputs = showInputs(regions, target);
      entry.from = regions;
      if (inputs !== entry.inputs) {
        entry.inputs = inputs;
        entry.ready = null; // of the regions before: live until the new one is there
        entry.steps = buildShowSteps(regions, target);
      }
    }
    this.build(entry);
    if (entry.steps || entry.from !== regions) return null;
    const { connected } = this.wled.status(device.host);
    const built = entry.built;
    if (
      built &&
      connected && // else the upload counts for nothing and would go again and again
      built.hash !== entry.ready?.hash &&
      !entry.uploading &&
      performance.now() >= entry.retryAt
    ) {
      if (built.tooBig) {
        // shortcut: a show over the device's limit plays live; thin out curve samples if long shows hit it
        if (!entry.retryAt)
          this.logger.warn(`show of ${songId} too big for ${device.host} (over ${capacity} B)`);
        entry.retryAt = Infinity;
        entry.ready = null; // an older version of the show
      } else {
        entry.uploading = true;
        // live meanwhile: the device drops the one before when it has this one, not when we hear of it
        entry.ready = null;
        const current = entry;
        void this.wled.uploadShow(device.host, built.body).then((ok) => {
          current.uploading = false;
          if (ok) current.ready = built;
          else current.retryAt = performance.now() + UPLOAD_RETRY_MS;
        });
      }
    }
    return entry.ready;
  }

  /** Goes on with a show's build for what is left of this tick's time. */
  private build(entry: DeckShow): void {
    while (entry.steps && performance.now() < this.buildUntil) {
      const step = entry.steps.next();
      if (!step.done) continue;
      entry.steps = null;
      if (step.value) {
        if (step.value.hash !== entry.built?.hash) entry.retryAt = 0; // changed: a too big show may fit now
        entry.built = step.value;
      } else {
        // an overlay segment is missing: all over again in a moment
        entry.from = [];
        entry.inputs = "";
        entry.waitUntil = performance.now() + BUILD_RETRY_MS;
      }
    }
  }

  /**
   * A song without a show: the generic look of the phrase playing on every segment of the
   * strip (deck 2 on its overlay segments), its cycles on the song's beat grid.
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
    // a drop guessed in the deck's last song says nothing about this one
    if (this.drops[index]?.songId !== deck.songId)
      this.drops[index] = { songId: deck.songId, guess: new DropGuess() };
    const drop = this.drops[index].guess.update(deck.low, now, 60000 / deck.bpm);
    const grid = this.gridOf(deck.songId);
    // its phrases are there in a moment: no pulse flashing up before a quiet intro
    if (this.firstReads.has(deck.songId)) return;
    const tempo = this.tempoOf(deck);
    const songMs = t - (grid?.encoderDelayMs ?? 0);
    const ahead = beatsAt(tempo, songMs + SECTION_LEAD_MS);
    const section = sectionAt(grid?.sections ?? [], ahead) ?? {
      kind: drop ? "drop" : "groove",
      from: 0,
      to: Infinity
    };
    const effect = genericEffect(catalog, section, ahead, this.colorsOf(deck.songId));
    if (!effect?.period) return;
    const clock = {
      // a pulse over 2 beats hits the section's first beat, whichever that is in the grid
      position: (beatsAt(tempo, songMs) - (section.from % effect.period)) / effect.period,
      periodMs: beatMsAt(tempo, songMs) * effect.period,
      hold: false
    };
    if (index > 0) this.overlays.ensure(device, LAYER_NAME);
    for (const seg of catalog.segments) {
      if (isAppSegment(seg.name)) continue;
      const layerId = index > 0 ? this.overlays.get(device.host, LAYER_NAME, seg.id) : seg.id;
      if (layerId !== undefined)
        out.set(
          layerId,
          onStrip(
            this.mixed(layerId, effect, deck, () => clock),
            undefined,
            this.show.placeOf(device, seg.id) ?? { flip: false },
            device.variation ?? undefined
          )
        );
    }
  }

  /**
   * A region's state at song time t (ms), dimmed by its deck's channel fader,
   * EQ and CFX knob (deckLevel).
   */
  private layerState(layerId: number, region: Region, t: number, deck: DeckState): StreamSegment {
    const tRel = Math.max(0, t - region.startMs);
    const e = effectAt(region.effect, region.automation, tRel);
    const segment = this.mixed(layerId, e, deck, () =>
      regionClockAt(region, this.tempoOf(deck), tRel)
    );
    const multiply = layerBlendMode(region) === MULTIPLY_BLEND_MODE || undefined;
    return { ...segment, multiply };
  }

  /**
   * An effect dimmed by its deck's channel fader, EQ and CFX knob (deckLevel).
   * Clock effects get their cycle clock, its period turned into wall time at the deck's speed.
   */
  private mixed(
    layerId: number,
    e: WledEffect,
    deck: DeckState,
    clockAt: () => ClockState
  ): StreamSegment {
    const effect = { ...e, bri: Math.round((e.bri ?? 255) * deckLevel(deck)) };
    if (!effect.clock || !effect.period) return { segId: layerId, effect };
    const clock = clockAt();
    return {
      segId: layerId,
      effect,
      clock: {
        periodMs: clock.periodMs / this.speedOf(deck),
        position: clock.position
      },
      hold: clock.hold || deckHeld(deck) || undefined,
      reverse: clock.mirrored || undefined
    };
  }

  private switchAllOff(): void {
    for (const device of this.show.listDevices()) {
      if (this.timed.delete(device.host)) this.wled.streamTime(device.host, []);
      const segIds = [...(this.lit.get(device.host) ?? [])];
      if (!segIds.length || !this.wled.canStream(device.host)) continue;
      this.wled.streamSegments(
        device.host,
        segIds.map((segId) => ({ segId }))
      );
      // and confirmed over the WebSocket: no more packets follow to make up for a lost one
      for (const segId of segIds) this.wled.segmentOff(device, segId);
    }
    this.lit.clear();
    // the strips may restart while nothing is sent: their shows are uploaded again
    this.shows.clear();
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
    // asleep, the strips may restart unseen: their shows are uploaded again
    this.shows.clear();
    await Promise.all(off);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
