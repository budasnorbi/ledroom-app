import { Injectable } from "@nestjs/common";
import { initTRPC, TRPCError } from "@trpc/server";
import type { DecorateRouterRecord } from "@trpc/server/unstable-core-do-not-import";
import z from "zod";
import { DeckMixService } from "../led/deck-mix.service";
import { DeckReaderService } from "../led/deck-reader.service";
import { LedService } from "../led/led.service";
import {
  AutomationSchema,
  ExampleRegionSchema,
  SectionKindSchema,
  RegionInputSchema,
  SongSettingsSchema,
  WledDeviceInputSchema,
  StageObjectSchema,
  StageSchema,
  WledEffectSchema
} from "../led/led.schemas";
import { SavedLooksSchema } from "../led/look-library";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { DjmdContentSchema, SongsListSchema } from "../rekordbox-db/table.types";
import { SetRepository } from "../set-builder/set.repository";
import { SetBuilderService } from "../set-builder/set-builder.service";
import { RekordboxSyncService } from "../set-builder/rekordbox-sync.service";
import {
  NavidromeServerInputSchema,
  NavidromeSyncService
} from "../set-builder/navidrome-sync.service";
import { TargetCurveSchema } from "../set-builder/set-builder.schemas";
import { SongAnalysisService } from "../song-analysis/song-analysis.service";
import { AUDIO_SIGNALS, EnvelopeFileSchema, encodeLane } from "../led/audio-signals";
import { SongAudioService } from "../song-analysis/song-audio.service";
import { SongMarksSchema, SongMarksService } from "../song-analysis/song-marks.service";
import { SongStemsService } from "../song-analysis/song-stems.service";
import {
  SongRequestService,
  SongRequestSettingsSchema
} from "../song-request/song-request.service";

@Injectable()
export class TrpcControllerService {
  constructor(
    private rekordboxDBService: RekordboxDBService,
    private ledService: LedService,
    private deckReader: DeckReaderService,
    private deckMix: DeckMixService,
    private songAnalysis: SongAnalysisService,
    private songStems: SongStemsService,
    private songMarks: SongMarksService,
    private songAudio: SongAudioService,
    private setBuilder: SetBuilderService,
    private sets: SetRepository,
    private rekordboxSync: RekordboxSyncService,
    private navidromeSync: NavidromeSyncService,
    private songRequests: SongRequestService
  ) {}

  /** A set change: the rekordbox and Navidrome playlists follow it. */
  private synced<T>(result: T): T {
    this.rekordboxSync.request();
    this.navidromeSync.request();
    return result;
  }

  trpc = initTRPC.create();
  procedure = this.trpc.procedure;
  router = this.trpc.router;
  mergeRouters = this.trpc.mergeRouters;

  // NOTE: the IPC bridge resolves procedures with a FLAT `caller[name]` lookup
  // (see src/backend/index.ts), so procedures must stay flat — no sub-routers.
  appRouter = this.trpc.router({
    getSong: this.trpc.procedure
      .input(DjmdContentSchema.pick({ ID: true }))
      .query(({ input }) => this.rekordboxDBService.getSongDetails(input.ID)),
    getSongsList: this.trpc.procedure
      .output(SongsListSchema)
      .query(() => this.rekordboxDBService.getSongsList()),
    /** rekordbox playlists (track ids in order), for picking a song from one. */
    getPlaylists: this.trpc.procedure.query(() => this.rekordboxDBService.getPlaylists()),
    /** The song's character from the AudioMuse-AI export (null: no export or no match). */
    songAnalysis: this.trpc.procedure
      .input(z.object({ title: z.string(), lengthS: z.number() }))
      .query(({ input }) => this.songAnalysis.find(input.title, input.lengthS)),
    /** Songs with the regions the DJ made (training data, show-log.ts). */
    showExamples: this.trpc.procedure.query(() => this.ledService.getShowExamples()),
    saveShowExample: this.trpc.procedure
      .input(
        z.object({ songId: z.string(), title: z.string(), regions: z.array(ExampleRegionSchema) })
      )
      .mutation(({ input }) => this.ledService.saveShowExample(input)),
    /** The song's stem envelopes (Demucs, see tools/stems), or null when not split. */
    songStems: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.songStems.find(input.songId)),
    /**
     * The song's audio signals (audio-signals.ts SongAudio, each lane base64), and
     * whether its mix bands were computed (else the renderer computes and saves them).
     */
    songAudio: this.trpc.procedure.input(z.object({ songId: z.string() })).query(({ input }) => {
      const signals = this.songAudio.signals(input.songId);
      const lanes: Record<string, string> = {};
      for (const signal of AUDIO_SIGNALS) {
        const lane = signals[signal];
        if (lane) lanes[signal] = encodeLane(lane);
      }
      return { lanes, mix: !!this.songAudio.findMix(input.songId) };
    }),
    saveSongMixBands: this.trpc.procedure
      .input(z.object({ songId: z.string(), bands: EnvelopeFileSchema }))
      .mutation(({ input }) => this.songAudio.saveMix(input.songId, input.bands)),
    /** The song's sections marked by hand (reference for the detection), or null. */
    songMarks: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.songMarks.find(input.songId)),
    saveSongMarks: this.trpc.procedure
      .input(SongMarksSchema)
      .mutation(({ input }) => this.songMarks.save(input)),

    // --- LED transport control (renderer audio is the source of truth) ---
    ledLoadSong: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .mutation(async ({ input }) => {
        const song = await this.rekordboxDBService.getSongDetails(input.songId);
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
    ledPause: this.trpc.procedure.mutation(() => {
      this.ledService.pause();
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
    ledReplaceSongRegions: this.trpc.procedure
      .input(z.object({ songId: z.string(), regions: z.array(RegionInputSchema) }))
      .mutation(({ input }) => this.ledService.replaceSongRegions(input.songId, input.regions)),
    /** What the app learned from the user's edits (training data, like the show log). */
    editStats: this.trpc.procedure.query(() => this.ledService.getEditStats()),
    recordEdits: this.trpc.procedure
      .input(
        z.array(
          z.object({
            kind: SectionKindSchema,
            as: z.enum(["kept", "replaced", "chosen"]),
            effect: z.string()
          })
        )
      )
      .mutation(({ input }) => this.ledService.recordEdits(input)),
    resetEditStats: this.trpc.procedure.mutation(() => this.ledService.resetEditStats()),
    ledListRegions: this.trpc.procedure
      .input(z.object({ songId: z.string() }))
      .query(({ input }) => this.ledService.listRegions(input.songId)),
    ledUpsertRegion: this.trpc.procedure
      .input(RegionInputSchema)
      .mutation(({ input }) => this.ledService.upsertRegion(input)),
    ledDeleteRegion: this.trpc.procedure
      .input(z.object({ id: z.string() }))
      .mutation(({ input }) => {
        this.ledService.deleteRegion(input.id);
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
    wledGetCatalog: this.trpc.procedure
      .input(z.object({ deviceId: z.string(), refresh: z.boolean().optional() }))
      .query(({ input }) => this.ledService.getCatalog(input.deviceId, input.refresh)),
    wledPreview: this.trpc.procedure
      .input(
        z.object({
          deviceId: z.string(),
          segId: z.number().int().min(0),
          effect: WledEffectSchema,
          anchor: z
            .object({
              regionStartMs: z.number(),
              atMs: z.number(),
              notes: z.array(z.number()).optional()
            })
            .optional(),
          automation: AutomationSchema.optional(),
          allStrips: z.boolean().optional(),
          layer: z.number().int().min(0).optional(),
          allSegments: z.boolean().optional()
        })
      )
      .mutation(({ input }) => {
        // in DJ mode the strips follow rekordbox; editing must not show previews on them
        if (this.deckMix.isEnabled()) return;
        this.ledService.preview(
          input.deviceId,
          input.segId,
          input.effect,
          input.anchor,
          input.automation,
          input.allStrips,
          input.layer,
          input.allSegments
        );
      }),
    wledEndPreview: this.trpc.procedure.mutation(() => {
      this.ledService.endPreview();
    }),
    wledGetOutput: this.trpc.procedure.query(() => this.ledService.isOutputEnabled()),
    ledSetEnabled: this.trpc.procedure
      .input(z.object({ enabled: z.boolean() }))
      .mutation(({ input }) => {
        this.ledService.setEnabled(input.enabled);
      }),
    wledSetOutput: this.trpc.procedure
      .input(z.object({ enabled: z.boolean() }))
      .mutation(({ input }) => {
        this.ledService.setOutputEnabled(input.enabled);
        return input.enabled;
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
              cfx: this.deckMix.cfxOf(i, d)
            }
          : null
      )
    })),
    /** A test CFX value for a deck (null: back to its knob), until the knob is read from rekordbox. */
    djSetCfxTest: this.trpc.procedure
      .input(
        z.object({
          deck: z.number().int().min(0).max(1),
          value: z.number().min(-1).max(1).nullable()
        })
      )
      .mutation(({ input }) => this.deckMix.setCfxTest(input.deck, input.value)),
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
      .input(z.object({ id: z.string(), trackIds: z.array(z.string()).max(1000) }))
      .mutation(({ input }) => this.synced(this.sets.saveTracks(input.id, input.trackIds))),
    setsSaveTarget: this.trpc.procedure
      .input(z.object({ id: z.string(), target: TargetCurveSchema }))
      .mutation(({ input }) => this.sets.saveTarget(input.id, input.target)),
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
