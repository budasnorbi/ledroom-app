import { Injectable, Logger } from "@nestjs/common";
import {
  defaultSettings,
  settingsSchema,
  TUNING,
  type DigestConfig,
  type Settings
} from "../digest.schemas";
import { DigestDb, toAppState, type AppState } from "../digest.db";

const log = new Logger("RemixDigestSettings");

/** Stored settings; an invalid field falls back to its default alone, the rest are kept. */
export function parseSettings(raw: unknown): Settings {
  const parsed = settingsSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultSettings;
  const bad = new Set(parsed.error.issues.map((i) => String(i.path[0])));
  log.warn(`Invalid saved settings reset to default: ${[...bad].join(", ")}`);
  const kept = Object.fromEntries(Object.entries(raw).filter(([k]) => !bad.has(k)));
  return settingsSchema.safeParse(kept).data ?? defaultSettings;
}

@Injectable()
export class SettingsService {
  private cache: Settings | null = null;

  constructor(private readonly db: DigestDb) {}

  /** The singleton AppState row (id 1), created on first use. */
  state(): AppState {
    this.db.run(`INSERT OR IGNORE INTO "AppState" (id) VALUES (1)`);
    return toAppState(this.db.get(`SELECT * FROM "AppState" WHERE id = 1`)!);
  }

  updateState(data: Partial<Omit<AppState, "id">>): void {
    // keys come from code (typed AppState fields), never from user input
    const keys = Object.keys(data).filter((k) => data[k as keyof typeof data] !== undefined);
    if (!keys.length) return;
    this.db.run(`INSERT OR IGNORE INTO "AppState" (id) VALUES (1)`);
    this.db.run(
      `UPDATE "AppState" SET ${keys.map((k) => `"${k}" = ?`).join(", ")} WHERE id = 1`,
      ...keys.map((k) => data[k as keyof typeof data])
    );
  }

  /** What the Settings page edits. */
  get(): Settings {
    if (this.cache) return this.cache;
    const st = this.state();
    let raw: unknown = {};
    try {
      raw = JSON.parse(st.settingsJson || "{}");
    } catch {
      /* fall back to defaults */
    }
    this.cache = parseSettings(raw);
    return this.cache;
  }

  save(s: Settings): Settings {
    this.updateState({ settingsJson: JSON.stringify(s) });
    this.cache = s;
    return s;
  }

  /** Settings plus tuning constants: what the search, filters and ranking read. */
  config(): DigestConfig {
    return { ...TUNING, ...this.get() };
  }
}
