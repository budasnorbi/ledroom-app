import type { SqliteDatabase } from "../led/timeline.sqlite";

export interface SyncRow {
  /** The hub's version this computer has (0: none). */
  rev: number;
  /** Changes since then; counted, so one made while the others are sent is not lost. */
  dirty: number;
}

/** SQL: the document `key` (an SQL expression) has a change to send. */
export const touch = (key: string) => `
  INSERT INTO sync_docs (key, rev, dirty)
    SELECT ${key}, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM sync_docs WHERE key = ${key});
  UPDATE sync_docs SET dirty = dirty + 1 WHERE key = ${key};`;

/**
 * The synced documents of one of LEDroom's databases, and which of them changed here since the
 * last sync. Triggers count the changes, so every write counts, also another program's.
 */
export abstract class SyncDocs {
  /** Trigger name → the rest of its CREATE TRIGGER. */
  protected abstract readonly triggers: Record<string, string>;

  protected constructor(protected readonly db: SqliteDatabase) {}

  /** Whether a document with this key is one of this database's. */
  abstract owns(key: string): boolean;
  protected abstract localKeys(): string[];
  protected abstract readDoc(key: string): unknown;
  /** Stores a document as it is on the hub; throws for one that does not fit this LEDroom. */
  protected abstract takeDoc(key: string, doc: unknown): void;

  protected inTransaction<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }

  /** Starts counting changes, with this version's triggers (none before the first join). */
  watch(): void {
    this.inTransaction(() => {
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS sync_docs (key TEXT PRIMARY KEY, rev INTEGER NOT NULL, dirty INTEGER NOT NULL)"
      );
      this.dropTriggers();
      for (const [name, sql] of Object.entries(this.triggers))
        this.db.exec(`CREATE TRIGGER ${name} ${sql}`);
    });
  }

  /** Forgets the sync: nothing is counted any more. */
  leave(): void {
    this.inTransaction(() => {
      this.dropTriggers();
      this.db.exec("DROP TABLE IF EXISTS sync_docs");
    });
  }

  private dropTriggers(): void {
    for (const name of Object.keys(this.triggers)) this.db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  }

  /** Begins with a hub: of what both have, `keep` says whose counts. */
  join(hub: Record<string, number>, keep: "nas" | "mine"): void {
    this.inTransaction(() => {
      this.leave();
      this.watch();
      for (const key of this.localKeys())
        if (keep === "mine") this.mark(key, hub[key] ?? 0, 1);
        else if (!hub[key]) this.mark(key, 0, 1);
    });
  }

  rows(): Map<string, SyncRow> {
    const rows = this.db.prepare("SELECT key, rev, dirty FROM sync_docs").all();
    return new Map((rows as (SyncRow & { key: string })[]).map((r) => [r.key, r]));
  }

  row(key: string): SyncRow {
    const row = this.db.prepare("SELECT rev, dirty FROM sync_docs WHERE key = ?").get(key);
    return (row as SyncRow | undefined) ?? { rev: 0, dirty: 0 };
  }

  private mark(key: string, rev: number, dirty: number): void {
    this.db
      .prepare("INSERT OR REPLACE INTO sync_docs (key, rev, dirty) VALUES (?, ?, ?)")
      .run(key, rev, dirty);
  }

  /** The document as it is here, with the changes counted in it. */
  read(key: string): { doc: unknown; dirty: number } {
    return this.inTransaction(() => ({ doc: this.readDoc(key), dirty: this.row(key).dirty }));
  }

  /** The hub has the document as `rev`, with the `dirty` changes it was read with. */
  sent(key: string, rev: number, dirty: number): void {
    this.db
      .prepare("UPDATE sync_docs SET rev = ?, dirty = dirty - ? WHERE key = ?")
      .run(rev, dirty, key);
  }

  /**
   * Stores the hub's document in place of the one here, unless that changed since `dirty` was
   * read (false). Throws, with nothing changed, for one that does not fit this LEDroom.
   */
  take(key: string, doc: unknown, rev: number, dirty: number): boolean {
    return this.inTransaction(() => {
      if (this.row(key).dirty !== dirty) return false;
      this.takeDoc(key, doc);
      this.mark(key, rev, 0);
      return true;
    });
  }
}
