/** Segment fields that make a look: what a strip still shows of the app is told by them. */
const LOOK_FIELDS = ["fx", "sx", "ix", "pal", "bri"] as const;
/** After this long without an answer (ms) what is sent counts as lost: it can't be what the strip shows. */
const LOST_AFTER_MS = 3000;
/** Wait for the strip to confirm an "off" before asking it, and between asking again (ms). */
const CONFIRM_MS = 3000;
const ASK_AGAIN_MS = 5000;
/** An "off" is given up after this (ms): the strip isn't coming back. */
const GIVE_UP_MS = 60 * 60 * 1000;
/** festival_fx gives a strip back 30 s after the app's last message (HANDOVER_RELEASE_MS), less a margin. */
const OWNED_MS = 28000;
/** Looks kept per segment: a curve sends about 30 a second. */
const MAX_LOOKS = 150;

type Fields = Record<string, unknown>;

/** What a strip answers on `/json/si`, as far as it is needed here. */
export interface StripState {
  state: { on?: boolean; seg: ({ id: number; on?: boolean } & Fields)[] };
  info: { mac?: string; uptime?: number };
}

interface Strip {
  mac: string | null;
  /** Per segment: the looks it may be showing (sent since its last answer, and the one before). */
  looks: Map<number, { at: number; fields: Fields }[]>;
  /** Segments switched off without the strip having confirmed it, and when. */
  offs: Map<number, number>;
  /** It has festival_fx: gives itself back to Home Assistant. */
  handsBack: boolean;
  /** When it last answered, and when the app last lit something on it (what it can't have got aside). */
  answeredAt: number | null;
  litAt: number;
  askedAt: number;
}

/** Sent at `at` to a strip that had stopped answering. */
const isLost = ({ answeredAt }: Strip, at: number): boolean =>
  answeredAt !== null && at - answeredAt > LOST_AFTER_MS;

/**
 * The "off" a strip missed (out of WiFi, changing its address): it would stay lit for good.
 * Once it answers again it is switched off if what it shows is certainly the app's:
 * - plain WLED: exactly a look the app sent it
 * - festival_fx: not yet back with Home Assistant, and not restarted
 * Anything else may be a person's or Home Assistant's light and is left alone.
 */
export class OwedOffs {
  private readonly strips = new Map<string, Strip>();

  private strip(host: string): Strip {
    let strip = this.strips.get(host);
    if (!strip) {
      strip = {
        mac: null,
        looks: new Map(),
        offs: new Map(),
        handsBack: false,
        answeredAt: null,
        litAt: -Infinity,
        askedAt: -Infinity
      };
      this.strips.set(host, strip);
    }
    return strip;
  }

  /** A segment was sent a look; `whole`: all of it, else some settings of the running one. */
  lit(host: string, mac: string | null, segId: number, fields: Fields, whole: boolean, at: number) {
    const strip = this.strip(host);
    strip.mac = mac ?? strip.mac;
    strip.offs.delete(segId);
    if (isLost(strip, at)) return;
    strip.litAt = at;
    const looks = strip.looks.get(segId) ?? [];
    const before = whole ? undefined : looks.at(-1)?.fields;
    looks.push({ at, fields: { ...before, ...fields } });
    strip.looks.set(segId, looks.slice(-MAX_LOOKS));
  }

  /** Segments lit over the state stream; null: any of them (uploaded shows). */
  streamed(host: string, segIds: number[] | null, at: number): void {
    const strip = this.strip(host);
    if (!isLost(strip, at)) strip.litAt = at;
    if (!segIds) strip.offs.clear();
    else for (const id of segIds) strip.offs.delete(id);
  }

  off(host: string, segIds: number[], handsBack: boolean, at: number): void {
    const strip = this.strip(host);
    strip.handsBack = handsBack;
    for (const id of segIds) if (handsBack || strip.looks.has(id)) strip.offs.set(id, at);
  }

  /** Whether a segment was lit again after `at`. */
  litSince(host: string, segId: number, at: number): boolean {
    return (this.strips.get(host)?.looks.get(segId)?.at(-1)?.at ?? -Infinity) > at;
  }

  /** The strip answered now; it took everything sent in `took` (from, to; null: not known). */
  answered(host: string, now: number, took: [number, number] | null = null): void {
    const strip = this.strip(host);
    strip.answeredAt = now;
    if (!took) return;
    const [from, to] = took;
    for (const [id, at] of strip.offs) {
      if (at < from || at > to) continue;
      strip.offs.delete(id);
      strip.looks.delete(id);
    }
    for (const [id, looks] of strip.looks) {
      const last = looks.findLastIndex((l) => l.at >= from && l.at <= to);
      if (last > 0) strip.looks.set(id, looks.slice(last));
    }
  }

  /** Whether the strip hasn't confirmed an "off" yet. */
  owes(host: string): boolean {
    return !!this.strips.get(host)?.offs.size;
  }

  /** The strip has a new address (one that had it before may be at the old one now). */
  moved(from: string, to: string): void {
    const strip = this.strips.get(from);
    const other = this.strips.get(to);
    this.strips.delete(from);
    this.strips.delete(to);
    if (strip) this.strips.set(to, strip);
    if (other) this.strips.set(from, other);
  }

  /** The strips to ask now what they show. */
  due(now: number): string[] {
    const hosts: string[] = [];
    for (const [host, strip] of this.strips) {
      for (const [id, at] of strip.offs) if (now - at > GIVE_UP_MS) strip.offs.delete(id);
      const oldest = Math.min(...strip.offs.values());
      if (now - oldest < CONFIRM_MS || !strip.offs.size || now - strip.askedAt < ASK_AGAIN_MS)
        continue;
      strip.askedAt = now;
      hosts.push(host);
    }
    return hosts;
  }

  /** The strip told what it shows: the segments still to switch off. Nothing is owed after that. */
  settle(host: string, { state, info }: StripState, effects: readonly string[], now: number) {
    const strip = this.strips.get(host);
    // another strip at this address by now
    if (!strip || (strip.mac && info.mac && strip.mac !== info.mac)) return [];
    const heardMs = now - Math.min(strip.answeredAt ?? -Infinity, strip.litAt);
    const owned = heardMs < OWNED_MS && (info.uptime ?? 0) * 1000 > heardMs;
    const ids = [...strip.offs.keys()].filter((id) => {
      if (strip.handsBack) return owned;
      const seg = state.seg.find((s) => s.id === id);
      return (
        !!seg?.on &&
        state.on !== false &&
        !!strip.looks.get(id)?.some(({ fields }) => sameLook(seg, fields, effects))
      );
    });
    for (const id of strip.offs.keys()) if (!ids.includes(id)) strip.looks.delete(id);
    strip.offs.clear();
    return ids;
  }
}

function sameLook(seg: Fields, sent: Fields, effects: readonly string[]): boolean {
  const same = LOOK_FIELDS.every((key) => {
    if (sent[key] === undefined) return true;
    // an effect the strip doesn't have: WLED plays another one instead
    const name = effects[sent.fx as number];
    if (key === "fx" && (!name || name === "RSVD")) return true;
    return seg[key] === sent[key];
  });
  const colors = (sent.col ?? []) as number[][];
  const shown = (seg.col ?? []) as number[][];
  return same && colors.every((c, i) => c.every((v, k) => Math.trunc(v) === (shown[i]?.[k] ?? 0)));
}
