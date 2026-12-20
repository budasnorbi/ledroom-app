import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { BrowserWindow, dialog } from "electron";
import fs from "fs";
import path from "path";
import { TimelineRepository } from "../led/timeline.repository";
import { checkMasterDb } from "../rekordbox-db/rekordbox-db.repository";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { defaultRekordboxDir, masterDbPath, rekordboxDir } from "../rekordbox-db/rekordbox-paths";
import { analysisDir, setting } from "../song-analysis/data-dir";
import { SongRequestService } from "../song-request/song-request.service";
import { Folders, FoldersSchema, savedFolders, setSavedFolders } from "./folders";

const FOLDERS_KEY = "folders";
const WELCOME_KEY = "welcomeSeen";

/** What the tabs need before they open (setup cards) and the welcome screen. */
export interface AppConfigStatus {
  /** rekordbox folder set (LED Show and Set Builder share it). */
  rekordbox: boolean;
  /** Song request download folder chosen. */
  requests: boolean;
  /** No welcome seen yet and nothing made in the app: show the welcome screen. */
  firstLaunch: boolean;
  /** The folders in use now (saved, else the defaults), to prefill the fields. */
  folders: { rekordboxDir: string; analysisDir: string };
  /** LEDROOM_PREVIEW_SETUP=1: the first-run flow shows again on every start. */
  preview: boolean;
}

/**
 * The folders the user picks on the setup cards and in Settings, kept in the app DB.
 * A saved folder wins over the LEDROOM_* environment variables.
 */
@Injectable()
export class AppConfigService implements OnModuleInit {
  private readonly logger = new Logger(AppConfigService.name);
  /**
   * LEDROOM_PREVIEW_SETUP=1 (.env): every start looks like a first launch (welcome
   * screen, every setup card) without touching the saved setup; what is saved on a
   * card counts until the app quits.
   */
  private readonly preview = setting("LEDROOM_PREVIEW_SETUP") === "1";
  private readonly previewDone = new Set<"rekordbox" | "welcome">();

  constructor(
    private readonly store: TimelineRepository,
    private readonly rekordbox: RekordboxDBService,
    private readonly songRequests: SongRequestService
  ) {}

  async onModuleInit(): Promise<void> {
    const parsed = FoldersSchema.safeParse(this.store.getAppData(FOLDERS_KEY) ?? {});
    setSavedFolders(parsed.success ? parsed.data : {});
    // modules set up before this one may have opened the default master.db already
    if (savedFolders().rekordboxDir) await this.rekordbox.reopen();
    else await this.autoDetect();
  }

  /**
   * An install from before the setup cards (or rekordbox in its usual place): the
   * default folder is saved when its master.db opens, so no setup card shows.
   * Not with LEDROOM_REKORDBOX_DB set: that is a test's copy, and a saved folder
   * would win over it and send the test's playlist writes to the real master.db.
   */
  private async autoDetect(): Promise<void> {
    if (process.env.LEDROOM_REKORDBOX_DB) return;
    const dir = defaultRekordboxDir();
    try {
      await checkMasterDb(path.join(dir, "master.db"));
    } catch {
      return; // not there: the setup card asks
    }
    this.persist({ rekordboxDir: dir, analysisDir: analysisDir() });
    this.logger.log(`rekordbox found at ${dir}`);
  }

  status(): AppConfigStatus {
    const welcomeSeen = !!this.store.getAppData(WELCOME_KEY);
    const madeSomething =
      Object.keys(this.store.countRegionsBySong()).length > 0 ||
      this.store.listDevices().length > 0;
    const folders = { rekordboxDir: rekordboxDir(), analysisDir: analysisDir() };
    if (this.preview)
      return {
        rekordbox: this.previewDone.has("rekordbox"),
        requests: this.songRequests.outDirSavedThisRun,
        firstLaunch: !this.previewDone.has("welcome"),
        folders,
        preview: true
      };
    return {
      // the test copy (LEDROOM_REKORDBOX_DB) counts as set
      rekordbox: !!savedFolders().rekordboxDir || !!process.env.LEDROOM_REKORDBOX_DB,
      requests: this.songRequests.isSetUp(),
      firstLaunch: !welcomeSeen && !madeSomething,
      folders,
      preview: false
    };
  }

  /**
   * Checks and saves folders: the rekordbox one must hold a master.db the key
   * unlocks, the analysis one is created if missing and must be writable.
   */
  async save(input: Folders): Promise<AppConfigStatus> {
    const next: Folders = { ...savedFolders() };
    if (input.rekordboxDir) {
      const dir = path.resolve(input.rekordboxDir);
      try {
        await checkMasterDb(path.join(dir, "master.db"));
      } catch (err) {
        throw new Error(
          `No rekordbox library in ${dir} (master.db missing or not readable): ${(err as Error).message}`,
          { cause: err }
        );
      }
      next.rekordboxDir = dir;
    }
    if (input.analysisDir) {
      const dir = path.resolve(input.analysisDir);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
      } catch (err) {
        throw new Error(`Can't use ${dir} for analysis files: ${(err as Error).message}`, {
          cause: err
        });
      }
      next.analysisDir = dir;
    }
    // LED Show needs both: picking the rekordbox folder on the Set Builder keeps the default analysis folder
    next.analysisDir ??= analysisDir();

    const before = masterDbPath();
    this.persist(next);
    if (masterDbPath() !== before) await this.rekordbox.reopen();
    if (next.rekordboxDir) this.previewDone.add("rekordbox");
    return this.status();
  }

  welcomeSeen(): void {
    this.previewDone.add("welcome");
    if (this.preview) return;
    this.store.saveAppData(WELCOME_KEY, true);
  }

  /** The system folder picker; null when cancelled. */
  async pickFolder(defaultPath?: string): Promise<string | null> {
    const options: Electron.OpenDialogOptions = {
      defaultPath,
      properties: ["openDirectory", "createDirectory"]
    };
    const window = BrowserWindow.getFocusedWindow();
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }

  private persist(folders: Folders): void {
    this.store.saveAppData(FOLDERS_KEY, folders);
    setSavedFolders(folders);
  }
}
