import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { app } from "electron";
import { relaunch } from "../../../auto-update";
import { Backup, createBackup, listBackups, requestRestore } from "./backup-files";

/** Between two looks whether there is something new to back up. */
const EVERY_MS = 60 * 60_000;
/** The answer to the click reaches the window before LEDroom closes. */
const QUIT_DELAY_MS = 300;

/** Backs up LEDroom's own databases at start and every hour they changed. */
@Injectable()
export class BackupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BackupService.name);
  private timer: NodeJS.Timeout | undefined;
  /** The backup being made: one at a time. */
  private running: Promise<void> = Promise.resolve();
  private error: string | null = null;

  onApplicationBootstrap() {
    const run = () => void this.create().catch(() => undefined); // logged, and shown in Settings
    run();
    this.timer = setInterval(run, EVERY_MS);
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  status(): { backups: Backup[]; error: string | null; reopens: boolean } {
    // started by the dev server, LEDroom ends with it and cannot open again by itself
    return { backups: listBackups(this.dir()), error: this.error, reopens: app.isPackaged };
  }

  async create(keep?: string) {
    const made = this.running.then(() => createBackup(this.dir(), keep));
    this.running = made.catch(() => undefined);
    try {
      await made;
      this.error = null;
    } catch (error) {
      this.error = (error as Error).message;
      this.logger.error(`Backup failed: ${this.error}`);
      throw error;
    }
    return this.status();
  }

  /** Backs up what is there now, then closes LEDroom; the next start puts the backup back. */
  async restore(name: string, sets: boolean): Promise<void> {
    try {
      await this.create(name);
    } catch (error) {
      // damaged is why it is replaced; the restore keeps the damaged files in backups/replaced
      if (!/damaged|malformed|not a database/.test((error as Error).message)) throw error;
    }
    requestRestore(this.dir(), name, sets);
    setTimeout(() => {
      if (app.isPackaged) relaunch();
      app.quit();
    }, QUIT_DELAY_MS);
  }

  private dir(): string {
    return app.getPath("userData");
  }
}
