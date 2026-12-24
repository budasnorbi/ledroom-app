/** A track counts as played after this long audible (playing, fader up): cued-and-dropped ones don't. */
export const PLAYED_AFTER_MS = 30_000;
/** "Tonight": a play is forgotten after this long. */
export const NIGHT_MS = 12 * 3600 * 1000;
/** Faders below this are down. */
const FADER_UP = 0.05;
/** Longest gap between two deck readings that still counts as listening (reader stalls, sleep). */
const MAX_STEP_MS = 1000;

interface DeckLike {
  songId: string | null;
  playing: boolean;
  fader: number;
}

/**
 * The tracks played tonight, from the rekordbox deck readings: a track counts
 * once it has been audible for PLAYED_AFTER_MS in total. Kept as
 * { songId: epoch ms } so a restart mid-party remembers them.
 */
export class PlayedTonight {
  private readonly audibleMs = new Map<string, number>();
  private readonly played = new Map<string, number>();
  private lastAt: number | null = null;

  constructor(saved: Record<string, number> = {}) {
    for (const [id, at] of Object.entries(saved)) {
      if (typeof at === "number") this.played.set(id, at);
    }
  }

  /** One deck reading at wall time `now` (ms); true when a track just became played. */
  update(decks: readonly (DeckLike | null)[], now: number): boolean {
    const step = this.lastAt === null ? 0 : Math.max(0, Math.min(MAX_STEP_MS, now - this.lastAt));
    this.lastAt = now;
    // A track loaded on both decks is still audible just `step` longer, not once per deck.
    const audible = new Set<string>();
    for (const d of decks) {
      if (d?.songId && d.playing && d.fader > FADER_UP) audible.add(d.songId);
    }
    let added = false;
    for (const songId of audible) {
      if (this.has(songId, now)) continue; // else the rest of this play counts for the next night
      const ms = (this.audibleMs.get(songId) ?? 0) + step;
      this.audibleMs.set(songId, ms);
      if (ms >= PLAYED_AFTER_MS) {
        this.played.set(songId, now);
        this.audibleMs.delete(songId); // a later replay counts from zero again
        added = true;
      }
    }
    return added;
  }

  has(id: string, now = Date.now()): boolean {
    const at = this.played.get(id);
    return at !== undefined && now - at < NIGHT_MS;
  }

  /** The ids played tonight. */
  ids(now = Date.now()): Set<string> {
    return new Set([...this.played].filter(([, at]) => now - at < NIGHT_MS).map(([id]) => id));
  }

  /** What to save: tonight's plays only. */
  toJSON(now = Date.now()): Record<string, number> {
    return Object.fromEntries([...this.played].filter(([, at]) => now - at < NIGHT_MS));
  }
}
