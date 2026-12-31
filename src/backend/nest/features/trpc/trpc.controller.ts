import { Injectable } from "@nestjs/common";
import { initTRPC, TRPCError } from "@trpc/server";
import type { DecorateRouterRecord } from "@trpc/server/unstable-core-do-not-import";
import z from "zod";
import { AppConfigService } from "../app-config/app-config.service";
import { FoldersSchema } from "../app-config/folders";
import { BackupService } from "../backup/backup.service";
import { dependenciesStatus } from "../dependencies/dependencies";
import { openFirmwareFolder, openStemMixerKit } from "../dependencies/stemmixer";
import { DeckMixService } from "../led/deck-mix.service";
import { DeckReaderService } from "../led/deck-reader.service";
import { LedService } from "../led/led.service";
import { ShowAutoGenService, showGenScript } from "../led/show-auto-gen.service";
import { TimelineRepository } from "../led/timeline.repository";
import { NasSyncInputSchema, NasSyncService } from "../nas-sync/nas-sync.service";
import { PLUGIN_IDS, PLUGINS, pluginEnabled, setPlugin } from "../plugins/plugins";
import {
  ExampleRegionSchema,
  RegionInputSchema,
  SongSettingsSchema,
  WledDeviceInputSchema,
  StageObjectSchema,
  StageSchema,
  StripGroupSchema
} from "../led/led.schemas";
import { VersionPickSchema } from "../led/version-picks";
import { SavedLooksSchema } from "../led/look-library";
import { isComplete, patternsIn, readPatterns } from "../song-analysis/song-patterns";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { DjmdContentSchema, SongsListSchema } from "../rekordbox-db/table.types";
import { SetRepository } from "../set-builder/set.repository";
import { SetBuilderService } from "../set-builder/set-builder.service";
import { RekordboxSyncService } from "../set-builder/rekordbox-sync.service";
import {
  NavidromeServerInputSchema,
  NavidromeSyncService
} from "../set-builder/navidrome-sync.service";
import {
  SongRequestService,
  SongRequestSettingsSchema
} from "../song-request/song-request.service";
import { WavToFlacService } from "../wav-to-flac/wav-to-flac.service";

@Injectable()
export class TrpcControllerService {
  /** Counts the songs opened: one whose files took longer than the next one's comes too late. */
  private songLoads = 0;

  constructor(
    private rekordboxDBService: RekordboxDBService,
    private ledService: LedService,
    private deckReader: DeckReaderService,
    private deckMix: DeckMixService,
    private setBuilder: SetBuilderService,
    private sets: SetRepository,
    private rekordboxSync: RekordboxSyncService,
    private navidromeSync: NavidromeSyncService,
    private songRequests: SongRequestService,
    private appConfig: AppConfigService,
    private backup: BackupService,
    private nasSync: NasSyncService,
    private wavToFlac: WavToFlacService,
    private store: TimelineRepository,
    private showAutoGen: ShowAutoGenService
  ) {}

  /** A set change: the rekordbox and Navidrome playlists follow it. */
  private synced<T>(result: T): T {
    this.rekordboxSync.request();
    this.navidromeSync.request();
    return result;
  }

  /** The plugins as Settings shows them. */
  private pluginList() {
    return PLUGINS.map((p) => ({
      ...p,
      enabled: pluginEnabled(this.store, p.id),
      /** What it lacks to work on this computer, null when nothing. */
      missing:
        p.id === "show-generator" && !showGenScript()
          ? "Not possible on this computer: it needs LEDroom's project folder with the generator set up (tools/show-gen)."
          : null
    }));
  }

  trpc = initTRPC.create();
  procedure = this.trpc.procedure;
  router = this.trpc.router;
  mergeRouters = this.trpc.mergeRouters;

  // NOTE: the IPC bridge resolves procedures with a FLAT `caller[name]` lookup
  // (see src/backend/index.ts), so procedures must stay flat — no sub-routers.
  appRouter = this.trpc.router({
    // --- Setup: the folders each tab needs (setup cards, Settings) and the welcome screen ---
    appConfigStatus: this.trpc.procedure.query(() => this.appConfig.status()),
    appConfigSave: this.trpc.procedure
      .input(FoldersSchema)
      .mutation(({ input }) => this.appConfig.save(input)),
    appWelcomeSeen: this.trpc.procedure.mutation(() => this.appConfig.welcomeSeen()),
    pickFolder: this.trpc.procedure
      .input(z.object({ defaultPath: z.string().max(500).optional() }))
      .mutation(({ input }) => this.appConfig.pickFolder(input.defaultPath)),
    // --- Backups of LEDroom's own data (Settings) ---
    backupStatus: this.trpc.procedure.query(() => this.backup.status()),
    backupNow: this.trpc.procedure.mutation(() => this.backup.create()),
    restoreBackup: this.trpc.procedure
      .input(z.object({ name: z.string().max(40), sets: z.boolean() }))
      .mutation(({ input }) => this.backup.restore(input.name, input.sets)),
    // --- Sync with the DJ's other computers through their NAS (Settings) ---
    nasSyncStatus: this.trpc.procedure.query(() => this.nasSync.status()),
    nasSyncConnect: this.trpc.procedure
      .input(NasSyncInputSchema)
      .mutation(({ input }) => this.nasSync.connect(input)),
    nasSyncRekordbox: this.trpc.procedure
      .input(z.object({ role: z.enum(["lead", "follow", "both"]).nullable() }))
      .mutation(({ input }) => this.nasSync.setRekordbox(input.role)),
    nasSyncNow: this.trpc.procedure.mutation(() => this.nasSync.syncNow()),
    nasSyncResolve: this.trpc.procedure
      .input(z.object({ songId: z.string(), keep: z.enum(["mine", "theirs"]) }))
      .mutation(({ input }) => this.nasSync.resolve(input.songId, input.keep)),
    nasSyncDisconnect: this.trpc.procedure.mutation(() => this.nasSync.disconnect()),
    // --- Plugins (Settings) ---
    plugins: this.trpc.procedure.query(() => this.pluginList()),
    setPlugin: this.trpc.procedure
      .input(z.object({ id: z.enum(PLUGIN_IDS), enabled: z.boolean() }))
      .mutation(async ({ input }) => {
        setPlugin(this.store, input.id, input.enabled);
        if (input.id === "navidrome") this.navidromeSync.request(true); // syncs, or stops
        // a failed read is logged there, and tried again when the Set Builder opens
        if (input.id === "set-phases") await this.setBuilder.refresh().catch(() => undefined);
        return this.pluginList();
      }),
    // --- WAV songs to FLAC (plugin) ---
    wavSongs: this.trpc.procedure.query(() => this.wavToFlac.list()),
    pickWavs: this.trpc.procedure.mutation(() => this.wavToFlac.pick()),
    convertWavs: this.trpc.procedure
      .input(
        z.object({
          paths: z
            .array(
              z
                .string()
                .max(1000)
                .regex(/\.wav$/i)
            )
            .min(1)
            .max(1000)
        })
      )
      .mutation(async ({ input }) => {
        const results = await this.wavToFlac.convert(input.paths);
        // the Set Builder and Navidrome know the songs by file; a failed read is logged there
        await this.setBuilder.refresh().catch(() => undefined);
        return results;
      }),
    // --- Dependencies: tools and StemMixer the user installs by hand (Settings, Song Requests) ---
    dependenciesStatus: this.trpc.procedure.query(() => dependenciesStatus()),
    openFirmwareFolder: this.trpc.procedure.mutation(() => openFirmwareFolder()),
    openStemMixerKit: this.trpc.procedure.mutation(() => openStemMixerKit()),
    getSong: this.trpc.procedure
      .input(DjmdContentSchema.pick({ ID: true }))
      .query(({ input }) => this.rekordboxDBService.getSongDetails(input.ID)),
    getSongsList: this.trpc.procedure
      .output(SongsListSchema)
      .query(() => this.rekordboxDBService.getSongsList()),
    /** rekordbox playlists (track ids in order), for picking a song from one. */
    getPlaylists: this.trpc.procedure.query(() => this.rekordboxDBService.getPlaylists()),
    /** Songs with the regions the DJ made (training data, show-log.ts). */
    showExamples: this.trpc.procedure.query(() => this.ledService.getShowExamples()),
    saveShowExample: this.trpc.procedure
      .input(
        z.object({
          songId: z.string(),
          title: z.string(),
          regions: z.array(ExampleRegionSchema),
          generated: z.object({ at: z.string(), regions: z.array(ExampleRegionSchema) }).optional()
        })
      )
      .mutation(({ input }) => this.ledService.saveShowExample(input)),
    /** The show generator's version of a song (tools/show-gen), for the show log's correction pairs. */
    generatedShow: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.ledService.getGeneratedShow(input.songId)),
    showDoubts: this.trpc.procedure.query(() => this.ledService.getShowDoubts()),
    noShowReason: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.showAutoGen.noShowReason(input.songId)),
    /** What plays during a region (voice, melody, bass...), for curves from the music. */
    musicPatterns: this.trpc.procedure
      .input(z.object({ songId: z.string(), startMs: z.number().min(0), endMs: z.number().min(0) }))
      .query(({ input }) => {
        const stored = readPatterns(input.songId);
        return {
          patterns: stored ? patternsIn(stored, input.startMs, input.endMs) : [],
          complete: isComplete(stored),
          analysis: this.showAutoGen.analysisState(input.songId)
        };
      }),
    analyseSong: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .mutation(({ input }) => this.showAutoGen.analyse(input.songId)),
    /** Another show for the song, keeping what the DJ made of this one (`marked`: all but the parts marked as off). */
    anotherShow: this.trpc.procedure
      .input(z.object({ songId: z.string(), marked: z.boolean().optional() }))
      .mutation(({ input }) =>
        this.showAutoGen.again(input.songId, input.marked ? "marked" : "again")
      ),
    /** The full show on the arrangement the DJ approved. */
    showFromArrangement: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .mutation(({ input }) => this.showAutoGen.again(input.songId, "arranged")),
    /** Moments the DJ marked as feeling off (M while a show plays), for fixing the generator. */
    ledOffMarks: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.ledService.getOffMarks(input.songId)),
    ledAddOffMark: this.trpc.procedure
      .input(z.object({ songId: z.string(), ms: z.number().min(0) }))
      .mutation(({ input }) => this.ledService.addOffMark(input.songId, input.ms)),
    ledClearOffMarks: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .mutation(({ input }) => this.ledService.clearOffMarks(input.songId)),
    /** What the DJ picked among versions of a show's parts, of every song: their taste. */
    ledVersionPicks: this.trpc.procedure.query(() => this.ledService.getVersionPicks()),
    ledSaveVersionPicks: this.trpc.procedure
      .input(z.object({ songId: z.string(), picks: z.array(VersionPickSchema) }))
      .mutation(({ input }) => this.ledService.saveVersionPicks(input.songId, input.picks)),

    // --- LED transport control (renderer audio is the source of truth) ---
    ledLoadSong: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .mutation(async ({ input }) => {
        const load = ++this.songLoads;
        const song = await this.rekordboxDBService.getSongDetails(input.songId);
        if (load !== this.songLoads) return this.ledService.getState();
        this.ledService.loadSong(input.songId, {
          ...song.beatGrid,
          encoderDelayMs: song.encoderDelayMs
        });
        return this.ledService.getState();
      }),
    ledPlay: this.trpc.procedure
      .input(z.object({ fromMs: z.number().optional() }).optional())
      .mutation(({ input }) => {
        // in DJ mode the strips follow rekordbox; the in-app player only plays audio
        if (!this.deckMix.isEnabled()) this.ledService.play(input?.fromMs);
        return this.ledService.getState();
      }),
    ledPause: this.trpc.procedure.input(z.object({ hold: z.boolean() })).mutation(({ input }) => {
      // in DJ mode the strips follow rekordbox
      this.ledService.pause(input.hold && !this.deckMix.isEnabled());
      return this.ledService.getState();
    }),
    ledStop: this.trpc.procedure.mutation(() => {
      this.ledService.stop();
      return this.ledService.getState();
    }),
    ledSeek: this.trpc.procedure.input(z.object({ timeMs: z.number() })).mutation(({ input }) => {
      this.ledService.seek(input.timeMs);
      return this.ledService.getState();
    }),
    ledSync: this.trpc.procedure.input(z.object({ timeMs: z.number() })).mutation(({ input }) => {
      this.ledService.sync(input.timeMs);
    }),
    ledSetLoop: this.trpc.procedure
      .input(z.object({ range: z.object({ startMs: z.number(), endMs: z.number() }).nullable() }))
      .mutation(({ input }) => this.ledService.setLoop(input.range)),
    ledState: this.trpc.procedure.query(() => this.ledService.getState()),

    // --- timeline (regions/effects) ---
    /** A song's own settings: its palette, its review. */
    songSettings: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.ledService.getSongSettings(input.songId)),
    listSongSettings: this.trpc.procedure.query(() => this.ledService.listSongSettings()),
    updateSongSettings: this.trpc.procedure
      .input(SongSettingsSchema)
      .mutation(({ input }) => this.ledService.updateSongSettings(input)),
    /** The effect bank: looks saved from regions, to put on others (look-library.ts). */
    looks: this.trpc.procedure.query(() => this.ledService.getLooks()),
    saveLooks: this.trpc.procedure
      .input(SavedLooksSchema)
      .mutation(({ input }) => this.ledService.saveLooks(input)),
    /** How many regions each song has (songs without a show are left out). */
    ledRegionCounts: this.trpc.procedure.query(() => this.ledService.countRegionsBySong()),
    ledListRegions: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.ledService.listRegions(input.songId)),
    ledUpsertRegion: this.trpc.procedure
      .input(RegionInputSchema)
      .mutation(({ input }) => this.ledService.upsertRegion(input)),
    /** One edit of the timeline: saved whole, or not at all. */
    ledSaveRegions: this.trpc.procedure
      .input(z.object({ regions: z.array(RegionInputSchema), deleteIds: z.array(z.string()) }))
      .mutation(({ input }) => {
        this.ledService.saveRegions(input.regions, input.deleteIds);
      }),

    // --- WLED devices ---
    wledListDevices: this.trpc.procedure.query(() => this.ledService.listDevices()),
    wledDiscover: this.trpc.procedure.query(() => this.ledService.discoverDevices()),
    wledMeasuredDelays: this.trpc.procedure.query(() => this.ledService.measuredDelays()),
    wledHealth: this.trpc.procedure.query(() => this.ledService.deviceHealth()),
    wledUpsertDevice: this.trpc.procedure
      .input(WledDeviceInputSchema)
      .mutation(({ input }) => this.ledService.upsertDevice(input)),
    wledDeleteDevice: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .mutation(({ input }) => {
        this.ledService.deleteDevice(input.id);
      }),
    wledOrderDevices: this.trpc.procedure
      .input(z.object({ ids: z.array(z.string()) }))
      .mutation(({ input }) => {
        this.ledService.orderDevices(input.ids);
      }),
    // --- stages: the app plays on the active stage's strips ---
    stageList: this.trpc.procedure.query(() => this.ledService.listStages()),
    stageSelect: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .mutation(({ input }) => this.ledService.selectStage(input.id)),
    stageCreate: this.trpc.procedure
      .input(z.object({ name: StageSchema.shape.name }))
      .mutation(({ input }) => this.ledService.createStage(input.name)),
    stageRename: this.trpc.procedure
      .input(z.object({ id: z.string(), name: StageSchema.shape.name }))
      .mutation(({ input }) => this.ledService.renameStage(input.id, input.name)),
    stageDelete: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .mutation(({ input }) => this.ledService.deleteStage(input.id)),
    stageObjects: this.trpc.procedure.query(() => this.ledService.getStageObjects()),
    stageSaveObjects: this.trpc.procedure
      .input(z.object({ objects: z.array(StageObjectSchema) }))
      .mutation(({ input }) => this.ledService.saveStageObjects(input.objects)),
    stripGroups: this.trpc.procedure.query(() => this.ledService.getStripGroups()),
    stageSaveGroups: this.trpc.procedure
      .input(
        z.object({
          groups: z.array(StripGroupSchema),
          objects: z.array(StageObjectSchema),
          strips: z.record(z.string(), z.array(z.string()))
        })
      )
      .mutation(({ input }) =>
        this.ledService.saveStripGroups(input.groups, input.objects, input.strips)
      ),
    wledGetCatalog: this.trpc.procedure
      .input(z.object({ deviceId: z.string(), refresh: z.boolean().optional() }))
      .query(({ input }) => this.ledService.getCatalog(input.deviceId, input.refresh)),
    wledEndPreview: this.trpc.procedure.mutation(() => {
      this.ledService.endPreview();
    }),
    /** Paused: the strips hold the song's frame at `timeMs`, every layer on air then. */
    ledPreviewAt: this.trpc.procedure
      .input(z.object({ timeMs: z.number() }))
      .mutation(({ input }) => {
        if (this.deckMix.isEnabled()) return; // the strips follow rekordbox
        this.ledService.previewAt(input.timeMs);
      }),
    ledSetEnabled: this.trpc.procedure
      .input(z.object({ enabled: z.boolean() }))
      .mutation(({ input }) => {
        this.ledService.setEnabled(input.enabled);
      }),
    // --- DJ mode: the strips follow both rekordbox decks ---
    djState: this.trpc.procedure.query(() => ({
      enabled: this.deckMix.isEnabled(),
      connected: this.deckReader.isConnected(),
      decks: this.deckReader.getDecks().map((d, i) =>
        d
          ? {
              songId: d.songId,
              timeMs: this.deckReader.deckTimeMs(i) ?? d.timeMs,
              bpm: d.bpm,
              playing: d.playing,
              fader: d.fader,
              cfx: d.cfx
            }
          : null
      )
    })),
    djSetEnabled: this.trpc.procedure
      .input(z.object({ enabled: z.boolean() }))
      .mutation(({ input }) => {
        // the in-app player's show and DJ mode would fight over the same segments
        if (input.enabled) this.ledService.stop();
        this.deckMix.setEnabled(input.enabled);
        return input.enabled;
      }),
    // --- Set builder: DJ sets from the rekordbox collection ---
    setsLibrary: this.trpc.procedure.query(() => this.setBuilder.getLibrary()),
    setsRefreshLibrary: this.trpc.procedure.mutation(() => this.setBuilder.refresh()),
    setsHotCues: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .query(({ input }) => this.rekordboxDBService.getHotCues(input.id)),
    setsWaveform: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .query(({ input }) => this.rekordboxDBService.getPreviewWaveform(input.id)),
    setsList: this.trpc.procedure.query(() => this.sets.list()),
    /** The rekordbox playlist sync: state for the button. */
    setsSyncStatus: this.trpc.procedure.query(() => this.rekordboxSync.getStatus()),
    /** Syncs now (backing up master.db first), or as soon as rekordbox quits. */
    setsSyncNow: this.trpc.procedure.mutation(() => this.rekordboxSync.request(true)),
    /** Another rekordbox library was picked: whose tracks count, the sets' or its playlists'. */
    setsSyncAnswer: this.trpc.procedure
      .input(z.object({ wins: z.enum(["sets", "library"]) }))
      .mutation(({ input }) => this.rekordboxSync.answer(input.wins)),
    /** The Navidrome playlist sync: servers (no passwords; saving syncs) and state. */
    navidromeServers: this.trpc.procedure.query(() => this.navidromeSync.listServers()),
    navidromeSaveServers: this.trpc.procedure
      .input(z.object({ servers: z.array(NavidromeServerInputSchema).max(20) }))
      .mutation(({ input }) => this.navidromeSync.saveServers(input.servers)),
    navidromeSyncStatus: this.trpc.procedure.query(() => this.navidromeSync.getStatus()),
    setsGet: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .query(({ input }) => this.sets.get(input.id)),
    setsCreate: this.trpc.procedure
      .input(z.object({ name: z.string().trim().min(1).max(100) }))
      .mutation(({ input }) => this.synced(this.sets.create(input.name))),
    setsRename: this.trpc.procedure
      .input(z.object({ id: z.string(), name: z.string().trim().min(1).max(100) }))
      .mutation(({ input }) => this.synced(this.sets.rename(input.id, input.name))),
    setsDuplicate: this.trpc.procedure
      .input(z.object({ id: z.string(), name: z.string().trim().min(1).max(100) }))
      .mutation(({ input }) => {
        const copy = this.sets.duplicate(input.id, input.name);
        if (!copy) throw new TRPCError({ code: "NOT_FOUND", message: "The set no longer exists" });
        return this.synced(copy);
      }),
    setsDelete: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .mutation(({ input }) => this.synced(this.sets.delete(input.id))),
    setsSaveTracks: this.trpc.procedure
      .input(z.object({ id: z.string(), trackIds: z.array(z.string()).max(10_000) }))
      .mutation(({ input }) => this.synced(this.sets.saveTracks(input.id, input.trackIds))),
    wledSetLiveDevices: this.trpc.procedure
      .input(z.object({ deviceIds: z.array(z.string()) }))
      .mutation(({ input }) => {
        this.ledService.setLiveDevices(input.deviceIds);
      }),
    // --- Song requests: guests send links from a QR code, downloads land in a folder ---
    songRequestStatus: this.trpc.procedure.query(() => this.songRequests.status()),
    songRequestList: this.trpc.procedure.query(() => this.songRequests.list()),
    /** QR code of the guest page (public address, or the WiFi address `ip`); null while stopped. */
    songRequestQr: this.trpc.procedure
      .input(z.object({ ip: z.string().max(64).nullable() }))
      .query(({ input }) => this.songRequests.qr(input.ip)),
    songRequestStart: this.trpc.procedure.mutation(() => this.songRequests.start()),
    songRequestStop: this.trpc.procedure.mutation(() => this.songRequests.stop()),
    songRequestSaveSettings: this.trpc.procedure
      .input(z.object({ settings: SongRequestSettingsSchema }))
      .mutation(({ input }) => this.songRequests.saveSettings(input.settings)),
    songRequestHide: this.trpc.procedure
      .input(z.object({ id: z.number().int() }))
      .mutation(({ input }) => this.songRequests.hide(input.id)),
    songRequestRetry: this.trpc.procedure
      .input(z.object({ id: z.number().int() }))
      .mutation(({ input }) => this.songRequests.retry(input.id)),
    /** New QR key: old QR codes, shared links and guest cookies stop working. */
    songRequestRotateKey: this.trpc.procedure.mutation(() => this.songRequests.rotateKey()),
    songRequestSeen: this.trpc.procedure.mutation(() => this.songRequests.seen()),
    songRequestSetPaused: this.trpc.procedure
      .input(z.object({ paused: z.boolean() }))
      .mutation(({ input }) => this.songRequests.setPaused(input.paused)),
    songRequestOpenFolder: this.trpc.procedure.mutation(() => this.songRequests.openFolder()),
    songRequestUpdateYtdlp: this.trpc.procedure.mutation(() => this.songRequests.updateYtdlp())
  });
  caller: DecorateRouterRecord<TrpcControllerService["appRouter"]["_def"]["record"]> =
    this.trpc.createCallerFactory(this.appRouter)({});
}
