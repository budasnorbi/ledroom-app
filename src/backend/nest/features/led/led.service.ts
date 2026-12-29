import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { randomUUID } from "crypto";
import { BeatGrid } from "../rekordbox-analysis-parser/rekordbox-analysis.type";
import { effectAt, regionClockAt } from "./automation";
import { type StripPlace, stripPlace } from "./canvas";
import { effectDef, normalizeEffect } from "./effect-catalog";
import { withEffectName } from "./effect-names";
import {
  AUTOMATION_INTERVAL_MS,
  DEFAULT_LED_COUNT,
  layerBlendMode,
  MULTIPLY_BLEND_MODE,
  regionLayerSegmentName,
  SCHEDULER_INTERVAL_MS,
  STREAM_LOOKAHEAD_MS,
  SWITCH_AHEAD_MS,
  WLED_STREAM_INTERVAL_MS
} from "./led.constants";
import {
  DiscoveredWled,
  LiveFrameListener,
  Region,
  RegionInput,
  SongSettings,
  Stage,
  StoredRegion,
  StageObject,
  Stages,
  StripGroup,
  TransportState,
  DeviceHealth,
  WledCatalog,
  WledDevice,
  WledDeviceInput,
  WledEffect
} from "./led.types";
import { showBehind, type GeneratedShow, type ShowExample } from "./show-example";
import { offMarkOf, type OffMark } from "./off-marks";
import type { VersionPick } from "./version-picks";
import { LayerSegments } from "./layer-segments";
import { SavedLooksSchema, type SavedLook } from "./look-library";
import { StageObjectSchema, StagesSchema, StoredRegionSchema } from "./led.schemas";
import z from "zod";
import {
  isChild,
  NO_GRID,
  promoteChildren,
  resolveRegions,
  songGrid,
  type SongGrid
} from "./region-links";
import { TimelineRepository } from "./timeline.repository";
import { beatMsAt, steadyTempo, type Tempo } from "./tempo";
import { TransportService } from "./transport.service";
import { onStrip } from "./variation";
import { CycleClock, WledClient } from "./wled.client";
import { WledDiscovery } from "./wled.discovery";
import { StreamSegment } from "./wled.stream";

/** Song position a preview starts from, for effects to show the phase they have there. */
export interface PreviewAnchor {
  regionStartMs: number;
  atMs: number;
}

/** Key for one physical output: a segment on a device. */
const segKey = (deviceId: string, segId: number): string => `${deviceId}:${segId}`;

/** `applied` marker for a segment whose real state is unknown and must be re-evaluated. */
const STALE = "";

/** Unknown device effects named in the health report (the rest only counted). */
const MAX_LISTED_UNKNOWN_EFFECTS = 5;
/** A strip the app stops sending to goes back to Home Assistant after this (firmware). */
export const HANDBACK_MS = 30000;
/** While a song plays, a strip showing only a kept effect hears from the app this often. */
const KEEP_ALIVE_MS = 10000;
/** An edit of several regions is saved one by one: the held frame is sent once after them. */
const STILL_DELAY_MS = 30;

/** What a preview needs of a region: its look and which strips show it. */
type RegionLook = Pick<Region, "effect" | "automation" | "layer" | "spread" | "stripGroup">;

/**
 * Region scheduler: maps the transport clock → regions active at that time →
 * WLED segment state changes.
 *
 * WLED effects are stateful and run on the device, so nothing is streamed per
 * frame. Instead, each tick computes which region owns each segment and only
 * sends when that owner changes. Each device's lead time (see leadMs) shifts its lookup
 * time forward so the change lands on the beat rather than after it.
 *
 * Ownership is recomputed from the transport's ABSOLUTE time, so seeks and
 * jittery timer ticks self-correct instead of drifting.
 *
 * Devices with the festival_fx UDP receiver get the complete state of their
 * segments streamed instead (current curve values and cycle positions), which
 * avoids JSON parsing on the device and self-heals lost packets.
 */
@Injectable()
export class LedService implements OnModuleDestroy {
  private readonly logger = new Logger(LedService.name);
  private loopId: NodeJS.Timeout | null = null;
  private songId: string | null = null;
  private regions: Region[] = [];
  /** A copy of the loaded song was saved before its original was one: `regions` lacks it. */
  private orphaned = false;
  /** Song time of the still frame held now (previewAt), null when none: a late re-send checks it. */
  private stillAt: number | null = null;
  /** When a still frame was last sent (performance.now()). */
  private stillSentAt = -Infinity;
  /** The same, not counting frames sent again to a strip that reconnected. */
  private stillAskedAt = -Infinity;
  private stillTimer: NodeJS.Timeout | null = null;
  /** Counts previewAt() calls: only the newest one sends its frame again (see there). */
  private stillRun = 0;
  private readonly outsideListeners = new Set<(songId: string | null) => void>();
  /** Regions of shows another program replaced: a late save must not put them into the new show. */
  private readonly replaced = new Set<string>();
  /** The loaded song's beat grid: linked children are fitted to it. */
  private grid: SongGrid = NO_GRID;
  private devices = new Map<string, WledDevice>();
  /** Segment keys showing a region sent ahead of its start (held on its first frame). */
  private readonly waiting = new Set<string>();
  /** Region id currently applied per segment key (null = segment switched off by us). */
  private applied = new Map<string, string | null>();
  /** Last automated values sent per segment key (JSON), and when. */
  private automationSent = new Map<string, { values: string; at: number }>();
  /** Wall time of the last UDP state packet per device host. */
  private streamSentAt = new Map<string, number>();
  /** Segment keys the show lit on "keep last effect" strips: they stay lit after their region. */
  private readonly kept = new Set<string>();
  /** Per host: its own segments' ids as last reported. */
  private readonly ownSegments = new Map<string, string>();
  /** The region preview() showed last (what `previewed` holds while `stillAt` is null). */
  private previewing: { region: RegionLook; anchor?: PreviewAnchor } | null = null;
  /** Segment keys currently showing a live preview instead of the timeline. */
  private previewed = new Set<string>();
  /** Off = nothing is sent to the devices (no playback effects, no previews). */
  private enabled = true;
  /** Switched off for sleep or quitting: the song may play on, its loops and edits light nothing. */
  private asleep = false;
  /**
   * The range the renderer loops playback over (focus loop), or null. The renderer
   * seeks back when the audio reaches its end; the devices, sent their state ahead
   * of the music, are sent the loop's start before that instead of what follows it.
   */
  private playLoop: { startMs: number; endMs: number } | null = null;
  /** Device whose live LED view is streamed to the renderer, if any. */
  private liveDeviceIds = new Set<string>();
  private readonly liveListeners = new Set<LiveFrameListener>();
  /** Told when devices change without the renderer asking (discovery followed a new IP). */
  private readonly deviceListeners = new Set<() => void>();
  /** Told when a device's effect list changes (new firmware), with the device's id. */
  private readonly catalogListeners = new Set<(deviceId: string) => void>();
  /**
   * The active stage, as last read (its strips' order and objects are the scene canvas):
   * another object after every change of the stage or its strips.
   */
  stage: Stage | null = null;
  /** The effect list the regions were last synced to (syncEffectNames). */
  private syncedNames: string | null = null;
  /** The effect list a syncEffectNames walk is on its songs for right now. */
  private syncingNames: string | null = null;

  constructor(
    private readonly transport: TransportService,
    private readonly timeline: TimelineRepository,
    private readonly wled: WledClient,
    private readonly discovery: WledDiscovery,
    private readonly overlays: LayerSegments
  ) {
    this.refreshDevices();
    this.discovery.onFound((found) => this.followDevice(found));
    this.wled.onLive((host, leds) => {
      for (const id of this.liveDeviceIds) {
        const device = this.devices.get(id);
        if (device?.host !== host) continue;
        for (const listener of this.liveListeners) listener({ deviceId: device.id, ...leds });
      }
    });
    this.wled.onCatalogChanged((host, catalog) => {
      // added by its address or name: known by its MAC from now on, so discovery follows it
      // and doesn't offer it as another strip
      const { mac } = catalog;
      if (mac && !this.timeline.listDevices().some((d) => d.mac === mac))
        this.followDevice({ ...catalog, mac, host });
      for (const device of this.devices.values()) {
        if (device.host !== host) continue;
        if (device.id === this.showDevice()?.id) this.syncEffectNames(catalog.effects);
        for (const listener of this.catalogListeners) listener(device.id);
        if (this.holdsStill()) this.resendStill(); // its segments or place in the scene changed
      }
    });
    this.wled.onSegments((host, _segments, back) => {
      // a strip without the state stream gets a region once: again after it was gone, or was
      // sent one before its effect list was known
      if (back && !this.wled.canStream(host))
        for (const key of this.applied.keys())
          if (this.devices.get(this.splitKey(key)[0])?.host === host) this.applied.set(key, STALE);
      const askedAt = this.stillAskedAt;
      if (back && performance.now() - askedAt < HANDBACK_MS) {
        this.resendStill(); // it may have missed the held frame
        // the frame goes to every strip: one that keeps reconnecting must not hold them all for ever
        this.stillAskedAt = askedAt;
        return;
      }
      const own = this.wled.ownSegmentIds(host).join();
      const known = this.ownSegments.get(host);
      if (known === own) return;
      this.ownSegments.set(host, own);
      if (known !== undefined && !this.holdsStill()) return;
      if ([...this.devices.values()].some((d) => d.host === host)) this.resendStill();
    });
  }

  onCatalogChanged(listener: (deviceId: string) => void): () => void {
    this.catalogListeners.add(listener);
    return () => this.catalogListeners.delete(listener);
  }

  /**
   * Told when another program (tools/show-gen) wrote to the database: the open song's id when
   * its show was replaced, else null (another song may have a new show).
   */
  onOutsideWrite(listener: (songId: string | null) => void): void {
    this.outsideListeners.add(listener);
  }

  /** Playback takes the open song's show if another program replaced it; true when it did. */
  takeOutsideShow(): boolean {
    if (!this.timeline.changedOutside()) return false;
    const before = this.regions;
    this.refreshRegions();
    const ids = new Set(this.regions.map((r) => r.id));
    const gone = before.filter((r) => !ids.has(r.id));
    for (const r of gone) this.replaced.add(r.id);
    const taken = gone.length > 0 || ids.size !== before.length;
    for (const listener of this.outsideListeners) listener(taken ? this.songId : null);
    return taken;
  }

  /** Load a song's beat grid + regions; segments are applied once playback starts. */
  loadSong(songId: string, grid: BeatGrid): void {
    // the old song's segments go off and the loop stops with the transport, so the
    // new regions are never applied by a loop that thinks the clock is stopped
    const playing = this.transport.isPlaying();
    const atMs = this.transport.currentTimeMs();
    this.takeOutsideShow(); // the old song's last edit may still be on its way
    this.stop();
    this.playLoop = null;
    this.songId = songId;
    this.grid = songGrid(grid);
    this.orphaned = false;
    this.refreshRegions();
    // play arrived before the song finished loading: the new song plays on from there
    if (playing) this.play(atMs);
  }

  /** Re-read regions from the store (call after edits). */
  refreshRegions(): void {
    this.setRegions(this.songId ? this.resolved(this.songId) : []);
  }

  private setRegions(regions: Region[]): void {
    // by start (stable: the store's order among equal starts), so ownersAt() can stop early
    this.regions = regions.sort((a, b) => a.startMs - b.startMs);
  }

  /**
   * A song's regions with linked children resolved to their parent's look (fitted
   * to the beat grid when it is the loaded song; the renderer fits the others).
   */
  private resolved(songId: string): Region[] {
    const grid = songId === this.songId ? this.grid : NO_GRID;
    const { regions, orphans } = resolveRegions(this.timeline.listRegions(songId), grid);
    if (orphans.length) this.logger.warn(`${orphans.length} linked regions lost their parent`);
    return regions;
  }

  // --- timeline CRUD (store + live refresh) ---

  /** A song's settings (its own palette, its review). */
  getSongSettings(songId: string): SongSettings {
    return this.timeline.getSongSettings(songId) ?? { songId };
  }

  listSongSettings(): SongSettings[] {
    return this.timeline.listSongSettings();
  }

  /** Changes some of a song's settings, keeping the others. */
  updateSongSettings(change: SongSettings): SongSettings {
    return this.timeline.saveSongSettings({ ...this.getSongSettings(change.songId), ...change });
  }

  /** The effect bank: the looks the user saved (look-library.ts); a damaged list counts as empty. */
  getLooks(): SavedLook[] {
    const parsed = SavedLooksSchema.safeParse(this.timeline.getAppData("looks") ?? []);
    if (!parsed.success) this.logger.warn(`Saved looks unreadable: ${parsed.error.message}`);
    return parsed.success ? parsed.data : [];
  }

  saveLooks(looks: SavedLook[]): SavedLook[] {
    this.timeline.saveAppData("looks", looks);
    return looks;
  }

  // --- stages: the saved places to play (the room, a club); the app works with the active one's strips ---

  /**
   * The saved stages. Before the first save (or when unreadable): one stage with
   * every strip and the objects saved before there were stages.
   */
  private readStages(): Stages {
    const saved = this.timeline.getAppData("stages");
    if (saved) {
      const parsed = StagesSchema.safeParse(saved);
      if (parsed.success) return parsed.data;
      this.logger.warn(`Stages unreadable: ${parsed.error.message}`);
    }
    const legacy = z
      .array(StageObjectSchema)
      .safeParse(this.timeline.getAppData("stageObjects") ?? []);
    const stage: Stage = {
      id: "default",
      name: "Stage",
      deviceIds: this.timeline.listDevices().map((d) => d.id),
      placements: {},
      objects: legacy.success ? legacy.data : []
    };
    return { activeId: stage.id, groups: [], stages: [stage] };
  }

  private activeStage(stages = this.readStages()): Stage {
    return stages.stages.find((s) => s.id === stages.activeId) ?? stages.stages[0];
  }

  /** Saves the stages after `change` (made on a fresh copy) and plays on the active one's strips. */
  private changeStages(change: (stages: Stages) => void): Stages {
    const stages = this.readStages();
    change(stages);
    this.timeline.saveAppData("stages", StagesSchema.parse(stages));
    const before = this.showDevice()?.id;
    this.refreshDevices();
    const now = this.showDevice();
    if (now && now.id !== before) {
      // the regions' effect numbers follow the new first strip's list
      const names = this.wled.cachedCatalog(now.host)?.effects;
      if (names) this.syncEffectNames(names);
      for (const listener of this.catalogListeners) listener(now.id);
    }
    return stages;
  }

  /**
   * The strip whose effect list the editor shows and the regions' effect numbers
   * refer to: the stage's first. The others find effects by name (effectFor).
   */
  private showDevice(): WledDevice | undefined {
    return this.devices.values().next().value;
  }

  /** The order of the active stage's strips: the canvas order of those in no object. */
  orderDevices(ids: string[]): void {
    this.changeStages((stages) => {
      const stage = this.activeStage(stages);
      const known = [...new Set(ids)].filter((id) => stage.deviceIds.includes(id));
      // the others keep their places
      let next = 0;
      stage.deviceIds = stage.deviceIds.map((id) => (known.includes(id) ? known[next++] : id));
    });
  }

  listStages(): { activeId: string; stages: { id: string; name: string }[] } {
    const stages = this.readStages();
    return {
      activeId: this.activeStage(stages).id,
      stages: stages.stages.map(({ id, name }) => ({ id, name }))
    };
  }

  selectStage(id: string): void {
    this.changeStages((stages) => {
      if (!stages.stages.some((s) => s.id === id)) throw new Error(`No stage ${id}`);
      stages.activeId = id;
    });
  }

  /** A new empty stage, made the active one. */
  createStage(name: string): Stage {
    const stage: Stage = { id: randomUUID(), name, deviceIds: [], placements: {}, objects: [] };
    this.changeStages((stages) => {
      stages.stages.push(stage);
      stages.activeId = stage.id;
    });
    return stage;
  }

  renameStage(id: string, name: string): void {
    this.changeStages((stages) => {
      const stage = stages.stages.find((s) => s.id === id);
      if (stage) stage.name = name;
    });
  }

  /** Removes a stage (not the last one); its strips stay saved for the other stages. */
  deleteStage(id: string): void {
    this.changeStages((stages) => {
      if (stages.stages.length < 2) throw new Error("The last stage can't be deleted");
      stages.stages = stages.stages.filter((s) => s.id !== id);
      if (stages.activeId === id) stages.activeId = stages.stages[0].id;
    });
  }

  /** Shapes on the active stage's plan built from lines of strips. */
  getStageObjects(): StageObject[] {
    return this.activeStage().objects;
  }

  saveStageObjects(objects: StageObject[]): StageObject[] {
    this.changeStages((stages) => {
      this.activeStage(stages).objects = objects;
    });
    return objects;
  }

  /** The strip groups; `onStage`: the active stage has strips in it (else its regions play on all). */
  getStripGroups(): (StripGroup & { onStage: boolean })[] {
    const stages = this.readStages();
    const { objects, placements, deviceIds } = this.activeStage(stages);
    const inObjects = new Set(objects.flatMap((o) => o.lines.map((l) => l.deviceId)));
    const used = new Set([
      ...objects.flatMap((o) => o.lines.flatMap((l) => l.groups ?? [])),
      ...deviceIds.flatMap((id) => (inObjects.has(id) ? [] : (placements[id]?.groups ?? [])))
    ]);
    return stages.groups.map((g) => ({ ...g, onStage: used.has(g.id) }));
  }

  /**
   * Saves the strip groups and which strips of the active stage are in them: the
   * lines of its `objects`, and per device id the strips in no object.
   */
  saveStripGroups(
    groups: StripGroup[],
    objects: StageObject[],
    strips: Record<string, string[]>
  ): void {
    this.changeStages((stages) => {
      const stage = this.activeStage(stages);
      stages.groups = groups;
      stage.objects = objects;
      for (const [id, inGroups] of Object.entries(strips)) {
        const device = this.devices.get(id);
        if (!device) continue;
        const { x, y, rotation, flip } = device;
        stage.placements[id] = { x, y, rotation, flip, groups: inGroups };
      }
      // a removed group is gone from every stage
      const known = new Set(groups.map((g) => g.id));
      for (const { objects, placements } of stages.stages)
        for (const item of [...objects.flatMap((o) => o.lines), ...Object.values(placements)])
          item.groups = item.groups?.filter((id) => known.has(id));
    });
  }

  /** Songs with the regions the DJ made, logged as training data (newest last). */
  getShowExamples(): ShowExample[] {
    return this.timeline.listSongData("showExamples").map(([, example]) => example as ShowExample);
  }

  /**
   * Keeps a song's regions as an example (replacing its earlier one); a song
   * without regions set by hand is dropped. Every song is kept: it is training data.
   */
  saveShowExample(example: ShowExample): void {
    const kept = example.regions.length ? example : null;
    this.timeline.saveSongData("showExamples", example.songId, kept);
  }

  /**
   * Songs whose generated arrangement (where regions start) the generator's own check doubts, with
   * what it says. Not those the DJ has approved or edited since: they have looked.
   */
  getShowDoubts(): Record<string, string[]> {
    return Object.fromEntries(
      (this.timeline.listSongData("showDoubts") as [string, string[]][]).filter(
        ([songId]) =>
          !["approved", "edited"].includes(this.timeline.getSongSettings(songId)?.review ?? "")
      )
    );
  }

  /** The show generator's version of a song (resolved like the song's regions), or null. */
  getGeneratedShow(
    songId: string
  ): { at: string; regions: Region[]; why: Record<string, string> } | null {
    const stored = this.timeline.getSongData("generatedShows", songId) as GeneratedShow | null;
    if (!stored || !Array.isArray(stored.regions)) return null;
    const show = showBehind(stored, this.timeline.listRegions(songId));
    const grid = songId === this.songId ? this.grid : NO_GRID;
    // the generator's file is outside data: regions that do not parse are left out
    const regions: StoredRegion[] = [];
    const why: Record<string, string> = {};
    show.regions.forEach((raw, i) => {
      const parsed = StoredRegionSchema.safeParse(raw);
      if (!parsed.success) return;
      regions.push(parsed.data);
      // the generator's reason per region id (its reasons list runs parallel to its regions)
      const reason = (show.reasons?.[i] as { why?: unknown } | undefined)?.why;
      if (typeof reason === "string") why[parsed.data.id] = reason;
    });
    if (regions.length < show.regions.length)
      this.logger.warn(
        `Generated show: ${show.regions.length - regions.length} regions did not parse`
      );
    return { at: String(show.at ?? ""), regions: resolveRegions(regions, grid).regions, why };
  }

  /** The moments the DJ marked as feeling off in a song, oldest first. */
  getOffMarks(songId: string): OffMark[] {
    return (this.timeline.getSongData("offMarks", songId) as OffMark[] | null) ?? [];
  }

  /** Marks song time `ms` as feeling off, with what is on air then and why. */
  addOffMark(songId: string, ms: number): OffMark {
    const mark = offMarkOf(this.listRegions(songId), ms, this.getGeneratedShow(songId)?.why ?? {});
    this.timeline.saveSongData("offMarks", songId, [...this.getOffMarks(songId), mark]);
    return mark;
  }

  /** Forgets a song's marks (once they are dealt with). */
  clearOffMarks(songId: string): void {
    this.timeline.saveSongData("offMarks", songId, null);
  }

  /** What the DJ picked among versions of parts, by song. */
  getVersionPicks(): Record<string, VersionPick[]> {
    return Object.fromEntries(
      this.timeline.listSongData("versionPicks") as [string, VersionPick[]][]
    );
  }

  saveVersionPicks(songId: string, picks: VersionPick[]): void {
    this.timeline.saveSongData("versionPicks", songId, picks.length ? picks : null);
  }

  listRegions(songId: string): Region[] {
    return this.resolved(songId);
  }

  countRegionsBySong(): Record<string, number> {
    return this.timeline.countRegionsBySong();
  }

  /** Replaces all of a song's regions (a generated show, saved by the batch). */
  replaceSongRegions(songId: string, regions: RegionInput[]): number {
    // all or nothing: an invalid region must not leave the song with half a show
    this.timeline.replaceRegions(
      songId,
      regions.map((region) =>
        isChild(region) ? { ...region, songId } : this.namedEffect({ ...region, songId })
      )
    );
    if (songId === this.songId) this.refreshRegions();
    return regions.length;
  }

  upsertRegion(input: RegionInput): Region {
    const [stored] = this.saveRegions([input]);
    const regions = stored.songId === this.songId ? this.regions : this.resolved(stored.songId);
    return regions.find((r) => r.id === stored.id) ?? (stored as Region);
  }

  /**
   * Saves one edit of the timeline, all of it or (a throw) nothing. The copies of a deleted
   * original come with their new one among `inputs`. Throws for an edit of a show another
   * program has replaced since.
   */
  saveRegions(inputs: RegionInput[], deleteIds: string[] = []): StoredRegion[] {
    const stored = this.timeline.inTransaction(() => {
      this.refuseReplaced(inputs, deleteIds);
      for (const id of deleteIds) this.timeline.deleteRegion(id);
      return inputs.map((r) => this.timeline.upsertRegion(isChild(r) ? r : this.namedEffect(r)));
    });
    // without reading the whole song again
    const regions = new Map<string, StoredRegion | Region>(this.regions.map((r) => [r.id, r]));
    const changed = new Set(deleteIds.filter((id) => regions.delete(id)));
    for (const r of stored) {
      if (r.songId !== this.songId) continue;
      regions.set(r.id, r);
      changed.add(r.id);
    }
    if (!changed.size) return stored;
    const merged = resolveRegions([...regions.values()], this.grid);
    this.orphaned ||= merged.orphans.length > 0;
    if (this.orphaned) this.refreshRegions();
    else this.setRegions(merged.regions);
    // Edits to the region currently on air must reach the strip, and to a parent its children.
    for (const r of this.regions) if (r.parentId && changed.has(r.parentId)) changed.add(r.id);
    for (const [key, regionId] of this.applied) {
      if (regionId !== null && changed.has(regionId)) this.applied.set(key, STALE);
    }
    if (this.transport.isPlaying()) this.tick();
    else if (this.stillAt !== null) this.refreshStill();
    else if (deleteIds.length) this.endPreview(); // also one that waits for its overlay segments
    return stored;
  }

  private refuseReplaced(inputs: RegionInput[], deleteIds: string[]): void {
    const taken =
      this.takeOutsideShow() &&
      inputs.some((r) => r.songId === this.songId) &&
      // an edit of the new show itself: the editor read it before it was noticed here
      !inputs.some((r) => this.regions.some((now) => now.id === r.id));
    const old =
      inputs.some(
        (r) => this.replaced.has(r.id ?? "") || (isChild(r) && this.replaced.has(r.parentId))
      ) ||
      // a whole show in place of the gone one (from a file, a redo): it would mix with the new one
      (inputs.length > 0 && deleteIds.some((id) => this.replaced.has(id)));
    if (!taken && !old) return;
    // undo of the replacement: the old show comes back whole, in place of the new one
    const left = new Set([...deleteIds, ...inputs.map((r) => r.id)]);
    const whole =
      inputs.every((r) => r.songId === this.songId) && this.regions.every((r) => left.has(r.id));
    if (taken || !whole)
      throw new Error("This song's show was just replaced from outside the editor");
    this.replaced.clear();
  }

  /** Deletes a region; a parent's children stay, its longest child takes over as the parent. */
  deleteRegion(id: string): void {
    this.takeOutsideShow();
    const gone = this.timeline.getRegion(id);
    this.timeline.deleteRegion(id);
    const loaded = gone?.songId === this.songId;
    if (!gone) this.refreshRegions(); // removed by another process: memory may still have it
    if (gone && !isChild(gone)) {
      // the loaded song's regions are already resolved in memory: a batch delete stays off the database
      const rest = loaded
        ? this.regions.filter((r) => r.id !== id)
        : resolveRegions(
            this.timeline.listRegions(gone.songId).concat(gone),
            NO_GRID
          ).regions.filter((r) => r.id !== id);
      const promoted = promoteChildren(rest, id);
      for (const r of promoted) this.timeline.upsertRegion(r);
      if (loaded) {
        const byId = new Map(promoted.map((r) => [r.id, r]));
        const others = this.regions.filter((r) => r.id !== id).map((r) => byId.get(r.id) ?? r);
        this.setRegions(resolveRegions(others, this.grid).regions);
      }
    } else if (loaded) {
      this.setRegions(
        resolveRegions(
          this.regions.filter((r) => r.id !== id),
          this.grid
        ).regions
      );
    }
    for (const [key, regionId] of this.applied) {
      if (regionId === id) this.applied.set(key, STALE);
    }
    if (this.transport.isPlaying()) this.tick();
    // paused: the still frame without it
    else if (this.stillAt !== null) this.previewAt(this.stillAt);
    else this.endPreview(); // also one that waits for its overlay segments
  }

  // --- WLED devices ---

  listDevices(): WledDevice[] {
    return [...this.devices.values()];
  }

  upsertDevice(input: WledDeviceInput): WledDevice {
    const saved = this.timeline.listDevices();
    // a strip saved for another stage is added to this one as itself (its regions come along)
    const previous = input.id
      ? saved.find((d) => d.id === input.id)
      : ((input.mac ? saved.find((d) => d.mac === input.mac) : undefined) ??
        // by address only when one side's MAC isn't known: else another strip got its old address
        saved.find((d) => d.host === input.host && !(input.mac && d.mac)));
    // the MAC is learnt by discovery; an edit from a copy without it must not erase it
    const { x, y, rotation, flip } = input;
    let groups: string[] | undefined;
    const stored = this.timeline.upsertDevice({
      ...input,
      // added again (to another stage): how it was set up stays
      ...(!input.id &&
        previous && {
          latencyMs: previous.latencyMs,
          idle: previous.idle,
          variation: previous.variation
        }),
      id: input.id ?? previous?.id,
      // at another address typed in by hand it may be another strip: discovery tells
      mac: input.mac ?? (previous?.host === input.host ? previous.mac : null) ?? null,
      // the place is the stage's (placements); the strip's own stays for stages without one
      ...(previous && { x: previous.x, y: previous.y, rotation: previous.rotation })
    });
    const moved = !!previous && previous.host !== stored.host;
    this.changeStages((stages) => {
      const stage = this.activeStage(stages);
      if (!stage.deviceIds.includes(stored.id)) stage.deviceIds.push(stored.id);
      // back after a removal (undo): in the groups it was in, as far as they are still there
      groups =
        stage.placements[stored.id]?.groups ??
        input.groups?.filter((id) => stages.groups.some((g) => g.id === id));
      stage.placements[stored.id] = { x, y, rotation, flip, groups };
    });
    // the live view was requested on the old host's connection, which another strip that
    // got its address may have been using already
    if (moved)
      for (const id of this.liveDeviceIds) {
        const device = this.devices.get(id);
        if (device) this.wled.setLive(device.host, true);
      }
    return { ...stored, x, y, rotation, flip, groups };
  }

  /** Listen for device changes made by the backend itself. */
  onDevicesChanged(listener: () => void): () => void {
    this.deviceListeners.add(listener);
    return () => this.deviceListeners.delete(listener);
  }

  /** Takes a strip off the active stage; deleted for good once no stage has it. */
  deleteDevice(id: string): void {
    const stages = this.changeStages((all) => {
      const stage = this.activeStage(all);
      stage.deviceIds = stage.deviceIds.filter((d) => d !== id);
      delete stage.placements[id];
    });
    if (stages.stages.some((s) => s.deviceIds.includes(id))) {
      this.liveDeviceIds.delete(id);
      return;
    }
    const device = this.timeline.listDevices().find((d) => d.id === id);
    this.timeline.deleteDevice(id);
    if (device) this.wled.forget(device.host);
    this.liveDeviceIds.delete(id);
    this.refreshDevices();
  }

  /**
   * DJ mode: no network scans in the background while the decks play, unless a strip
   * is gone (it may be back under another address, which only a scan finds).
   */
  holdScans(on: boolean): void {
    this.discovery.held = () =>
      on && this.listDevices().every((d) => this.wled.status(d.host).connected);
  }

  /** WLED devices on the network, with the id of the saved device each one is (if any). */
  async discoverDevices(): Promise<(DiscoveredWled & { deviceId: string | null })[]> {
    const found = await this.discovery.discover();
    const saved = [...this.devices.values()];
    return found.map((d) => ({
      ...d,
      deviceId: saved.find((s) => s.mac === d.mac || (!s.mac && s.host === d.host))?.id ?? null
    }));
  }

  /**
   * Keep saved devices reachable: a device found under a new IP gets its host
   * updated; one saved by IP only learns its MAC.
   */
  private followDevice(found: Pick<DiscoveredWled, "mac" | "host">): void {
    const device = [...this.devices.values()].find(
      (d) => d.mac === found.mac || (!d.mac && d.host === found.host)
    );
    if (!device) {
      // a strip of another stage: found again there under its new address
      const other = this.timeline.listDevices().find((d) => d.mac === found.mac);
      if (other && other.host !== found.host) {
        this.wled.moved(other.host, found.host);
        this.timeline.upsertDevice({ ...other, host: found.host });
      }
      return;
    }
    if (device.mac === found.mac && device.host === found.host) return;
    if (device.host !== found.host) {
      this.logger.log(`WLED "${device.name}" moved ${device.host} -> ${found.host}`);
      this.wled.moved(device.host, found.host);
    }
    // its light may be Home Assistant's by now: the paused frame stays away then
    if (!this.holdsStill()) {
      const held = this.heldKeys(); // plain WLED strips are still to be switched off
      this.dropPreview();
      this.previewed = new Set(held);
    }
    this.upsertDevice({ ...device, host: found.host, mac: found.mac });
    for (const listener of this.deviceListeners) listener();
  }

  async getCatalog(deviceId: string, refresh?: boolean): Promise<WledCatalog> {
    const catalog = await this.wled.getCatalog(this.requireDevice(deviceId), refresh);
    if (deviceId === this.showDevice()?.id) this.syncEffectNames(catalog.effects);
    return catalog;
  }

  /**
   * A region with the name of its effect from the show device's effect list (when
   * known), its settings made consistent with the effect's catalog entry
   * (normalizeEffect()).
   */
  private namedEffect<T extends { effect: WledEffect }>(region: T): T {
    const device = this.showDevice();
    const names = device && this.wled.cachedCatalog(device.host)?.effects;
    // saved without its name (effect list not loaded): the next sync names it
    if (!names) this.syncedNames = this.syncingNames = null;
    // a name wins over the number: an undone or pasted region may have the number of an
    // earlier effect list (picking an effect in the editor sets its name)
    const effect = normalizeEffect(names ? withEffectName(region.effect, names) : region.effect);
    return effect === region.effect ? region : { ...region, effect };
  }

  /**
   * Regions that know their effect's name follow it to its number in the show
   * device's effect list `names` (a firmware with another layout); regions
   * without one learn it. Saved right away.
   */
  private syncEffectNames(names: readonly string[]): void {
    // The same list as last time or one already being walked: the regions follow it
    // already (new and edited ones are named when saved, see namedEffect()).
    // Spares reading every song's regions.
    const list = names.join("\n");
    if ((this.syncingNames ?? this.syncedNames) === list) return;
    this.syncingNames = list;
    // the open song first: it may be playing
    const songIds = Object.keys(this.timeline.countRegionsBySong()).sort(
      (a, b) => Number(b === this.songId) - Number(a === this.songId)
    );
    let next = 0;
    let moved = 0;
    let lost = 0;
    const walk = () => {
      // a newer list arrived meanwhile: its own walk owns the result now
      if (this.syncingNames !== list) return;
      if (next >= songIds.length) {
        this.syncingNames = null;
        this.syncedNames = list;
        if (moved) this.logger.log(`${moved} regions moved to their effect's new number`);
        if (lost) this.logger.warn(`${lost} regions have an effect the strip no longer has`);
        this.takeOutsideShow(); // before the refresh, which would hide that it was replaced
        this.refreshRegions();
        return;
      }
      // one song per turn, each in one commit: reading every song at once blocks the app
      this.timeline.inTransaction(() => {
        for (const region of this.timeline.listRegions(songIds[next])) {
          if (isChild(region)) continue;
          const effect = withEffectName(region.effect, names);
          // neither its name nor its number is on the device: the region shows no effect
          const slot = names[effect.fx];
          if (!slot || slot === "RSVD" || (effect.fxName && slot !== effect.fxName)) lost++;
          if (effect === region.effect) continue;
          this.timeline.upsertRegion({ ...region, effect });
          if (effect.fx !== region.effect.fx) moved++;
        }
      });
      next++;
      setImmediate(step); // not setTimeout: Windows rounds it up, thousands of songs add up
    };
    const step = () => {
      try {
        walk();
      } catch (error) {
        // e.g. a locked database: the next catalog tries again
        this.syncingNames = null;
        this.logger.error(`Following the strip's effect list failed: ${(error as Error).message}`);
      }
    };
    step();
  }

  /**
   * Send a region's effect immediately (live preview while editing) to the strips it
   * plays on, spread over them; on a higher layer on the overlay segments, as in
   * playback. Only one region is previewed at a time, so other previewed
   * segments switch off.
   */
  preview(region: RegionLook, anchor?: PreviewAnchor): void {
    if (!this.enabled) return;
    // the segments per device (an overlay that is still being set up: not this time)
    const targets = [...this.devices.values()].flatMap((device) =>
      this.segmentsOf(region, device).map((seg) => ({ device, seg }))
    );
    const keys = new Set(targets.map((t) => segKey(t.device.id, t.seg)));
    const held = this.heldKeys(); // before the new frame counts as sent
    this.stillSentAt = this.stillAskedAt = performance.now();
    this.stillAt = null; // one region previewed (editing): no longer the song's still frame
    this.previewing = { region, anchor };
    this.switchOff(new Set([...held.filter((k) => !keys.has(k)), ...this.bareUnder(keys)]));
    for (const { device, seg } of targets) this.applyStill(device, seg, region, anchor);
    this.previewed = keys;
  }

  /**
   * The still frame of the song at `atMs` (paused with live preview on): every
   * region on air then, on every strip it plays on, each layer on its overlay
   * segment with its blend, as playback shows that moment and the stage view
   * draws it. Exactly at `atMs` (no early switch as in playback). Segments
   * previewed before and not on air now switch off.
   */
  previewAt(atMs: number): void {
    if (!this.enabled) return;
    const held = this.heldKeys(); // before the new frame counts as sent
    this.stillSentAt = this.stillAskedAt = performance.now();
    this.stillAt = atMs;
    this.previewing = null;
    const run = ++this.stillRun;
    const owners = new Map<string, { device: WledDevice; seg: number; region: Region }>();
    /** Strips whose overlay segments for a layer on air are still being set up. */
    const pending = new Map<WledDevice, Region[]>();
    // sorted by start: on overlap within a layer the later region wins, as in playback
    for (const region of this.regions) {
      if (region.startMs > atMs) break;
      if (region.hidden || atMs >= region.endMs) continue;
      for (const device of this.devices.values()) {
        const segs = this.segmentsOf(region, device);
        if (!segs.length && this.ownSegmentsOf(region, device).length)
          pending.set(device, [...(pending.get(device) ?? []), region]);
        for (const seg of segs) owners.set(segKey(device.id, seg), { device, seg, region });
      }
    }
    // a one-off still frame: once the overlays exist, send it again with its layers
    for (const [device, regions] of pending)
      void this.overlays.idle(device.host).then(() => {
        // set-up failed (strip offline, no free segments): trying again here would never end
        if (!regions.some((region) => this.segmentsOf(region, device).length)) return;
        // sent again meanwhile: that call waits for the strips left, else each of n strips doubles the calls
        if (this.stillRun !== run) return;
        if (this.stillAt === atMs && !this.transport.isPlaying()) this.previewAt(atMs);
      });
    const lit = new Set(owners.keys());
    this.switchOff(new Set([...held.filter((k) => !lit.has(k)), ...this.bareUnder(lit)]));
    for (const { device, seg, region } of owners.values()) {
      const anchor = { regionStartMs: region.startMs, atMs };
      this.applyStill(device, seg, region, anchor);
    }
    this.previewed = lit;
  }

  /**
   * One previewed segment, held still: the frame the effect (with its curves) has
   * at `anchor.atMs` in the song (exact for clock effects), or without an anchor
   * the effect as it is. Previews only happen while paused.
   */
  private applyStill(
    device: WledDevice,
    seg: number,
    region: RegionLook,
    anchor: PreviewAnchor | undefined
  ): void {
    const { automation } = region;
    const effect = this.effectFor(device, region.effect);
    const shown = anchor
      ? effectAt(effect, automation, anchor.atMs - anchor.regionStartMs)
      : effect;
    const clock = anchor
      ? this.regionClock({ effect, automation, startMs: anchor.regionStartMs }, anchor.atMs, true)
      : this.clockFor(effect);
    this.applyPlaced(device, seg, region, shown, clock, {
      timebaseMs: clock && anchor ? anchor.atMs + this.leadMs(device) : undefined,
      hold: true
    });
    // The strip no longer shows whatever the scheduler last applied there.
    this.applied.delete(segKey(device.id, seg));
  }

  /** Sends a segment as JSON, placed and varied as the state stream plays it (see onStrip). */
  private applyPlaced(
    device: WledDevice,
    seg: number,
    { layer, spread, stripGroup }: Pick<RegionLook, "layer" | "spread" | "stripGroup">,
    effect: WledEffect,
    clock: CycleClock | undefined,
    opts: { timebaseMs?: number; hold?: boolean }
  ): void {
    const place = this.placeOf(device, seg, stripGroup);
    if (!place) return;
    const placed = onStrip(
      {
        segId: seg,
        effect,
        // shifts by the variation's share of a cycle: position 0 is where the clock stands
        clock: clock && { periodMs: clock.periodMs, position: 0 },
        reverse: clock?.mirrored
      },
      spread,
      place,
      device.variation ?? undefined
    );
    const shift = placed.clock?.position ?? 0;
    this.wled.applySegment(device, seg, placed.effect!, {
      clock: clock && {
        ...clock,
        // `reverse` has it already
        mirrored: undefined,
        ...(clock.startMs !== undefined && { startMs: clock.startMs - shift * clock.periodMs })
      },
      ...opts,
      reverse: !!placed.reverse,
      window: placed.window,
      blendMode: layerBlendMode({ layer, effect })
    });
  }

  /** Whether the show is on (top-bar switch not on "Off"). */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Turn the whole show on/off. Off switches off every segment the app lit and
   * stops sending effects (playback and previews) until it is turned on again.
   */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.switchOff(this.litKeys());
      this.applied.clear();
      this.dropPreview();
      this.waiting.clear();
    } else if (this.transport.isPlaying()) {
      this.resync();
    }
  }

  /** End live preview: previewed segments switch off (playback re-applies the timeline). */
  endPreview(): void {
    this.switchOff(this.heldKeys());
    this.dropPreview();
  }

  /** Forgets the preview (what it lit is switched off, or taken over, by the caller). */
  private dropPreview(): void {
    this.previewed.clear();
    this.stillAt = null;
    this.previewing = null;
  }

  // --- live LED view ---

  /** Stream these devices' live LED colors to listeners (empty = stop all). */
  setLiveDevices(deviceIds: string[]): void {
    const next = new Set(deviceIds);
    for (const id of this.liveDeviceIds) {
      const device = this.devices.get(id);
      if (device && !next.has(id)) this.wled.setLive(device.host, false);
    }
    for (const id of next) {
      const device = this.devices.get(id);
      if (device && !this.liveDeviceIds.has(id)) this.wled.setLive(device.host, true);
    }
    this.liveDeviceIds = next;
  }

  onLiveFrame(listener: LiveFrameListener): () => void {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  }

  // --- transport control (delegated; renderer audio is the source of truth) ---

  play(fromMs?: number): void {
    this.transport.play(fromMs);
    this.asleep = false;
    // The scheduler takes over every segment, previewed ones included.
    const previewed = [...this.previewed];
    this.dropPreview();
    this.resync();
    // a previewed region deleted or moved since: its segments aren't in the timeline any more
    const left = previewed.filter((key) => !this.applied.has(key));
    const keeps = (key: string) => this.devices.get(this.splitKey(key)[0])?.idle === "keep";
    for (const key of left.filter(keeps)) this.kept.add(key);
    this.switchOff(left.filter((key) => !keeps(key)));
    this.startLoop();
  }

  /** The strip follows playback: pausing switches off what the timeline turned on. */
  pause(): void {
    this.transport.pause();
    this.stopLoop();
    // kept effects too: nothing is sent from here on, so after 30 s the strip is Home Assistant's
    // again, and switching them off later would switch off its light
    this.switchOff(new Set([...this.applied.keys(), ...this.kept]));
    this.applied.clear();
    this.waiting.clear();
  }

  /** Seeking while paused (e.g. clicking a region to edit it) sends nothing. */
  seek(timeMs: number): void {
    this.transport.seek(timeMs);
    if (this.transport.isPlaying()) this.resync();
  }

  stop(): void {
    this.transport.stop();
    this.stopLoop();
    this.switchOff(this.litKeys());
    this.applied.clear();
    this.dropPreview();
    this.waiting.clear();
  }

  /** Re-anchor the main clock to the renderer's reported playback time. */
  sync(timeMs: number): void {
    // Timing diagnostics: how far the main-process clock drifted from the audio.
    const driftMs = this.transport.currentTimeMs() - timeMs;
    if (Math.abs(driftMs) > 30)
      this.logger.debug(`sync drift ${driftMs.toFixed(0)} ms at ${timeMs.toFixed(0)}`);
    this.transport.sync(timeMs);
  }

  getState(): TransportState {
    return this.transport.getState();
  }

  /** Loop playback over a range of the song (the renderer seeks back at its end); null ends it. */
  setLoop(range: { startMs: number; endMs: number } | null): void {
    this.playLoop = range && range.endMs > range.startMs ? range : null;
  }

  /**
   * Song time `t` as playback will reach it: past the loop's end (while the music
   * is in or after the loop) it is back at the loop's start.
   */
  private looped(t: number, nowMs = this.transport.currentTimeMs()): number {
    const loop = this.playLoop;
    if (!loop || t < loop.endMs || nowMs < loop.startMs) return t;
    return loop.startMs + ((t - loop.endMs) % (loop.endMs - loop.startMs));
  }

  /** The song time a device is sent now: its lead time ahead of the music, through the loop. */
  private sentAt(device: WledDevice): number {
    return this.looped(this.transport.currentTimeMs() + this.leadMs(device));
  }

  // --- scheduler ---

  private refreshDevices(): void {
    // a strip without the state stream gets a region once: again as it is set up now
    const look = (d: WledDevice) => {
      const own = this.wled.ownSegmentIds(d.host);
      // the direction comes from its object's lines, when it is in one
      const flips = (own.length ? own : [0]).map((id) => !!this.placeOf(d, id)?.flip);
      return JSON.stringify([d.host, flips, d.variation ?? null, d.latencyMs]);
    };
    const before = this.devices;
    // while they are still here: a strip given back to Home Assistant isn't lit by the app any more
    const lit = [...this.litKeys()];
    const looked = new Map([...before.values()].map((d) => [d.id, look(d)]));
    const stage = this.activeStage();
    this.stage = stage;
    const saved = new Map(this.timeline.listDevices().map((d) => [d.id, d]));
    // in the stage's order: the canvas lays the strips out like this
    this.devices = new Map(
      stage.deviceIds.flatMap((id) => {
        const d = saved.get(id);
        return d ? [[id, { ...d, ...stage.placements[id] }] as const] : [];
      })
    );
    const hosts = new Set([...this.devices.values()].map((d) => d.host));
    // strips of another stage: no connection, nothing sent
    for (const device of before.values()) {
      const now = this.devices.get(device.id);
      if (!now) this.switchOffRemoved(device, lit);
      // another address typed in, maybe another strip's (discovery, which follows a strip, gives
      // its MAC): the one there until now goes off
      else if (now.host !== device.host && !now.mac && !hosts.has(device.host))
        this.switchOffAt(device, lit);
      if (!now || now.host !== device.host) this.wled.forget(device.host);
    }
    for (const device of this.devices.values()) {
      this.wled.connect(device);
      const old = before.get(device.id);
      // a new connection knows nothing of the live view asked for earlier
      if (old?.host !== device.host && this.liveDeviceIds.has(device.id))
        this.wled.setLive(device.host, true);
      if (!old || looked.get(device.id) === look(device) || this.wled.canStream(device.host))
        continue;
      for (const [key, regionId] of this.applied)
        if (regionId !== null && this.splitKey(key)[0] === device.id) this.applied.set(key, STALE);
    }
    this.resendStill();
  }

  /**
   * Whether the strips still hold the frame sent last: after HANDBACK_MS without the app they
   * are Home Assistant's again, and a scene chosen there must not bring the old frame back.
   */
  private holdsStill(): boolean {
    return performance.now() - this.stillSentAt < HANDBACK_MS;
  }

  /** Paused: the held frame with an edit just saved, once for all regions of one edit. */
  private refreshStill(): void {
    if (this.stillAt === null || this.stillTimer) return;
    this.stillTimer = setTimeout(() => {
      this.stillTimer = null;
      this.resendStill();
    }, STILL_DELAY_MS);
  }

  /** Paused: the held frame again, on the strips and places as they are now. */
  private resendStill(): void {
    if (this.transport.isPlaying()) return;
    if (this.stillAt !== null) this.previewAt(this.stillAt);
    else if (this.previewing) this.preview(this.previewing.region, this.previewing.anchor);
  }

  /** A strip that left the stage: what the app lit on it goes off, nothing would do so later. */
  private switchOffRemoved(device: WledDevice, lit: string[]): void {
    const isOn = (key: string) => this.splitKey(key)[0] === device.id;
    this.switchOffAt(device, lit);
    for (const keys of [this.applied, this.previewed, this.kept, this.waiting, this.automationSent])
      for (const key of keys.keys()) if (isOn(key)) keys.delete(key);
  }

  /** What of `lit` is on at the device's address goes off, over HTTP: its connection closes now. */
  private switchOffAt(device: WledDevice, lit: string[]): void {
    const segIds = lit.map((key) => this.splitKey(key)).filter(([id]) => id === device.id);
    void this.wled.segmentsOffNow(
      device.host,
      segIds.map(([, segId]) => segId)
    );
  }

  /** The open song's tempo. */
  private get tempo(): Tempo {
    return this.grid.tempo ?? steadyTempo(60000 / 120);
  }

  /** Cycle clock for clock-driven effects: `period` beats at the song's BPM now. */
  private clockFor(effect: WledEffect): CycleClock | undefined {
    if (!effect.clock || !effect.period) return undefined;
    return { periodMs: beatMsAt(this.tempo, this.transport.currentTimeMs()) * effect.period };
  }

  /**
   * Cycle clock of a region's clock effect at song time `nowMs`. With an automated
   * period the phase is the integral over the region so far, so the anchor is
   * placed where the current period would reach that phase now.
   */
  private regionClock(
    region: Pick<Region, "effect" | "automation" | "startMs">,
    nowMs: number,
    hold = false
  ): CycleClock | undefined {
    const tRel = Math.max(0, nowMs - region.startMs);
    const current = effectAt(region.effect, region.automation, tRel);
    if (!current.clock || !current.period) return undefined;
    const clock = regionClockAt(region, this.tempo, tRel);
    return {
      periodMs: clock.periodMs,
      startMs: nowMs - clock.position * clock.periodMs,
      holdAtMs: hold || clock.hold ? nowMs : undefined,
      mirrored: clock.mirrored
    };
  }

  /**
   * How far ahead (ms) of the music a device is sent its state, so the LEDs light
   * on the beat: the measured delay to the LEDs (wled.client measuredDelayMs; 0
   * for devices without the probe) plus the device's own offset (latencyMs), which
   * covers what can't be measured, e.g. sound travelling from distant speakers.
   */
  private leadMs(device: WledDevice): number {
    return (this.wled.measuredDelayMs(device.host) ?? 0) + device.latencyMs;
  }

  /** How each device's link is doing, for the header badge. */
  deviceHealth(): DeviceHealth[] {
    return [...this.devices.values()].map((device) => {
      // festival_fx effects the app has no definition for: the strip runs other firmware
      const unknown = (this.wled.cachedCatalog(device.host)?.effects ?? []).filter(
        (name) => name.startsWith("Fest ") && !effectDef(name)
      );
      return {
        id: device.id,
        name: device.name,
        host: device.host,
        ...this.wled.status(device.host),
        liveView: this.liveDeviceIds.has(device.id),
        unknownEffects: unknown.slice(0, MAX_LISTED_UNKNOWN_EFFECTS),
        unknownEffectCount: unknown.length
      };
    });
  }

  /** Measured delay (ms) from sending to the LEDs, per device (null = not measured). */
  measuredDelays(): Record<string, number | null> {
    return Object.fromEntries(
      [...this.devices.values()].map((d) => [d.id, this.wled.measuredDelayMs(d.host)])
    );
  }

  private requireDevice(id: string): WledDevice {
    const device = this.devices.get(id);
    if (!device) throw new Error(`Unknown WLED device ${id}`);
    return device;
  }

  /** Every segment the app may have left lit. */
  private litKeys(): Set<string> {
    return new Set([...this.applied.keys(), ...this.heldKeys(), ...this.kept]);
  }

  /**
   * Previewed segments still the app's: a festival strip gave them back to Home Assistant after
   * HANDBACK_MS, and switching them off would switch off its light.
   */
  private heldKeys(): string[] {
    const held = this.holdsStill();
    return [...this.previewed].filter((key) => {
      const device = this.devices.get(this.splitKey(key)[0]);
      return held || !device || !this.wled.canStream(device.host);
    });
  }

  /** The strips' own segments under these overlays that no region lights: another light there shines through. */
  private bareUnder(lit: ReadonlySet<string>): string[] {
    const under = [...lit].map((key) => {
      const [deviceId, segId] = this.splitKey(key);
      return segKey(deviceId, this.overlays.baseOf(this.devices.get(deviceId)!.host, segId));
    });
    return [...new Set(under)].filter((key) => !lit.has(key));
  }

  private switchOff(keys: Iterable<string>): void {
    for (const key of keys) {
      this.kept.delete(key);
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId);
      if (device) this.wled.segmentOff(device, segId);
    }
  }

  private splitKey(key: string): [string, number] {
    const i = key.lastIndexOf(":");
    return [key.slice(0, i), Number(key.slice(i + 1))];
  }

  /**
   * After a jump in time, mark every segment the song uses as stale so the
   * next tick re-applies the right effect or switches it off.
   */
  private resync(): void {
    this.applied = new Map();
    this.waiting.clear();
    // show off: nothing was sent, so stop/pause must not switch the strips off (Home Assistant owns them)
    if (!this.enabled || this.asleep) return;
    for (const region of this.regions) {
      for (const device of this.devices.values()) {
        for (const segId of this.segmentsOf(region, device))
          this.applied.set(segKey(device.id, segId), STALE);
      }
    }
    this.tick();
  }

  private startLoop(): void {
    if (this.loopId) return;
    this.loopId = setInterval(() => this.tick(), SCHEDULER_INTERVAL_MS);
  }

  private stopLoop(): void {
    if (this.loopId) clearInterval(this.loopId);
    this.loopId = null;
  }

  /** The strip's own segments a region plays on: all of them, or those in its strip group. */
  private ownSegmentsOf({ stripGroup }: Pick<Region, "stripGroup">, device: WledDevice): number[] {
    const known = this.wled.ownSegmentIds(device.host);
    // not reported yet: every strip has segment 0
    const segIds = known.length ? known : [0];
    return stripGroup ? segIds.filter((id) => this.placeOf(device, id, stripGroup)) : segIds;
  }

  /**
   * The WLED segments a region plays on: the strip's own, or for a higher layer the
   * overlay segments over them (set up on first use; left out until then).
   */
  private segmentsOf(region: Pick<Region, "layer" | "stripGroup">, device: WledDevice): number[] {
    const segIds = this.ownSegmentsOf(region, device);
    const layer = region.layer ?? 0;
    if (!layer || !segIds.length) return segIds;
    const name = regionLayerSegmentName(layer);
    this.overlays.ensure(device, name);
    return segIds.flatMap((segId) => this.overlays.get(device.host, name, segId) ?? []);
  }

  /**
   * Where a segment (an overlay: the own segment under it) is in the scene. A
   * strip whose firmware can't show a window of the canvas gets none, so it plays
   * the whole effect. Null: not in strip group `group`.
   */
  placeOf(device: WledDevice, segId: number, group?: string): StripPlace | null {
    const base = this.overlays.baseOf(device.host, segId);
    const segment = this.wled.cachedCatalog(device.host)?.segments.find((s) => s.id === base);
    const place = stripPlace(
      {
        objects: this.stage?.objects ?? [],
        strips: [...this.devices.values()].map((d) => ({
          id: d.id,
          flip: d.flip,
          groups: d.groups,
          ledCount:
            this.wled.cachedCatalog(d.host)?.ledCount ??
            this.wled.savedLedCount(d) ??
            DEFAULT_LED_COUNT
        }))
      },
      device.id,
      segment ?? { start: 0, stop: Infinity },
      group
    );
    if (!place) return null;
    if (!segment) return { flip: !!device.flip }; // segments not read yet: which part it is isn't known
    return this.wled.takesWindows(device.host) ? place : { flip: place.flip };
  }

  /** The effect as `device` numbers it: found by name in its own effect list. */
  effectFor(device: WledDevice, effect: WledEffect): WledEffect {
    const names = effect.fxName && this.wled.cachedCatalog(device.host)?.effects;
    return names ? withEffectName(effect, names) : effect;
  }

  /**
   * Owner region per WLED segment at time t (+ device latency). On overlap within
   * a layer, the region that started last wins, since regions are sorted by startMs.
   * Streaming devices get a region SWITCH_AHEAD_MS before it starts (holding its
   * first frame until then, see streamedSegment), so its first beat isn't lost to
   * the scheduler's tick and the device's next frame.
   */
  private ownersAt(t: number): Map<string, Region> {
    const owners = new Map<string, Region>();
    // per device once: the song time it is sent, and from when a region is sent to it
    // (both through the loop: near its end, `from` may already be back at its start)
    const targets = [...this.devices.values()].map((device) => {
      const lead = t + this.leadMs(device);
      return {
        device,
        at: this.looped(lead, t),
        from: this.looped(lead + (this.wled.canStream(device.host) ? SWITCH_AHEAD_MS : 0), t)
      };
    });
    const latest = Math.max(-Infinity, ...targets.map((d) => Math.max(d.at, d.from)));
    /** Whether a region is sent: on air at `at`, or starting by `from` (sent ahead). */
    const sent = (region: Region, at: number, from: number) =>
      from >= at
        ? from >= region.startMs && at < region.endMs
        : // wrapped by the loop: on air now, or the loop's start sent ahead
          (at >= region.startMs && at < region.endMs) ||
          (from >= region.startMs && from < region.endMs);
    for (const region of this.regions) {
      // regions are sorted by start: this one and all after it start later for every device
      if (region.startMs > latest) break;
      if (region.hidden) continue; // eye off: plays nothing
      for (const { device, at, from } of targets) {
        if (!sent(region, at, from)) continue;
        for (const segId of this.segmentsOf(region, device))
          owners.set(segKey(device.id, segId), region);
      }
    }
    return owners;
  }

  private tick(): void {
    if (!this.enabled || this.asleep) return;
    const owners = this.ownersAt(this.transport.currentTimeMs());
    /** Streaming hosts whose segments changed owner: sent now, not at the next interval. */
    const changed = new Set<string>();

    for (const [key, region] of owners) {
      if (this.applied.get(key) === region.id) {
        // a region sent ahead starts now: released from its first frame right away
        if (this.waiting.has(key)) {
          const device = this.devices.get(this.splitKey(key)[0]);
          if (device && !this.isEarly(region, this.sentAt(device))) {
            this.waiting.delete(key);
            changed.add(device.host);
          }
        }
        continue;
      }
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId)!;
      this.applied.set(key, region.id);
      if (device.idle === "keep") this.kept.add(key);
      this.automationSent.delete(key);
      if (this.wled.canStream(device.host)) {
        changed.add(device.host);
        continue;
      }
      // For clock (Fest) effects the device clock is set to the song time it will
      // be showing, so cycle 0 starts exactly at the (beat-snapped) region start
      // and joining a region mid-way (seek) shows the phase of that point.
      // Regular WLED effects keep the device's own clock: many store absolute
      // times (e.g. Android: SEGENV.step = strip.now + delay) and would stall
      // when the clock jumps backwards without an effect change.
      this.logger.debug(
        `apply fx ${region.effect.fx} seg ${segId} at t=${this.transport.currentTimeMs().toFixed(0)} ` +
          `(region ${region.startMs.toFixed(0)}–${region.endMs.toFixed(0)}, lead ${this.leadMs(device).toFixed(1)})`
      );
      const now = this.sentAt(device);
      const clock = this.regionClock(region, now);
      const effect = this.effectFor(device, this.effectNow(region, now - region.startMs));
      this.applyPlaced(device, segId, region, effect, clock, {
        timebaseMs: clock ? now : undefined
      });
    }

    this.sendAutomation(owners);

    // set to switch off since: what it kept goes off below
    for (const key of this.kept) {
      if (this.devices.get(this.splitKey(key)[0])?.idle !== "off") continue;
      this.kept.delete(key);
      if (!this.applied.has(key)) this.applied.set(key, STALE);
    }

    // Segments that lost their region: honour the device's idle behaviour. Keys
    // with a null value were already switched off.
    for (const [key, regionId] of this.applied) {
      if (owners.has(key) || regionId === null) continue;
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId);
      if (device?.idle === "off") {
        this.logger.debug(`off seg ${segId} at t=${this.transport.currentTimeMs().toFixed(0)}`);
        if (this.wled.canStream(device.host)) changed.add(device.host);
        else this.wled.segmentOff(device, segId);
        this.applied.set(key, null);
      } else {
        // idle "keep": the segment leaves the state stream, so the device's stream
        // failsafe (no packets for 2 s) doesn't replace the kept effect
        if (device && this.wled.canStream(device.host)) this.wled.releaseSegment(device, segId);
        this.applied.delete(key);
        // also when "keep" was chosen after the region started (STALE: maybe never lit)
        if (device && regionId !== STALE) this.kept.add(key);
      }
    }

    for (const key of this.bareUnder(new Set(owners.keys()))) {
      if (this.applied.has(key) || this.kept.has(key)) continue; // off already, or the look kept
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId)!;
      if (this.wled.canStream(device.host)) changed.add(device.host);
      else this.wled.segmentOff(device, segId);
      this.applied.set(key, null);
    }

    this.streamState(owners, changed);
    this.holdKept();
  }

  /** Strips with nothing but a kept effect in a gap of the song: they stay the app's. */
  private holdKept(): void {
    if (!this.transport.isPlaying()) return;
    const wall = Date.now();
    for (const key of this.kept) {
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId);
      if (!device || !this.wled.canStream(device.host)) continue;
      if (Math.abs(wall - (this.streamSentAt.get(device.host) ?? 0)) < KEEP_ALIVE_MS) continue;
      this.wled.releaseSegment(device, segId); // changes nothing on the strip
      this.streamSentAt.set(device.host, wall);
    }
  }

  /**
   * UDP state stream: every streaming device gets all segments the timeline
   * controls (regions on air, and switched-off ones as off) every
   * WLED_STREAM_INTERVAL_MS, or right away when `changed` lists it.
   */
  private streamState(owners: Map<string, Region>, changed: Set<string>): void {
    if (!this.transport.isPlaying()) return;
    const wall = Date.now();
    const packets = new Map<string, StreamSegment[]>();
    const upcoming = new Map<string, Map<number, StreamSegment["next"]>>();
    for (const [key, regionId] of this.applied) {
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId);
      if (!device || !this.wled.canStream(device.host)) continue;
      const due =
        changed.has(device.host) ||
        // abs: Windows sets its clock back by seconds at times, the lights must not wait for it
        Math.abs(wall - (this.streamSentAt.get(device.host) ?? 0)) >= WLED_STREAM_INTERVAL_MS;
      if (!due) continue;
      const region = owners.get(key);
      if (region) {
        // a region sent ahead holds its first frame until the tick releases it (see tick)
        if (this.isEarly(region, this.sentAt(device))) this.waiting.add(key);
        else this.waiting.delete(key);
      }
      const segment: StreamSegment | null = region
        ? this.streamedSegment(region, device, segId)
        : regionId === null
          ? { segId }
          : null;
      if (!segment) continue;
      if (this.wled.canStreamAhead(device.host)) {
        if (!upcoming.has(device.id)) upcoming.set(device.id, this.upcoming(device));
        segment.next = upcoming.get(device.id)!.get(segId);
      }
      const list = packets.get(device.host) ?? [];
      list.push(segment);
      packets.set(device.host, list);
    }
    for (const [host, segments] of packets) {
      this.wled.streamSegments(host, segments);
      this.streamSentAt.set(host, wall);
    }
  }

  /**
   * Lookahead for a device: per segment, its first change within STREAM_LOOKAHEAD_MS
   * of the song time it is sent (a region starting, or ending into off), and how
   * long after the current state that change is due.
   */
  private upcoming(device: WledDevice): Map<number, StreamSegment["next"]> {
    const next = new Map<number, StreamSegment["next"]>();
    const at = this.sentAt(device);
    const horizon = at + STREAM_LOOKAHEAD_MS;
    // shortcut: no lookahead across the loop's end (switches there come as they did before)
    if (this.playLoop && horizon >= this.playLoop.endMs) return next;
    const times = new Set<number>();
    for (const region of this.regions) {
      if (region.startMs > horizon) break;
      if (region.hidden) continue;
      if (region.startMs > at) times.add(region.startMs);
      if (region.endMs > at && region.endMs <= horizon) times.add(region.endMs);
    }
    let before = this.ownersOn(device, at);
    for (const t of [...times].sort((a, b) => a - b)) {
      const after = this.ownersOn(device, t);
      for (const segId of new Set([...before.keys(), ...after.keys()])) {
        const was = before.get(segId);
        const now = after.get(segId);
        if (next.has(segId) || was === now) continue;
        if (now)
          next.set(segId, { inMs: t - at, state: this.streamedSegment(now, device, segId, t) });
        else if (device.idle === "off") next.set(segId, { inMs: t - at, state: { segId } });
      }
      before = after;
    }
    return next;
  }

  /** Owner region per segment of a device at song time `t` (regions on air only, nothing sent ahead). */
  private ownersOn(device: WledDevice, t: number): Map<number, Region> {
    const owners = new Map<number, Region>();
    for (const region of this.regions) {
      if (region.startMs > t) break;
      if (region.hidden || t >= region.endMs) continue;
      for (const segId of this.segmentsOf(region, device)) owners.set(segId, region);
    }
    return owners;
  }

  /**
   * A region's state on WLED segment `segId` as the device should show it at song
   * time `at` (default: when the packet arrives).
   */
  private streamedSegment(
    region: Region,
    device: WledDevice,
    segId: number,
    at = this.sentAt(device)
  ): StreamSegment {
    const early = this.isEarly(region, at);
    // before the loop's end: as the region is at the loop's start
    const from = early && at >= region.startMs ? this.playLoop!.startMs : at;
    const tRel = Math.max(0, from - region.startMs);
    const effect = this.effectFor(device, this.effectNow(region, tRel));
    const place = (segment: StreamSegment) =>
      onStrip(
        segment,
        region.spread,
        this.placeOf(device, segId, region.stripGroup) ?? { flip: false },
        device.variation ?? undefined
      );
    const multiply = layerBlendMode(region) === MULTIPLY_BLEND_MODE || undefined;
    if (!effect.clock || !effect.period) return place({ segId, effect, multiply });
    const { position, periodMs, hold, mirrored } = regionClockAt(region, this.tempo, tRel);
    return place({
      segId,
      effect,
      clock: { periodMs, position },
      // sent ahead: the first frame, held until the region starts
      hold: hold || early || undefined,
      reverse: mirrored || undefined,
      multiply
    });
  }

  /** Whether a region sent at song time `at` is sent ahead: of its start, or of the loop's (ownersAt). */
  private isEarly(region: Region, at: number): boolean {
    const loop = this.playLoop;
    return (
      at < region.startMs ||
      (!!loop &&
        at >= region.endMs &&
        at + SWITCH_AHEAD_MS >= loop.endMs &&
        region.startMs < loop.startMs + SWITCH_AHEAD_MS)
    );
  }

  /** A region's effect at `tRel` ms into it, with its curves. */
  private effectNow(region: Region, tRel: number): WledEffect {
    return effectAt(region.effect, region.automation, tRel);
  }

  /**
   * Stream curve values of the regions on air: only what changed since the last
   * send, at most every AUTOMATION_INTERVAL_MS per segment.
   */
  private sendAutomation(owners: Map<string, Region>): void {
    if (!this.transport.isPlaying()) return;
    const wall = Date.now();
    for (const [key, region] of owners) {
      // the clock also follows a song whose tempo changes
      const retimed = this.tempo.length > 1 && !!region.effect.clock;
      if ((!region.automation && !retimed) || this.applied.get(key) !== region.id) continue;
      const last = this.automationSent.get(key);
      if (last && Math.abs(wall - last.at) < AUTOMATION_INTERVAL_MS) continue;
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId);
      if (!device || this.wled.canStream(device.host)) continue;
      const now = this.sentAt(device);
      const own = this.effectNow(region, now - region.startMs);
      // a running clock follows its period and direction curves (phase-continuously);
      // the direction's sign mirrors the segment
      const clock =
        own.clock && own.period && (region.automation?.period || region.automation?.dir || retimed)
          ? regionClockAt(region, this.tempo, now - region.startMs)
          : undefined;
      const periodMs = clock?.periodMs;
      // colors and direction as this strip varies them
      const placed = onStrip(
        { segId, effect: own, reverse: clock?.mirrored },
        undefined,
        this.placeOf(device, segId, region.stripGroup) ?? { flip: false },
        device.variation ?? undefined
      );
      const e = placed.effect!;
      const fields = { sx: e.sx, ix: e.ix, c1: e.c1, c2: e.c2, c3: e.c3, bri: e.bri, col: e.col };
      const sent = clock ? { ...fields, rev: !!placed.reverse } : fields;
      const values = JSON.stringify([sent, periodMs?.toFixed(2)]);
      if (last?.values === values) continue;
      this.wled.updateSegment(device, segId, sent, periodMs);
      this.automationSent.set(key, { values, at: wall });
    }
  }

  /**
   * Quitting: what the show lit goes off instead of looping on the strip, and the
   * devices confirmed it before the app ends (the device's stream failsafe catches
   * what this misses, e.g. a crash). Runs before the services shut down.
   */
  async shutdown(): Promise<void> {
    this.asleep = true;
    this.stopLoop();
    const perHost = new Map<string, number[]>();
    for (const key of this.litKeys()) {
      const [deviceId, segId] = this.splitKey(key);
      const device = this.devices.get(deviceId);
      if (device) perHost.set(device.host, [...(perHost.get(device.host) ?? []), segId]);
    }
    this.applied = new Map();
    this.dropPreview();
    this.kept.clear();
    await Promise.all([...perHost].map(([host, ids]) => this.wled.segmentsOffNow(host, ids)));
  }

  /** Awake again after shutdown() for the computer's sleep: a song still playing lights the strips. */
  wake(): void {
    this.asleep = false;
    if (!this.transport.isPlaying()) return;
    this.resync();
    this.startLoop();
  }

  onModuleDestroy(): void {
    this.stopLoop();
    this.syncingNames = null; // ends the walk before the database closes
    if (this.stillTimer) clearTimeout(this.stillTimer);
  }
}
