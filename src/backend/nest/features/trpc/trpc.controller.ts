import { Injectable } from "@nestjs/common";
import { initTRPC, TRPCError } from "@trpc/server";
import type { DecorateRouterRecord } from "@trpc/server/unstable-core-do-not-import";
import z from "zod";
import { DeckMixService } from "../led/deck-mix.service";
import { DeckReaderService } from "../led/deck-reader.service";
import { LedService } from "../led/led.service";
import {
  AutomationSchema,
  EffectTasteSchema,
  SectionKindSchema,
  RegionInputSchema,
  SongSettingsSchema,
  WledDeviceInputSchema,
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
import { ShowDirectorService } from "../show-director/show-director.service";
import { SongAnalysisService } from "../song-analysis/song-analysis.service";
import { AUDIO_SIGNALS, EnvelopeFileSchema, encodeLane } from "../led/audio-signals";
import { SongAudioService } from "../song-analysis/song-audio.service";
import { SongMarksSchema, SongMarksService } from "../song-analysis/song-marks.service";
import { SongStemsService } from "../song-analysis/song-stems.service";
import { SongRequestService } from "../song-request/song-request.service";
import { CollectorService } from "../remix-digest/collector/collector.service";
import {
  addSeedSchema,
  feedInputSchema,
  playlistMatchSchema,
  playlistUrlSchema,
  ratingSchema,
  removeSongSchema,
  settingsSchema as digestSettingsSchema
} from "../remix-digest/digest.schemas";
import { FeedbackService } from "../remix-digest/feed/feedback.service";
import { FollowingService } from "../remix-digest/following/following.service";
import { RankingService } from "../remix-digest/feed/ranking.service";
import { RemovedSongsService } from "../remix-digest/feed/removed-songs.service";
import { PlaylistService } from "../remix-digest/playlist/playlist.service";
import { HistoricService } from "../remix-digest/seeds/historic.service";
import { seedDto, SeedsService } from "../remix-digest/seeds/seeds.service";
import { SettingsService as DigestSettingsService } from "../remix-digest/settings/settings.service";
import { SongKeyService } from "../remix-digest/songkey/songkey.service";

/** Song request settings the Song Requests tab may save (song-request/server.ts). */
const SongRequestSettingsSchema = z
  .object({
    outDir: z.string().trim().min(1).max(500),
    guestPort: z.number().int().min(1024).max(65535),
    tunnel: z.enum(["tailscale", "none"]),
    publicUrl: z.union([z.literal(""), z.string().trim().url().startsWith("https://")]),
    guestHost: z.string().trim().max(100),
    maxDurationSec: z.number().int().min(60).max(7200),
    rateMax: z.number().int().min(1).max(1000),
    rateAttempts: z.number().int().min(1).max(1000),
    rateGlobal: z.number().int().min(1).max(10000),
    ratePreview: z.number().int().min(1).max(1000),
    ratePreviewGlobal: z.number().int().min(1).max(10000),
    maxQueued: z.number().int().min(1).max(1000),
    downloadTimeoutSec: z.number().int().min(30).max(3600),
    ytdlp: z.string().trim().min(1).max(500),
    rateLibrary: z.number().int().min(1).max(1000),
    alertOverlay: z.boolean()
  })
  .partial();

/** Effects of a device with the settings the show director may set (labels from fxdata). */
const EffectControlsSchema = z.record(
  z.string(),
  z.object({
    sliders: z.array(z.object({ key: z.enum(["ix", "c1", "c2", "c3"]), label: z.string() })),
    options: z.array(z.object({ key: z.enum(["o2", "o3"]), label: z.string() }))
  })
);

const PhraseKindSchema = z.enum(["intro", "calm", "build", "drop", "break", "outro"]);
const PlanParamSchema = z.enum(["ix", "c1", "c2", "c3"]);

/** A look of a region (effect, settings, curves) as the AI sees and answers it. */
const PlanLookSchema = z.object({
  effect: z.string(),
  params: z.partialRecord(PlanParamSchema, z.number()),
  options: z.partialRecord(z.enum(["o2", "o3"]), z.boolean()),
  curves: z.array(
    z.object({
      param: z.enum(["bri", "ix", "c1", "c2", "c3"]),
      points: z.array(z.object({ at: z.number(), v: z.number(), bend: z.number() }))
    })
  )
});

/** A region the DJ made, with the music under it (an example for the AI refine pass). */
const ExampleRegionSchema = z.object({
  kind: PhraseKindSchema,
  beats: z.number(),
  energy: z.number(),
  bass: z.number(),
  look: PlanLookSchema,
  speed: z.number()
});

@Injectable()
export class TrpcControllerService {
  constructor(
    private rekordboxDBService: RekordboxDBService,
    private ledService: LedService,
    private deckReader: DeckReaderService,
    private deckMix: DeckMixService,
    private songAnalysis: SongAnalysisService,
    private showDirector: ShowDirectorService,
    private songStems: SongStemsService,
    private songMarks: SongMarksService,
    private songAudio: SongAudioService,
    private setBuilder: SetBuilderService,
    private sets: SetRepository,
    private rekordboxSync: RekordboxSyncService,
    private navidromeSync: NavidromeSyncService,
    private songRequests: SongRequestService,
    // Remix Digest
    private digestCollector: CollectorService,
    private digestFeedback: FeedbackService,
    private digestFollowing: FollowingService,
    private digestHistoric: HistoricService,
    private digestPlaylist: PlaylistService,
    private digestRanking: RankingService,
    private digestRemoved: RemovedSongsService,
    private digestSeeds: SeedsService,
    private digestSettings: DigestSettingsService,
    private digestKeys: SongKeyService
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
    /** The song's character from the AudioMuse-AI export (null: no export or no match). */
    songAnalysis: this.trpc.procedure
      .input(z.object({ title: z.string(), lengthS: z.number() }))
      .query(({ input }) => this.songAnalysis.find(input.title, input.lengthS)),
    /** A new look (effect, settings, curves, speed) for one region from the local LLM. */
    enhanceRegion: this.trpc.procedure
      .input(
        z.object({
          title: z.string(),
          lengthS: z.number(),
          kind: z.enum(["calm", "build", "drop"]),
          bars: z.number(),
          energy: z.number(),
          bass: z.number(),
          partEnergy: z.array(z.number()),
          stems: z.record(z.string(), z.string()).optional(),
          current: z.string(),
          before: z.string().optional(),
          after: z.string().optional(),
          controls: EffectControlsSchema
        })
      )
      .mutation(({ input: { lengthS, ...input } }) =>
        this.showDirector.enhance({
          ...input,
          analysis: this.songAnalysis.find(input.title, lengthS)
        })
      ),
    /** AI refine, one call: new lengths and looks for some regions, in the DJ's style. */
    refineShow: this.trpc.procedure
      .input(
        z.object({
          title: z.string(),
          lengthS: z.number(),
          regions: z.array(
            z.object({
              index: z.number().int(),
              kind: PhraseKindSchema,
              startBeat: z.number().int(),
              beats: z.number().int(),
              energy: z.number(),
              bass: z.number(),
              stems: z.record(z.string(), z.string()).optional(),
              look: PlanLookSchema.nullable(),
              speed: z.number()
            })
          ),
          redo: z.array(z.number().int()),
          examples: z.array(ExampleRegionSchema),
          controls: EffectControlsSchema,
          favorites: z.array(z.string()).optional(),
          learned: z
            .partialRecord(
              SectionKindSchema,
              z.object({ liked: z.array(z.string()), disliked: z.array(z.string()) })
            )
            .optional()
        })
      )
      .mutation(({ input: { lengthS, ...input } }) =>
        this.showDirector.refine({
          ...input,
          analysis: this.songAnalysis.find(input.title, lengthS)
        })
      ),
    /** Songs whose regions the AI refine pass learns from. */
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
    /** Whether a local LLM is set up to direct generated shows. */
    showDirectorAvailable: this.trpc.procedure.query(() => this.showDirector.isAvailable()),
    /** Colors and section looks for a song from the local LLM (null: unavailable / bad answer). */
    directShow: this.trpc.procedure
      .input(
        z.object({
          title: z.string(),
          lengthS: z.number(),
          /** Effects the device has, with their sliders and checkboxes (labels from fxdata). */
          controls: EffectControlsSchema,
          coverColors: z.array(z.string()).optional(),
          favorites: z.array(z.string()).optional(),
          learned: z
            .partialRecord(
              SectionKindSchema,
              z.object({ liked: z.array(z.string()), disliked: z.array(z.string()) })
            )
            .optional(),
          note: z.string().optional(),
          sections: z.array(
            z.object({
              index: z.number().int(),
              kind: z.enum(["calm", "build", "drop"]),
              startBar: z.number(),
              bars: z.number(),
              energy: z.number(),
              bass: z.number(),
              breaks: z.number().int(),
              partEnergy: z.array(z.number()),
              stems: z.record(z.string(), z.string()).optional()
            })
          )
        })
      )
      .mutation(({ input }) =>
        this.showDirector.direct({
          title: input.title,
          sections: input.sections,
          controls: input.controls,
          coverColors: input.coverColors,
          favorites: input.favorites,
          learned: input.learned,
          note: input.note,
          analysis: this.songAnalysis.find(input.title, input.lengthS)
        })
      ),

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
    /** The user's favorite and banned effects (the generator and the AI follow them). */
    effectTaste: this.trpc.procedure.query(() => this.ledService.getEffectTaste()),
    saveEffectTaste: this.trpc.procedure
      .input(EffectTasteSchema)
      .mutation(({ input }) => this.ledService.saveEffectTaste(input)),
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
    /** What the app learned from the user's edits (it weights the generator and the AI). */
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
          layer: z.number().int().min(0).optional()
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
          input.layer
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
    songRequestUpdateYtdlp: this.trpc.procedure.mutation(() => this.songRequests.updateYtdlp()),
    // --- Remix Digest: downloadable SoundCloud remixes of songs worth playing (daily request budget) ---
    digestFeed: this.trpc.procedure
      .input(feedInputSchema)
      .query(({ input }) => this.digestRanking.feed(input)),
    /** Undo of a like/skip is rating "new". */
    digestRate: this.trpc.procedure
      .input(z.object({ id: z.string().min(1).max(40), rating: ratingSchema }))
      .mutation(({ input }) => {
        this.digestFeedback.rate(input.id, input.rating);
        return {
          hiddenTrackIds:
            input.rating === "like" ? this.digestRanking.hiddenAfterLike(input.id) : []
        };
      }),
    /** "I have this song already": hide all its versions, now and later. */
    digestRemoveSong: this.trpc.procedure
      .input(removeSongSchema)
      .mutation(({ input }) => this.digestRemoved.remove(input)),
    /** Undo of a remove. */
    digestRestoreSong: this.trpc.procedure
      .input(z.object({ key: z.string().min(1).max(500) }))
      .mutation(({ input }) => this.digestRemoved.restore(input.key)),
    /** Following tab: remixes from the people the user follows, minus own likes/reposts. */
    digestFollowing: this.trpc.procedure.mutation(() => this.digestFollowing.load()),
    digestWeights: this.trpc.procedure.query(() => this.digestFeedback.weights()),
    digestResetWeights: this.trpc.procedure.mutation(() => this.digestFeedback.resetWeights()),
    digestRunNow: this.trpc.procedure.mutation(() => ({ id: this.digestCollector.start() })),
    digestLookupFeedKeys: this.trpc.procedure.mutation(() => this.digestKeys.lookupFeedKeys()),
    digestStatus: this.trpc.procedure.query(() => this.digestCollector.status()),
    digestClearBackoff: this.trpc.procedure.mutation(() =>
      this.digestSettings.updateState({ backoffUntil: null })
    ),
    digestSeeds: this.trpc.procedure
      .input(
        z.object({
          q: z.string().max(200).optional(),
          source: z.string().max(40).optional(),
          take: z.number().int().min(1).max(500).optional()
        })
      )
      .query(async ({ input }) => (await this.digestSeeds.list(input)).map(seedDto)),
    digestAddSeed: this.trpc.procedure
      .input(addSeedSchema)
      .mutation(async ({ input }) => seedDto(await this.digestSeeds.add(input))),
    digestRemoveSeed: this.trpc.procedure
      .input(z.object({ id: z.number().int() }))
      .mutation(({ input }) => this.digestSeeds.deactivate(input.id)),
    digestRefreshCharts: this.trpc.procedure.mutation(async () => ({
      created: await this.digestSeeds.refreshCharts()
    })),
    digestBuildHistoric: this.trpc.procedure.mutation(() => ({
      started: this.digestHistoric.start()
    })),
    digestSettings: this.trpc.procedure.query(() => this.digestSettings.get()),
    digestSaveSettings: this.trpc.procedure
      .input(digestSettingsSchema)
      .mutation(async ({ input }) => {
        const saved = this.digestSettings.save(input);
        await this.digestSeeds.syncGenreSeeds();
        return saved;
      }),
    digestLoadPlaylist: this.trpc.procedure
      .input(playlistUrlSchema)
      .mutation(({ input }) => this.digestPlaylist.load(input.url)),
    digestMatchPlaylist: this.trpc.procedure
      .input(playlistMatchSchema)
      .mutation(({ input }) => this.digestPlaylist.match(input.tracks, input.offset, input.limit))
  });
  caller: DecorateRouterRecord<TrpcControllerService["appRouter"]["_def"]["record"]> =
    this.trpc.createCallerFactory(this.appRouter)({});
}
