import z from "zod";
import { SongSettingsSchema, StagesSchema, WledDeviceSchema } from "../led/led.schemas";
import type { RegionInput } from "../led/led.types";
import { SONG_DATA } from "../led/timeline.repository";
import type { SqliteTimelineRepository } from "../led/timeline.sqlite";
import { SyncDocs, touch } from "./sync-docs";

/**
 * What is synced, one document per key: "song:<id>" (its regions and settings), the data kept per
 * song under its own key ("offMarks:<id>"), "looks" (the effect bank) and "stage" (strips, stages).
 */
const STAGE = "stage";
const LOOKS = "looks";
const SONG = "song:";
const DATA_KEYS = SONG_DATA.map((name) => `${name}:`);
export const songOf = (key: string) => (key.startsWith(SONG) ? key.slice(SONG.length) : null);

const SongDocSchema = z.object({
  // each region is checked when it is stored
  regions: z.array(z.record(z.string(), z.unknown())),
  // fields this version does not know stay: they are not lost when it saves the song
  settings: SongSettingsSchema.loose()
});
const StageDocSchema = z.object({
  devices: z.array(WledDeviceSchema),
  stages: StagesSchema.nullable()
});

/** The DJ worked on this song's show: one only generated must not take its place. */
export function isDjs(doc: unknown): boolean {
  const { data } = SongDocSchema.safeParse(doc);
  return ["approved", "edited"].includes(data?.settings.review ?? "");
}

const each = (row: string, columns: string[]) =>
  `(${columns.map((c) => `${row}.${c}`).join(", ")})`;
const REGION_COLUMNS =
  "songId label startMs endMs layer spread automation parentId groupId stripGroup hidden".split(
    " "
  );
const DEVICE_COLUMNS = "name latencyMs idle x y rotation variation".split(" ");
const fx = (row: string, field: string) => `json_extract(${row}.effect, '$.${field}')`;
const look = (row: string) => `json_remove(${row}.effect, '$.fx', '$.fxName')`;
const SAVED = "(SELECT data FROM app_settings WHERE key = NEW.key)";

/**
 * The shows, the effect bank and the stages, on a connection of its own (`repo`): LedService takes
 * what is written here as from another program. What a computer writes by itself is no change: an
 * effect's number in its strips' effect list, a strip's address in its network, and which stage it
 * plays on.
 */
export class ShowDocs extends SyncDocs {
  // a getter: the build (swc) puts a field with a value before super(), which throws
  protected get triggers() {
    return {
      sync_region_insert: `AFTER INSERT ON regions BEGIN ${touch("'song:' || NEW.songId")} END`,
      sync_region_delete: `AFTER DELETE ON regions BEGIN ${touch("'song:' || OLD.songId")} END`,
      sync_region_update: `AFTER UPDATE ON regions
      WHEN ${each("NEW", REGION_COLUMNS)} IS NOT ${each("OLD", REGION_COLUMNS)}
        OR CASE WHEN json_valid(OLD.effect) AND json_valid(NEW.effect) THEN
          ${look("NEW")} IS NOT ${look("OLD")} OR
          CASE WHEN ${fx("OLD", "fxName")} IS NULL THEN ${fx("NEW", "fx")} IS NOT ${fx("OLD", "fx")}
               ELSE ${fx("NEW", "fxName")} IS NOT ${fx("OLD", "fxName")} END
          ELSE 1 END
      BEGIN ${touch("'song:' || OLD.songId")} ${touch("'song:' || NEW.songId")} END`,
      sync_song_settings: `BEFORE INSERT ON song_settings
      WHEN NEW.data IS NOT (SELECT data FROM song_settings WHERE songId = NEW.songId)
      BEGIN ${touch("'song:' || NEW.songId")} END`,
      sync_app_settings: `BEFORE INSERT ON app_settings
      WHEN CASE
        WHEN NEW.key = 'stages' THEN
          CASE WHEN json_valid(NEW.data) AND json_valid(${SAVED})
               THEN json_remove(NEW.data, '$.activeId') IS NOT json_remove(${SAVED}, '$.activeId')
               ELSE 1 END
        WHEN NEW.key = '${LOOKS}' OR substr(NEW.key, 1, instr(NEW.key, ':')) IN (${DATA_KEYS.map((k) => `'${k}'`).join(", ")})
          THEN NEW.data IS NOT coalesce(${SAVED}, 'null')
        ELSE 0 END
      BEGIN ${touch(`CASE NEW.key WHEN 'stages' THEN '${STAGE}' ELSE NEW.key END`)} END`,
      sync_device_insert: `AFTER INSERT ON devices BEGIN ${touch(`'${STAGE}'`)} END`,
      sync_device_delete: `AFTER DELETE ON devices BEGIN ${touch(`'${STAGE}'`)} END`,
      sync_device_update: `AFTER UPDATE ON devices
      WHEN ${each("NEW", DEVICE_COLUMNS)} IS NOT ${each("OLD", DEVICE_COLUMNS)}
        OR (NEW.mac IS NULL AND NEW.host IS NOT OLD.host)
        OR (OLD.mac IS NOT NULL AND NEW.mac IS NOT OLD.mac)
      BEGIN ${touch(`'${STAGE}'`)} END`
    };
  }

  /** `named`: a region from another computer as it is saved here (LedService.namedRegion). */
  constructor(
    private readonly repo: SqliteTimelineRepository,
    private readonly named: (region: RegionInput) => RegionInput
  ) {
    super(repo.db);
  }

  owns(key: string): boolean {
    return (
      key === STAGE ||
      key === LOOKS ||
      [SONG, ...DATA_KEYS].some((prefix) => key.startsWith(prefix))
    );
  }

  protected localKeys(): string[] {
    const rows = this.db
      .prepare(
        `SELECT 'song:' || songId AS key FROM regions UNION SELECT 'song:' || songId FROM song_settings
         UNION SELECT key FROM app_settings
         UNION SELECT '${STAGE}' WHERE EXISTS (SELECT 1 FROM devices)
           OR EXISTS (SELECT 1 FROM app_settings WHERE key = 'stages')`
      )
      .all() as { key: string }[];
    return rows.map((r) => r.key).filter((key) => this.owns(key));
  }

  protected readDoc(key: string): unknown {
    const songId = songOf(key);
    if (songId !== null)
      return {
        regions: this.repo.listRegions(songId),
        settings: this.repo.getSongSettings(songId) ?? { songId }
      };
    if (key === STAGE)
      return { devices: this.repo.listDevices(), stages: this.repo.getAppData("stages") };
    return this.repo.getAppData(key);
  }

  protected takeDoc(key: string, doc: unknown): void {
    const songId = songOf(key);
    if (songId !== null) {
      const { regions, settings } = SongDocSchema.parse(doc);
      this.repo.replaceRegions(songId, (regions as unknown as RegionInput[]).map(this.named));
      this.repo.saveSongSettings({ ...settings, songId });
    } else if (key === STAGE) this.takeStage(StageDocSchema.parse(doc));
    else this.repo.saveAppData(key, doc);
  }

  private takeStage({ devices, stages }: z.infer<typeof StageDocSchema>): void {
    const here = new Map(this.repo.listDevices().map((d) => [d.id, d]));
    for (const device of devices) {
      const own = here.get(device.id);
      here.delete(device.id);
      // the same strip: its address in this computer's network is the one that counts
      const host = own?.mac && own.mac === device.mac ? own.host : device.host;
      this.repo.upsertDevice({ ...device, host, mac: device.mac ?? own?.mac ?? null });
    }
    for (const id of here.keys()) this.repo.deleteDevice(id);
    if (!stages) return;
    const own = StagesSchema.safeParse(this.repo.getAppData("stages")).data?.activeId;
    const activeId = stages.stages.some((s) => s.id === own) ? own! : stages.activeId;
    this.repo.saveAppData("stages", { ...stages, activeId });
  }
}
