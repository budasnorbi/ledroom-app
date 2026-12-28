import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { createSocket, Socket } from "node:dgram";
import fs from "fs";
import path from "path";
import {
  isAppSegment,
  WLED_DEFAULT_FPS,
  WLED_DEFAULT_MAX_SEGMENTS,
  WLED_DEFAULT_FRAME_MS,
  WLED_FREEZE_FRAMES,
  WLED_FREEZE_MARGIN_MS,
  WLED_HTTP_TIMEOUT_MS,
  WLED_PING_INTERVAL_MS,
  WLED_PING_SAMPLES,
  WLED_MIN_FRAME_DELAY_MS,
  WLED_WS_RETRY_MAX_MS,
  WLED_WS_RETRY_MIN_MS
} from "./led.constants";
import type { StripWindow } from "./canvas";
import { WledCatalogSchema } from "./led.schemas";
import { OwedOffs, type StripState } from "./owed-offs";
import { WledCatalog, WledDevice, WledEffect } from "./led.types";
import { encodeStatePacket, encodeTimePacket, ShowTime, StreamSegment } from "./wled.stream";

/** Tries to reload a strip's effect list after it reconnected, and the wait between them. */
const CATALOG_RECHECK_ATTEMPTS = 6;
const CATALOG_RECHECK_DELAY_MS = 2000;

/** Cycle clock settings for festival_fx effects (all times in ms). */
export interface CycleClock {
  /** Cycle length (ms); negative = the clock runs backwards. */
  periodMs: number;
  /** Device time at which cycle 0 starts; omit to change the length phase-continuously. */
  startMs?: number;
  /** Device time to hold at: the effect shows that moment's frame and stays (festival_fx `f`). */
  holdAtMs?: number;
  /** The segment is mirrored: the effect starts from the other end (direction below 0). */
  mirrored?: boolean;
}

export interface ApplyOptions {
  clock?: CycleClock;
  /**
   * Sets the device clock (WLED `tb`) to this value on receipt. Time-based WLED
   * effects and clock anchors then follow song time.
   */
  timebaseMs?: number;
  /**
   * Show a still frame instead of running (paused show). Clock effects hold
   * exactly at `clock.holdAtMs`; other effects are frozen shortly after they start.
   */
  hold?: boolean;
  /** Plays the segment backwards (WLED `rev`; a strip's mirror variation); unset: unchanged. */
  reverse?: boolean;
  /** The part of the scene canvas a clock effect shows (festival_fx `fwin`); unset: all of it. */
  window?: StripWindow;
  /** WLED blend mode of the segment (`bm`, layer segments); unset: unchanged. */
  blendMode?: number;
}

/** A segment as a device's state reports it. */
export interface SeenSegment {
  id: number;
  name: string;
}

/** `back`: the device was connected anew (it may have restarted) and its effect list is read. */
type SegmentListener = (host: string, segments: SeenSegment[], back?: boolean) => void;

/** A state change for a device: when it was given (performance.now()), and when last sent. */
interface Command {
  payload: Record<string, unknown>;
  at: number;
  sentAt: number;
}

/** One persistent WebSocket per device host, with reconnect backoff. */
interface Connection {
  host: string;
  ws: WebSocket | null;
  retryMs: number;
  retryTimer: NodeJS.Timeout | null;
  closed: boolean;
  /** Live LED view requested; re-sent after reconnects. */
  live: boolean;
  /** UDP port of the festival_fx state stream (`fudp` in the WLED state), if supported. */
  streamPort: number | null;
  /** The stream takes LRF3 packets (`faud` in the WLED state); see wled.stream.ts. */
  streamAudio: boolean;
  /** The stream takes the lookahead block (`fahead`; see wled.stream.ts). */
  streamAhead: boolean;
  /** Segments can show a window of the scene canvas (`fwin`; see canvas.ts). */
  windows: boolean;
  /** Uploaded shows can glide between keyframes (`fglide`; see encodeGlideShow). */
  glides: boolean;
  /** Largest show upload the device takes (`fshow`, bytes; 0 = none). */
  showBytes: number;
  /** JSON commands sent over the socket lately, kept to resend when WLED drops one (see resendDropped). */
  recent: Command[];
  /** Commands on their way over HTTP while the socket is down, oldest first (see post). */
  posts: Command[];
  /** Sending them, null when none are left. */
  posting: Promise<void> | null;
  /** Resends in a row without a command going through. */
  resends: number;
  resendTimer: NodeJS.Timeout | null;
  /** When the last packet of the state stream was sent, and the wait for one overtaken by a command. */
  streamedAt: number;
  overtakenTimer: NodeJS.Timeout | null;
  /** The strip said it is switched off (Home Assistant, its button). */
  switchedOff: boolean;
  /** When the socket opened, and when each "ping" on it without its "pong" yet was sent. */
  openedAt: number;
  wsPings: number[];
  /** Latency probes in a row without a reply. */
  unanswered: number;
}

/**
 * Segments per state packet: with a next state each, 18 make 1422 bytes; the ESP32
 * reads at most 1460 of a packet, and a larger one is split up and lost.
 */
const MAX_PACKET_SEGMENTS = 18;

/** Probes in a row without a reply before the WebSocket is opened again, and before the strip counts as gone. */
const REOPEN_AFTER_PINGS = 4;
const GONE_AFTER_PINGS = 6;
/** Unanswered probes before an answer that may mean the strip restarted in between. */
const RESTART_PINGS = 3;

/**
 * WLED answers a WebSocket command with {"error":3} and drops it while its one
 * JSON buffer is busy, e.g. sending a large HTTP JSON reply on the same task.
 * The commands sent within this window are sent again, in order (they set state,
 * so a second copy changes nothing), after a wait that doubles up to WS_STATE_RETRY_MS,
 * until it takes them: a plain strip gets a region only once.
 */
const WS_RESEND_WINDOW_MS = 500;
const WS_RESEND_DELAY_MS = 30;
/** Wait before asking for a state WLED was too busy to send (ms): what kept it busy may be a long read. */
const WS_STATE_RETRY_MS = 300;
/** Segments set up per command: WLED refuses WebSocket messages over 1428 bytes, 528 on an ESP8266. */
const WS_MAX_NEW_SEGMENTS = 4;
/**
 * A strip reads state packets once per frame, but takes a command at once: one sent just before the
 * command can apply after it. By then (ms) it has, and the command is sent again.
 */
const LATE_PACKET_MS = 100;
const WS_DROPPED = '{"error":3}';
/**
 * A strip with festival_fx too busy for longer than this (ms) may be Home Assistant's again:
 * a command from before would take it back. Its stream brings what it should show.
 */
const FEST_RESEND_MAX_MS = 25000;

/**
 * Tries of a JSON GET that WLED refuses as busy (503) or cuts short, and the wait between
 * them (ms). WLED-Room cut ~1 in 5 /json/fxdata answers even when idle, so 4 tries weren't enough.
 */
const WLED_BUSY_ATTEMPTS = 8;
const WLED_BUSY_RETRY_MS = 150;

/** Segment fields WLED reads as one byte each (wled00/json.cpp: getVal). */
const BYTE_FIELDS = ["bri", "sx", "ix", "c1", "c2", "c3", "pal", "fx"] as const;

/**
 * The fields with every byte value a whole number: WLED's getVal() takes only
 * integers (`elem.is<int>()`), so a fractional value (a brightness fade, a curve)
 * would be ignored and the segment keep its old value.
 */
function wholeBytes<T extends Record<string, unknown>>(fields: T): T {
  let out: Record<string, unknown> | null = null;
  for (const key of BYTE_FIELDS) {
    const v = fields[key];
    if (typeof v !== "number" || Number.isInteger(v)) continue;
    out ??= { ...fields };
    out[key] = Math.max(0, Math.min(255, Math.round(v)));
  }
  return (out ?? fields) as T;
}

/** Whether command `next` sets everything `old` did (on the same segments): `old` need not be sent any more. */
function covers(next: unknown, old: unknown, key?: string): boolean {
  if (old === undefined) return true;
  if (typeof old !== "object" || old === null)
    return key === "id" ? next === old : next !== undefined;
  if (typeof next !== "object" || next === null) return false;
  if (Array.isArray(old) && old.length !== (next as unknown[]).length) return false;
  return Object.entries(old).every(([k, v]) => covers((next as Record<string, unknown>)[k], v, k));
}

/** `list` with `command` at its end, without those it covers. */
const withCommand = (list: Command[], command: Command): Command[] => [
  ...list.filter((c) => !covers(command.payload, c.payload)),
  command
];

/** Live view frame as received from WLED, before it is tagged with a device id. */
export interface LiveLeds {
  width: number;
  height: number;
  rgb: Uint8Array;
}

/**
 * Parse a WLED live-view WebSocket frame (wled00/ws.cpp sendLiveLedsWs):
 * 'L', version 1 (1D) or 2 (2D, then width + height bytes), then RGB triplets.
 * Large setups arrive downsampled by the device.
 */
function parseLiveFrame(data: ArrayBuffer): LiveLeds | null {
  const bytes = new Uint8Array(data);
  if (bytes.length < 2 || bytes[0] !== 0x4c) return null; // 'L'
  const is2D = bytes[1] === 2;
  const offset = is2D ? 4 : 2;
  const rgb = bytes.slice(offset, offset + Math.floor((bytes.length - offset) / 3) * 3);
  const count = rgb.length / 3;
  const width = is2D ? bytes[2] : count;
  const height = is2D ? bytes[3] : 1;
  return width > 0 ? { width, height, rgb } : null;
}

/** The segments in WLED's JSON state. */
interface SegmentList {
  seg: { id: number; start: number; stop: number; n?: string }[];
}

const catalogSegments = (seg: SegmentList["seg"]): WledCatalog["segments"] =>
  seg.map((s) => ({ id: s.id, start: s.start, stop: s.stop, name: s.n }));

/** A new effect list, effect metadata, palette colors or LED count (the stage plan draws the strip that long). */
export function catalogChanged(
  old: Pick<WledCatalog, "effects" | "fxdata" | "ledCount" | "paletteDefs">,
  fresh: Pick<WledCatalog, "effects" | "fxdata" | "ledCount" | "paletteDefs">
): boolean {
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  return !(
    same(old.effects, fresh.effects) &&
    same(old.fxdata, fresh.fxdata) &&
    old.ledCount === fresh.ledCount &&
    JSON.stringify(old.paletteDefs) === JSON.stringify(fresh.paletteDefs)
  );
}

/**
 * Talks to WLED devices over the stock JSON API.
 *
 * State changes go over the `/ws` WebSocket (no per-request TCP/HTTP setup, so
 * region transitions land with minimal latency); when the socket is down they
 * fall back to `POST /json/state`. Metadata (effects, fxdata, palettes,
 * segments) is fetched over HTTP and cached per host.
 */
@Injectable()
export class WledClient implements OnModuleDestroy {
  private readonly logger = new Logger(WledClient.name);
  private readonly connections = new Map<string, Connection>();
  private readonly catalogs = new Map<string, WledCatalog>();
  /** Per device id: savedLedCount(), null when nothing is saved. */
  private readonly savedLedCounts = new Map<string, number | null>();
  /** The device each cached catalog was fetched for (to fetch it again on a reconnect). */
  private readonly catalogDevices = new Map<string, WledDevice>();
  /** Catalog reads under way per host. */
  private readonly reading = new Map<string, Promise<WledCatalog>>();
  private readonly catalogListeners = new Set<(host: string, catalog: WledCatalog) => void>();
  /** Pending delayed freezes per "host:segment" (see ApplyOptions.hold). */
  private readonly freezeTimers = new Map<string, NodeJS.Timeout>();
  /** Hosts whose last state POST failed: warned once per outage, not once per state change. */
  private readonly postFailing = new Set<string>();
  private readonly liveListeners = new Set<(host: string, leds: LiveLeds) => void>();
  private readonly ownSegmentListeners = new Set<(host: string) => void>();
  private readonly segmentListeners = new Set<SegmentListener>();
  /** The segments each device reported last (its state over the WebSocket). */
  private readonly seenSegments = new Map<string, SeenSegment[]>();
  /** LED output muted (festival_fx `fmute`): devices render, the strip stays dark. */
  private muted = false;
  private udp: Socket | null = null;
  private streamSeq = 0;
  /** Latency probes in flight: token -> host and send time. */
  private readonly pings = new Map<number, { host: string; sentAt: number }>();
  private pingSeq = 0;
  private readonly owedOffs = new OwedOffs();
  /**
   * Measured round trips (ms, newest last), frame rate and the delay worked out
   * from them per host (the scheduler asks for it many times a tick).
   */
  private readonly delays = new Map<string, { rtts: number[]; fps: number; delayMs: number }>();
  /** When the strips were probed last. */
  private pingedAt: number | null = null;
  private readonly pingTimer = setInterval(() => this.pingAll(), WLED_PING_INTERVAL_MS);

  // `tt: 0` = one-off transition time of 0 for this request (WLED json.cpp
  // deserializeState), so region changes cut on the beat instead of blending
  // over the device's default transition (700 ms). The device setting stays.

  /**
   * Switch a segment on with the given effect settings. With `clock`, also set
   * the segment's cycle clock (festival_fx usermod: `fc`) and optionally the
   * device timebase (`tb`) so cycle starts can be given in song time.
   */
  applySegment(
    device: WledDevice,
    segId: number,
    effect: WledEffect,
    opts: ApplyOptions = {}
  ): void {
    const { clock, timebaseMs, hold, reverse, blendMode, window } = opts;
    const freezeKey = `${device.host}:${segId}`;
    clearTimeout(this.freezeTimers.get(freezeKey));
    this.freezeTimers.delete(freezeKey);
    const {
      period: _period,
      periodFit: _periodFit,
      phase: _phase,
      startCycle: _startCycle,
      clock: _clock,
      blend: _blend,
      fxName: _fxName,
      dir: _dir,
      ...rest
    } = effect;
    // `beats` = app-only field of regions saved by older app versions
    const { beats: _legacy, ...seg } = rest as typeof rest & { beats?: number };
    // a clock effect's mirror (direction below 0) flips the strip's own
    const rev = clock ? (reverse ?? false) !== !!clock.mirrored : reverse;
    // WLED keeps the segment's old brightness when none is given, and ignores a 0 with "on"
    const bri = Math.max(0, Math.min(255, Math.round(effect.bri ?? 255)));
    const payload: Record<string, unknown> = {
      // frz: false releases a freeze left by an earlier hold
      seg: [
        {
          id: segId,
          on: bri > 0,
          frz: false,
          ...wholeBytes(seg),
          bri,
          ...(rev !== undefined && { rev }),
          ...(blendMode !== undefined && { bm: blendMode })
        }
      ],
      tt: 0,
      v: false
    };
    if (timebaseMs !== undefined) payload.tb = Math.max(0, Math.round(timebaseMs));
    if (clock) {
      payload.fc = {
        seg: segId,
        // festival_fx: r = the clock runs backwards
        p: Number(Math.abs(clock.periodMs).toFixed(3)),
        ...(clock.periodMs < 0 && { r: true }),
        // A cycle may start before device time 0 (a region with a start phase at the
        // song's beginning). The device's clock is an unsigned 32 bit ms counter and
        // takes the difference to "now" as signed, so the start wraps instead of being
        // clamped to 0, which would lose the phase for the whole region.
        ...(clock.startMs !== undefined && { t: Math.round(clock.startMs) >>> 0 }),
        ...(clock.holdAtMs !== undefined && { f: Math.max(0, Math.round(clock.holdAtMs)) }),
        ...(window && { w: [window.from, window.to, window.total] })
      };
    }
    this.sendLit(device, payload, true);
    if (hold && clock?.holdAtMs === undefined) {
      // No exact time control: let the effect start, then freeze its current frame.
      this.freezeTimers.set(
        freezeKey,
        setTimeout(() => {
          this.freezeTimers.delete(freezeKey);
          this.send(device.host, { seg: [{ id: segId, frz: true }], v: false });
        }, this.freezeDelayMs(device.host))
      );
    }
  }

  /**
   * Change some settings of a running segment (automation): no effect restart.
   * `periodMs` updates a clock effect's cycle length phase-continuously.
   */
  updateSegment(
    device: WledDevice,
    segId: number,
    fields: Record<string, unknown>,
    periodMs?: number
  ): void {
    const payload: Record<string, unknown> = {
      seg: [{ id: segId, ...wholeBytes(fields) }],
      tt: 0,
      v: false
    };
    if (periodMs !== undefined)
      payload.fc = {
        seg: segId,
        p: Number(Math.abs(periodMs).toFixed(3)),
        ...(periodMs < 0 && { r: true })
      };
    this.sendLit(device, payload, false);
  }

  private sendLit(device: WledDevice, payload: Record<string, unknown>, whole: boolean): void {
    const [{ id, ...fields }] = payload.seg as ({ id: number } & Record<string, unknown>)[];
    const at = performance.now();
    this.owedOffs.lit(device.host, device.mac ?? null, id, fields, whole, at);
    this.send(device.host, payload, at);
  }

  /** Largest show the device takes as an upload (bytes; 0 = it doesn't take shows). */
  showCapacity(host: string): number {
    const conn = this.connections.get(host);
    return conn?.streamPort != null ? conn.showBytes : 0;
  }

  /** Upload a deck's show (wled.stream.ts encodeShowUpload); true once the device took it. */
  async uploadShow(host: string, body: Buffer): Promise<boolean> {
    try {
      const res = await fetch(`http://${host}/fshow`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(WLED_HTTP_TIMEOUT_MS)
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Where the decks with uploaded shows are (wled.stream.ts encodeTimePacket); [] stops them all. */
  streamTime(host: string, decks: ShowTime[]): void {
    const port = this.connections.get(host)?.streamPort;
    if (port == null) return;
    if (decks.length) {
      this.owedOffs.streamed(host, null, performance.now());
      // not for a deck with its fader down: another light's last look would come on
      if (decks.some((d) => d.playing)) this.switchOn(this.connections.get(host)!);
    }
    this.connections.get(host)!.streamedAt = performance.now();
    this.streamSeq = (this.streamSeq + 1) >>> 0;
    this.getUdp().send(encodeTimePacket(this.streamSeq, decks), port, host);
  }

  /** Packets of the stream light nothing on a strip switched off: only a command switches it on. */
  private switchOn(conn: Connection): void {
    if (!conn.switchedOff) return;
    conn.switchedOff = false;
    this.send(conn.host, { tt: 0, v: false });
  }

  /** Whether the stream takes each segment's next state ahead of time (`fahead`). */
  canStreamAhead(host: string): boolean {
    return !!this.connections.get(host)?.streamAhead;
  }

  /** Whether uploaded shows can glide between keyframes (`fglide`). */
  takesGlides(host: string): boolean {
    return this.connections.get(host)?.glides ?? false;
  }

  /** Whether segments can show a window of the scene canvas (`fwin`). */
  takesWindows(host: string): boolean {
    return !!this.connections.get(host)?.windows;
  }

  /** Whether the device takes segment state over UDP (festival_fx usermod reported `fudp`). */
  canStream(host: string): boolean {
    return this.connections.get(host)?.streamPort != null;
  }

  /**
   * Send the complete state of these segments over UDP (see wled.stream.ts),
   * with the audio levels when the device takes them. No delivery guarantee:
   * callers resend the full state continuously.
   */
  streamSegments(host: string, segments: StreamSegment[]): void {
    const conn = this.connections.get(host);
    const port = conn?.streamPort;
    if (port == null || segments.length === 0) return;
    if (segments.length > MAX_PACKET_SEGMENTS) {
      this.streamSegments(host, segments.slice(0, MAX_PACKET_SEGMENTS));
      this.streamSegments(host, segments.slice(MAX_PACKET_SEGMENTS));
      return;
    }
    const lit = segments.filter((s) => s.effect).map((s) => s.segId);
    if (lit.length) {
      this.owedOffs.streamed(host, lit, performance.now());
      this.switchOn(conn!);
    }
    conn!.streamedAt = performance.now();
    this.streamSeq = (this.streamSeq + 1) >>> 0;
    // the lookahead block's sender time: monotonic, the device maps it to its own clock
    const packet = encodeStatePacket(
      this.streamSeq,
      this.muted,
      segments,
      conn?.windows ? 4 : conn?.streamAudio ? 3 : 2,
      conn?.streamAhead ? performance.now() : undefined
    );
    this.getUdp().send(packet, port, host);
  }

  /**
   * Time (ms) from sending a state packet to the LEDs showing it, measured: half
   * the median round trip of the latency probes (network, one way) plus one
   * frame of the device (rendering and sending to the LEDs). Null until measured.
   */
  measuredDelayMs(host: string): number | null {
    return this.delays.get(host)?.delayMs ?? null;
  }

  /** The link to a device: socket up, state stream, measured delay and frame rate. */
  status(host: string): {
    connected: boolean;
    streaming: boolean;
    windows: boolean;
    delayMs: number | null;
    fps: number | null;
  } {
    const conn = this.connections.get(host);
    const measured = this.delays.get(host);
    const gone = !!measured && (conn?.unanswered ?? 0) >= GONE_AFTER_PINGS;
    const delay = gone ? undefined : measured;
    return {
      connected: conn?.ws?.readyState === WebSocket.OPEN,
      streaming: conn?.streamPort != null && !gone,
      windows: !!conn?.windows,
      delayMs: delay?.delayMs ?? null,
      fps: delay?.fps || null
    };
  }

  private getUdp(): Socket {
    if (!this.udp) {
      this.udp = createSocket("udp4");
      this.udp.on("error", (err) => this.logger.warn(`UDP stream: ${err.message}`));
      this.udp.on("message", (msg) => this.readPingReply(msg));
    }
    return this.udp;
  }

  /** Probe every device with the state stream (festival_fx answers "LRP1" pings). */
  private pingAll(): void {
    // the computer slept: the strips gave up on the app meanwhile, but a socket can still look
    // open. No probe went unanswered, so it is opened again by hand.
    const now = performance.now();
    const slept = this.pingedAt !== null && now - this.pingedAt > WLED_PING_INTERVAL_MS * 10;
    this.pingedAt = now;
    for (const host of this.owedOffs.due(now)) void this.settleOffs(host);
    for (const conn of this.connections.values()) {
      // a plain strip whose plug was pulled never closes its socket: once it is back, anything
      // sent makes it do so, and it gets its region again. The "pong" also tells that what was
      // sent before arrived.
      const asks = conn.streamPort == null || this.owedOffs.owes(conn.host);
      if (asks && conn.ws?.readyState === WebSocket.OPEN) {
        conn.wsPings.push(now);
        conn.ws.send("ping");
      }
      if (conn.streamPort == null) continue;
      const token = (this.pingSeq = (this.pingSeq + 1) >>> 0);
      const packet = Buffer.alloc(8);
      packet.write("LRP1", 0);
      packet.writeUInt32LE(token, 4);
      this.pings.set(token, { host: conn.host, sentAt: performance.now() });
      this.getUdp().send(packet, conn.streamPort, conn.host);
      if (slept) conn.unanswered = REOPEN_AFTER_PINGS - 1;
      // a strip that lost its power never closes its WebSocket: without this the app
      // would write into the dead one for minutes after the strip is back
      if (++conn.unanswered === REOPEN_AFTER_PINGS && this.delays.has(conn.host) && conn.ws) {
        const dead = conn.ws;
        conn.ws = null;
        dead.close();
        this.open(conn);
      }
    }
    // forget probes that never came back
    const stale = performance.now() - WLED_PING_INTERVAL_MS * 5;
    for (const [token, p] of this.pings) if (p.sentAt < stale) this.pings.delete(token);
  }

  private readPingReply(msg: Buffer): void {
    if (msg.length < 10 || msg.toString("ascii", 0, 4) !== "LRP1") return;
    const ping = this.pings.get(msg.readUInt32LE(4));
    if (!ping) return;
    this.pings.delete(msg.readUInt32LE(4));
    const conn = this.connections.get(ping.host);
    // a restarted strip has lost its uploaded shows but the app's socket still looks open:
    // anything sent over it makes the strip reset the connection, which is then opened again
    if (conn && conn.unanswered >= RESTART_PINGS && conn.ws?.readyState === WebSocket.OPEN)
      conn.ws.send(JSON.stringify({ lv: conn.live }));
    if (conn) conn.unanswered = 0;
    this.owedOffs.answered(ping.host, performance.now());
    const d = this.delays.get(ping.host) ?? { rtts: [], fps: 0, delayMs: 0 };
    d.rtts.push(performance.now() - ping.sentAt);
    if (d.rtts.length > WLED_PING_SAMPLES) d.rtts.shift();
    d.fps = msg.readUInt16LE(8);
    // half the median round trip (one way) plus one device frame
    const sorted = [...d.rtts].sort((a, b) => a - b);
    d.delayMs = sorted[Math.floor(sorted.length / 2)] / 2 + (d.fps > 0 ? 1000 / d.fps : 0);
    this.delays.set(ping.host, d);
  }

  segmentOff(device: WledDevice, segId: number): void {
    const at = performance.now();
    this.noteOff(device.host, [segId], at);
    // a held frame's freeze too: Home Assistant can't end it, its next effect would stand still
    this.send(device.host, { seg: [{ id: segId, on: false, frz: false }], tt: 0, v: false }, at);
  }

  private noteOff(host: string, segIds: number[], at: number): void {
    for (const id of segIds) {
      // a freeze still to come would land on the segment switched off
      clearTimeout(this.freezeTimers.get(`${host}:${id}`));
      this.freezeTimers.delete(`${host}:${id}`);
    }
    const streams = this.connections.get(host)?.streamPort != null;
    this.owedOffs.off(host, segIds, streams, at);
  }

  /** Asks a strip that didn't confirm an "off" what it shows, and switches off what is the app's. */
  private async settleOffs(host: string): Promise<void> {
    let shown: StripState;
    try {
      shown = await this.getJson<StripState>(`http://${host}/json/si`);
    } catch {
      return; // still away: asked again later
    }
    const effects = this.catalogs.get(host)?.effects ?? [];
    const ids = this.owedOffs.settle(host, shown, effects, performance.now());
    if (!ids.length) return;
    this.logger.log(`WLED ${host}: back, switching off what it missed`);
    if (!this.connections.has(host)) return this.segmentsOffNow(host, ids);
    for (const id of ids) this.segmentOff({ host } as WledDevice, id);
  }

  /** The strip at `from` has the address `to` now. */
  moved(from: string, to: string): void {
    this.owedOffs.moved(from, to);
  }

  /**
   * Takes a segment out of the state stream, leaving it as it is: any JSON command
   * for a segment hands it back from the stream (festival_fx), so the device's
   * stream failsafe no longer touches it.
   */
  releaseSegment(device: WledDevice, segId: number): void {
    this.send(device.host, { seg: [{ id: segId }], v: false });
  }

  /**
   * Switches segments off and waits until the device took it (quitting: the app is
   * about to end, a queued WebSocket message could be lost). A JSON command also
   * hands the segments back from the state stream, so the device's stream
   * failsafe leaves them off.
   */
  async segmentsOffNow(host: string, segIds: number[]): Promise<void> {
    if (!segIds.length) return;
    const at = performance.now();
    this.noteOff(host, segIds, at);
    // looks still to be sent (again) would light the strip after this
    const conn = this.connections.get(host);
    if (conn) {
      conn.recent = [];
      conn.posts = [];
      if (!this.postFailing.has(host)) await conn.posting;
    }
    try {
      for (let attempt = 1; attempt <= WLED_BUSY_ATTEMPTS; attempt++) {
        // back on the stage meanwhile and lit again: those stay
        const off = segIds.filter((id) => !this.owedOffs.litSince(host, id, at));
        if (!off.length) return;
        const body = JSON.stringify({
          seg: off.map((id) => ({ id, on: false, frz: false })),
          tt: 0,
          v: false,
          fmute: this.muted
        });
        const res = await fetch(`http://${host}/json/state`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(WLED_HTTP_TIMEOUT_MS)
        });
        if (res.status !== 503) {
          // else its JSON buffer was busy: the command was dropped
          if (res.ok) this.owedOffs.answered(host, performance.now(), [at, at]);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, WLED_BUSY_RETRY_MS));
      }
    } catch (err) {
      this.logger.warn(`WLED ${host}: switching off failed: ${(err as Error).message}`);
    }
  }

  /**
   * Create or update overlay segments (DJ mode, deck 2): each covers the LEDs of
   * a strip segment and is blended over it (WLED `bm`). They stay off until the
   * state stream lights them. Ids not existing yet are appended by WLED in order.
   */
  setLayerSegments(
    device: WledDevice,
    segments: { id: number; start: number; stop: number; name: string; blendMode: number }[]
  ): boolean {
    // forgotten meanwhile (strip removed): sending would open its connection again
    if (!this.connections.has(device.host)) return false;
    if (segments.length === 0) return true;
    for (let i = 0; i < segments.length; i += WS_MAX_NEW_SEGMENTS)
      this.send(device.host, {
        seg: segments.slice(i, i + WS_MAX_NEW_SEGMENTS).map((s) => ({
          id: s.id,
          start: s.start,
          stop: s.stop,
          n: s.name,
          bm: s.blendMode,
          on: false,
          frz: false
        })),
        v: false
      });
    // the rest of the catalog (effect names, LED count) stays known: only the segments changed
    const catalog = this.catalogs.get(device.host);
    if (!catalog) return true;
    const ids = new Set(segments.map((s) => s.id));
    this.catalogs.set(device.host, {
      ...catalog,
      segments: [
        ...catalog.segments.filter((s) => !ids.has(s.id)),
        ...segments.map(({ id, start, stop, name }) => ({ id, start, stop, name }))
      ]
    });
    return true;
  }

  /** Open the socket ahead of time so the first region doesn't pay the connect cost. */
  connect(device: WledDevice): void {
    // its effect list is read once the socket opens, whether or not anyone asked for it
    this.catalogDevices.set(device.host, device);
    this.getConnection(device.host);
  }

  /**
   * Start/stop the device's live LED stream (WLED sends ~25 frames/s). WLED
   * streams to one WebSocket client at a time, so an open WLED web UI with
   * "peek" enabled competes for it.
   */
  setLive(host: string, on: boolean): void {
    const conn = this.getConnection(host);
    conn.live = on;
    if (conn.ws?.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify({ lv: on }));
  }

  onLive(listener: (host: string, leds: LiveLeds) => void): () => void {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  }

  /** Told when a device's effect list changed (new firmware), with the new catalog. */
  onCatalogChanged(listener: (host: string, catalog: WledCatalog) => void): () => void {
    this.catalogListeners.add(listener);
    return () => this.catalogListeners.delete(listener);
  }

  /** The segments a device has, each time it reports its state (also right after it rebooted). */
  /** Called when a strip's own segments were changed in WLED (the cached list has them already). */
  onOwnSegmentsChanged(listener: (host: string) => void): () => void {
    this.ownSegmentListeners.add(listener);
    return () => this.ownSegmentListeners.delete(listener);
  }

  onSegments(listener: SegmentListener): () => void {
    this.segmentListeners.add(listener);
    return () => this.segmentListeners.delete(listener);
  }

  /** Drop the socket and cached catalog for a host (device deleted or host changed). */
  forget(host: string): void {
    const conn = this.connections.get(host);
    this.delays.delete(host);
    this.postFailing.delete(host);
    // a pending freeze would send to the host again, reopening its connection for good
    for (const [key, timer] of this.freezeTimers) {
      if (key.slice(0, key.lastIndexOf(":")) !== host) continue;
      clearTimeout(timer);
      this.freezeTimers.delete(key);
    }
    for (const [token, ping] of this.pings) if (ping.host === host) this.pings.delete(token);
    if (conn) {
      conn.closed = true;
      if (conn.retryTimer) clearTimeout(conn.retryTimer);
      if (conn.resendTimer) clearTimeout(conn.resendTimer);
      if (conn.overtakenTimer) clearTimeout(conn.overtakenTimer);
      conn.ws?.close();
      this.connections.delete(host);
    }
    this.catalogs.delete(host);
    this.catalogDevices.delete(host);
    this.reading.delete(host);
    this.seenSegments.delete(host);
  }

  /**
   * Ids of the strip's own segments (not the app's overlays), as the device last
   * reported them, else from its cached catalog; empty while neither is known.
   */
  ownSegmentIds(host: string): number[] {
    const segments = this.seenSegments.get(host) ?? this.catalogs.get(host)?.segments ?? [];
    return segments.filter((s) => !isAppSegment(s.name)).map((s) => s.id);
  }

  /** The device's effect catalog if it was fetched before (no request). */
  cachedCatalog(host: string): WledCatalog | undefined {
    return this.catalogs.get(host);
  }

  /** LED count of a strip not read since the app started, from its saved effect list. */
  savedLedCount(device: WledDevice): number | null {
    let count = this.savedLedCounts.get(device.id);
    if (count === undefined) {
      count = this.savedCatalog(device)?.ledCount ?? null;
      this.savedLedCounts.set(device.id, count); // asked for on every tick: the file is read once
    }
    return count;
  }

  async getCatalog(
    device: WledDevice,
    refresh: boolean | "segments" = false
  ): Promise<WledCatalog> {
    const cached = this.catalogs.get(device.host);
    if (cached && !refresh) return cached;
    // one read at a time per strip: it answers from a single JSON buffer
    const running = this.reading.get(device.host);
    if (running) return running;
    if (cached && refresh === "segments") {
      const { seg } = await this.getJson<SegmentList>(`http://${device.host}/json/state`);
      return { ...cached, segments: catalogSegments(seg) };
    }
    const read = this.readCatalog(device, cached).finally(() => {
      if (this.reading.get(device.host) === read) this.reading.delete(device.host);
    });
    this.reading.set(device.host, read);
    return read;
  }

  private async readCatalog(device: WledDevice, cached?: WledCatalog): Promise<WledCatalog> {
    // known, but not read so far: whoever asked got the saved copy or nothing
    const missed = !cached && this.catalogDevices.has(device.host);
    // before reading: the socket may open meanwhile, and tries again should this fail
    this.catalogDevices.set(device.host, device);
    try {
      const catalog = await this.fetchCatalog(device);
      // the palette colors could not be read this time: the ones known stay
      if (cached && !Object.keys(catalog.paletteDefs).length)
        catalog.paletteDefs = cached.paletteDefs;
      this.catalogs.set(device.host, catalog);
      this.saveCatalog(device, catalog);
      // checked on every fetch, whoever asks: a refresh that only replaced the cache
      // would leave regions on their old effect numbers (they follow names on this event)
      if (cached && catalogChanged(cached, catalog)) {
        this.logger.log(
          `WLED ${device.host}: catalog changed (effects ${cached.effects.length} -> ${catalog.effects.length}, LEDs ${cached.ledCount} -> ${catalog.ledCount})`
        );
        for (const listener of this.catalogListeners) listener(device.host, catalog);
      } else if (missed) {
        for (const listener of this.catalogListeners) listener(device.host, catalog);
      }
      return catalog;
    } catch (error) {
      // the strip is off (prepping songs at home): the last effect list it gave
      const saved = this.savedCatalog(device);
      if (!saved) throw error;
      this.logger.warn(
        `WLED ${device.host}: catalog not read (${(error as Error).message}), using the saved copy`
      );
      return { ...saved, offline: true };
    }
  }

  /**
   * Fetch a catalog asked for before again (the device reconnected: it may have
   * rebooted into new firmware, or was off then); getCatalog() tells the listeners
   * when it changed.
   */
  private async recheckCatalog(host: string, attempt = 1): Promise<void> {
    const device = this.catalogDevices.get(host);
    if (!device) return;
    // right after a reboot the WebSocket is often back before the HTTP API answers:
    // try again a few times instead of keeping the old list
    const retry = (why: string) => {
      if (attempt < CATALOG_RECHECK_ATTEMPTS) {
        setTimeout(() => void this.recheckCatalog(host, attempt + 1), CATALOG_RECHECK_DELAY_MS);
      } else this.logger.warn(`WLED ${host}: effect list not reloaded: ${why}`);
    };
    try {
      const fresh = await this.getCatalog(device, true);
      if (fresh.offline) return retry("no answer");
      // it answers again: what failed while it only had its socket back can go on
      const seen = fresh.segments.map((s) => ({ id: s.id, name: s.name ?? "" }));
      for (const listener of this.segmentListeners) listener(host, seen, true);
    } catch (err) {
      retry((err as Error).message);
    }
  }

  /** Folder for the strips' saved effect lists (app data), or null outside the app (tests). */
  private catalogDir(): string | null {
    try {
      const { app } = require("electron") as typeof import("electron");
      return path.join(app.getPath("userData"), "wled-catalogs");
    } catch {
      return null;
    }
  }

  private catalogFile(device: WledDevice): string | null {
    const dir = this.catalogDir();
    const key = (device.mac ?? device.id).replace(/[^a-zA-Z0-9_-]/g, "");
    return dir && key ? path.join(dir, `${key}.json`) : null;
  }

  /** Keeps a strip's effect list on disk, so editing works while the strip is off. */
  private saveCatalog(device: WledDevice, catalog: WledCatalog): void {
    this.savedLedCounts.set(device.id, catalog.ledCount);
    // a strip added by its address learns its MAC from this list, and is looked up by it then
    const file = this.catalogFile({ ...device, mac: device.mac ?? catalog.mac });
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(catalog));
    } catch (err) {
      this.logger.warn(`WLED ${device.host}: effect list not saved: ${(err as Error).message}`);
    }
  }

  /** The strip's effect list as last saved (checked: a damaged or outdated file counts as none), or null. */
  private savedCatalog(device: WledDevice): WledCatalog | null {
    const file = this.catalogFile(device);
    try {
      if (!file) return null;
      const parsed = WledCatalogSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** A strip's effect list, palettes and segments, read from its JSON API. */
  private async fetchCatalog(device: WledDevice): Promise<WledCatalog> {
    const base = `http://${device.host}/json`;
    // one at a time: WLED answers JSON from one buffer and refuses (503) requests that find it busy
    const effects = await this.getJson<string[]>(`${base}/eff`);
    // WLED before 0.14 doesn't have it (501)
    const fxdata = await this.getJson<string[]>(`${base}/fxdata`).catch((err: Error) => {
      if (!err.message.endsWith("HTTP 501")) throw err;
      return effects.map(() => "");
    });
    const palettes = await this.getJson<string[]>(`${base}/pal`);
    const si = await this.getJson<{
      state: SegmentList;
      info: {
        name: string;
        ver: string;
        mac?: string;
        leds: { count: number; maxseg?: number; matrix?: { w: number; h: number } };
      };
    }>(`${base}/si`);
    // Only the target fps is needed from the (large) config; tolerate failure.
    const fps = await this.getJson<{ hw?: { led?: { fps?: number } } }>(`${base}/cfg`)
      .then((cfg) => cfg.hw?.led?.fps ?? WLED_DEFAULT_FPS)
      .catch(() => WLED_DEFAULT_FPS);

    const catalog: WledCatalog = {
      name: si.info.name,
      ver: si.info.ver,
      mac: si.info.mac,
      ledCount: si.info.leds.count,
      // Same as WS2812FX::setTargetFps(); fps 0 = unlimited (MIN_FRAME_DELAY).
      frameTimeMs: fps > 0 ? Math.floor(1000 / fps) : WLED_MIN_FRAME_DELAY_MS,
      is2D: !!si.info.leds.matrix,
      effects,
      fxdata,
      palettes,
      segments: catalogSegments(si.state.seg),
      maxSegments: si.info.leds.maxseg ?? WLED_DEFAULT_MAX_SEGMENTS,
      paletteDefs: await this.getPaletteDefs(base)
    };
    return catalog;
  }

  /**
   * Mute/unmute the physical LED output of these hosts. Effects keep rendering
   * (live view still works). The flag also rides along with every state message,
   * so a device that rebooted picks it up again. Needs the festival_fx usermod;
   * stock WLED ignores it.
   */
  setMuted(hosts: string[], muted: boolean): void {
    this.muted = muted;
    for (const host of hosts) this.send(host, {});
  }

  isMuted(): boolean {
    return this.muted;
  }

  private send(
    host: string,
    payload: Record<string, unknown>,
    at: number = performance.now()
  ): void {
    const conn = this.getConnection(host);
    const command = { payload, at, sentAt: at };
    if (at - conn.streamedAt < LATE_PACKET_MS) this.repeatOvertaking(conn);
    if (conn.ws?.readyState === WebSocket.OPEN) return this.sendOverSocket(conn, conn.ws, command);
    conn.posts = withCommand(conn.posts, command);
    this.startPosts(conn);
  }

  /** The commands that ended the stream once more, unless it goes on. */
  private repeatOvertaking(conn: Connection): void {
    const endedAt = conn.streamedAt;
    if (conn.overtakenTimer) clearTimeout(conn.overtakenTimer);
    conn.overtakenTimer = setTimeout(() => {
      conn.overtakenTimer = null;
      if (conn.streamedAt !== endedAt || conn.ws?.readyState !== WebSocket.OPEN) return;
      const commands = conn.recent.filter((c) => c.at >= endedAt);
      // out of the stream first: leaving it puts back the blend mode a darkening layer had before
      const segs = commands.flatMap((c) => (c.payload.seg as { id: number }[] | undefined) ?? []);
      if (segs.length)
        this.sendOverSocket(conn, conn.ws, {
          payload: { seg: segs.map(({ id }) => ({ id })), v: false },
          at: performance.now(),
          sentAt: 0
        });
      for (const command of commands) this.sendOverSocket(conn, conn.ws, command);
    }, LATE_PACKET_MS);
  }

  private startPosts(conn: Connection): void {
    conn.posting ??= this.post(conn).finally(() => {
      conn.posting = null;
      if (conn.posts.length && !conn.closed) this.startPosts(conn);
    });
  }

  private bodyOf({ payload, at }: Command): string {
    // master power too: segments switched on light nothing on a device switched off
    // (power button, boot state); the app's own "off" is the mute
    return JSON.stringify({
      on: true,
      ...payload,
      // the song went on while the command waited
      ...(typeof payload.tb === "number" && {
        tb: payload.tb + Math.round(performance.now() - at)
      }),
      fmute: this.muted
    });
  }

  private sendOverSocket(conn: Connection, ws: WebSocket, command: Command): void {
    ws.send(this.bodyOf(command));
    const now = performance.now();
    command.sentAt = now;
    const recent = conn.recent.filter((r) => now - r.sentAt < WS_RESEND_WINDOW_MS);
    conn.recent = withCommand(recent, command);
  }

  /**
   * Sends the waiting commands over HTTP, one at a time: side by side they can overtake each
   * other. One the strip is too busy for (503) is sent again; one it didn't take within
   * WLED_HTTP_TIMEOUT_MS is dropped.
   */
  private async post(conn: Connection): Promise<void> {
    const { host } = conn;
    while (conn.posts.length && !conn.closed) {
      const command = conn.posts[0];
      let busy = false;
      if (performance.now() - command.at < WLED_HTTP_TIMEOUT_MS) {
        try {
          const res = await fetch(`http://${host}/json/state`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: this.bodyOf(command),
            signal: AbortSignal.timeout(WLED_HTTP_TIMEOUT_MS)
          });
          busy = res.status === 503;
          if (res.ok) this.owedOffs.answered(host, performance.now(), [command.at, command.at]);
          if (this.postFailing.delete(host)) this.logger.log(`WLED ${host}: reachable again`);
        } catch (err) {
          if (!this.postFailing.has(host) && !conn.closed) {
            this.postFailing.add(host);
            this.logger.warn(
              `WLED ${host}: state POST failed: ${(err as Error).message} (offline? not repeated)`
            );
          }
        }
      }
      if (busy) await new Promise((resolve) => setTimeout(resolve, WLED_BUSY_RETRY_MS));
      else conn.posts = conn.posts.filter((c) => c !== command);
    }
  }

  private getConnection(host: string): Connection {
    let conn = this.connections.get(host);
    if (!conn) {
      conn = {
        host,
        ws: null,
        retryMs: WLED_WS_RETRY_MIN_MS,
        retryTimer: null,
        closed: false,
        live: false,
        streamPort: null,
        streamAudio: false,
        streamAhead: false,
        windows: false,
        glides: false,
        showBytes: 0,
        recent: [],
        posts: [],
        posting: null,
        resends: 0,
        resendTimer: null,
        streamedAt: -Infinity,
        switchedOff: false,
        overtakenTimer: null,
        openedAt: 0,
        wsPings: [],
        unanswered: 0
      };
      this.connections.set(host, conn);
      this.open(conn);
    }
    return conn;
  }

  private open(conn: Connection): void {
    if (conn.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://${conn.host}/ws`);
    } catch (err) {
      this.logger.warn(`WLED ${conn.host}: invalid WebSocket URL: ${(err as Error).message}`);
      return;
    }
    conn.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("open", () => {
      conn.retryMs = WLED_WS_RETRY_MIN_MS;
      conn.resends = 0;
      conn.openedAt = performance.now();
      conn.wsPings = [];
      this.owedOffs.answered(conn.host, performance.now());
      this.logger.log(`WLED ${conn.host}: WebSocket connected`);
      if (conn.live) ws.send(JSON.stringify({ lv: true }));
      // those still waiting go first: sent over HTTP they would undo what follows over the socket
      const now = performance.now();
      const waiting = conn.posts.filter((c) => now - c.at < WLED_HTTP_TIMEOUT_MS);
      conn.posts = [];
      for (const command of waiting) this.sendOverSocket(conn, ws, command);
      void this.recheckCatalog(conn.host);
    });
    // Text messages are state echoes (read for stream support); binary ones are live LED frames.
    ws.addEventListener("message", (event) => {
      if (event.data === WS_DROPPED) return this.resendDropped(conn);
      if (event.data === "pong") {
        const sentAt = conn.wsPings.shift();
        // what it dropped as busy is still to be sent again
        const took = sentAt !== undefined && !conn.resendTimer;
        const upToPing: [number, number] | null = took ? [conn.openedAt, sentAt] : null;
        return this.owedOffs.answered(conn.host, performance.now(), upToPing);
      }
      if (typeof event.data === "string") {
        conn.resends = 0; // a command went through
        return this.readState(conn, event.data);
      }
      if (!(event.data instanceof ArrayBuffer) || this.liveListeners.size === 0) return;
      const leds = parseLiveFrame(event.data);
      if (leds) for (const listener of this.liveListeners) listener(conn.host, leds);
    });
    ws.addEventListener("close", () => {
      if (conn.ws !== ws) return; // replaced already (see pingAll)
      conn.ws = null;
      // The UDP stream keeps going: it doesn't need the WebSocket, and stopping it
      // would put the strip in its failsafe look after 2 s of a Wi-Fi hiccup. The
      // state on reconnecting tells whether the device (new firmware?) still has it.
      if (conn.closed) return;
      // Exponential backoff so an offline device doesn't spin the event loop.
      conn.retryTimer = setTimeout(() => this.open(conn), conn.retryMs);
      conn.retryMs = Math.min(conn.retryMs * 2, WLED_WS_RETRY_MAX_MS);
    });
    // Errors are always followed by "close", which handles the retry.
    ws.addEventListener("error", () => undefined);
  }

  /**
   * WLED dropped a command (WS_DROPPED): sends the recent ones again, in order, once
   * things calm down. None sent lately: it was the state it sends on connecting, without
   * which the strip gets no stream, so that is asked for.
   */
  private resendDropped(conn: Connection): void {
    if (conn.resendTimer) return;
    const streams = conn.streamPort !== null;
    const recent = () => {
      const now = performance.now();
      return conn.recent.filter(
        (r) =>
          now - r.sentAt < WS_RESEND_WINDOW_MS + WS_RESEND_DELAY_MS &&
          !(streams && now - r.at > FEST_RESEND_MAX_MS)
      );
    };
    if (streams && conn.resends > 0 && !recent().length) return;
    const delayMs = recent().length
      ? Math.min(WS_RESEND_DELAY_MS * 2 ** conn.resends, WS_STATE_RETRY_MS)
      : WS_STATE_RETRY_MS;
    conn.resends++;
    conn.resendTimer = setTimeout(() => {
      conn.resendTimer = null;
      const ws = conn.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const dropped = recent();
      if (!dropped.length) return ws.send(JSON.stringify({ v: true }));
      this.logger.debug(
        `WLED ${conn.host}: a command was dropped (busy), resending ${dropped.length}`
      );
      for (const command of dropped) this.sendOverSocket(conn, ws, command);
    }, delayMs);
  }

  /** Pick the stream port out of a state message; messages without a state are acks. */
  private readState(conn: Connection, text: string): void {
    let msg: {
      state?: {
        on?: unknown;
        fudp?: unknown;
        faud?: unknown;
        fahead?: unknown;
        fshow?: unknown;
        fwin?: unknown;
        fglide?: unknown;
        seg?: { id: number; start?: number; stop?: number; n?: string }[];
      };
    };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg.state) return;
    const port = typeof msg.state.fudp === "number" ? msg.state.fudp : null;
    if (port !== conn.streamPort)
      this.logger.log(
        `WLED ${conn.host}: UDP state stream ${port ? `on port ${port}` : "unavailable"}`
      );
    conn.streamPort = port;
    conn.switchedOff = msg.state.on === false;
    conn.streamAudio = msg.state.faud === 1;
    conn.streamAhead = msg.state.fahead === 1;
    conn.windows = msg.state.fwin === 1;
    conn.glides = msg.state.fglide === 1;
    conn.showBytes = typeof msg.state.fshow === "number" ? msg.state.fshow : 0;
    const segments = msg.state.seg;
    if (Array.isArray(segments)) {
      const seen = segments.map((s) => ({ id: s.id, name: s.n ?? "" }));
      this.seenSegments.set(conn.host, seen);
      this.followOwnSegments(conn.host, segments);
      for (const listener of this.segmentListeners) listener(conn.host, seen);
    }
  }

  /** The strip's own segments were cut anew in WLED (split, moved, deleted): the cached list follows. */
  private followOwnSegments(
    host: string,
    reported: { id: number; start?: number; stop?: number; n?: string }[]
  ): void {
    const cached = this.catalogs.get(host);
    if (!cached || reported.some((s) => s.start === undefined || s.stop === undefined)) return;
    const segments = reported.map((s) => ({
      id: s.id,
      start: s.start!,
      stop: s.stop!,
      name: s.n ?? ""
    }));
    const own = (list: WledCatalog["segments"]) =>
      list
        .filter((s) => !isAppSegment(s.name))
        .map((s) => `${s.id}:${s.start}-${s.stop}`)
        .sort()
        .join();
    if (own(segments) === own(cached.segments)) return;
    const catalog = { ...cached, segments };
    this.catalogs.set(host, catalog);
    this.logger.log(`WLED ${host}: its segments were changed`);
    for (const listener of this.ownSegmentListeners) listener(host);
    for (const listener of this.catalogListeners) listener(host, catalog);
  }

  /** All pages of `/json/palx` (palette colors); optional, so failures give an empty map. */
  private async getPaletteDefs(base: string): Promise<WledCatalog["paletteDefs"]> {
    type Page = { m: number; p: WledCatalog["paletteDefs"] };
    try {
      const first = await this.getJson<Page>(`${base}/palx?page=0`);
      const defs = { ...first.p };
      for (let page = 1; page <= first.m; page++) {
        Object.assign(defs, (await this.getJson<Page>(`${base}/palx?page=${page}`)).p);
      }
      return defs;
    } catch (err) {
      this.logger.warn(`WLED palette colors unavailable: ${(err as Error).message}`);
      return {};
    }
  }

  /** Time for the device to render the new settings before freezing (see WLED_FREEZE_FRAMES). */
  private freezeDelayMs(host: string): number {
    const frameMs = this.catalogs.get(host)?.frameTimeMs ?? WLED_DEFAULT_FRAME_MS;
    return WLED_FREEZE_FRAMES * frameMs + WLED_FREEZE_MARGIN_MS;
  }

  private async getJson<T>(url: string, attempt = 1): Promise<T> {
    const res = await fetch(url, { signal: AbortSignal.timeout(WLED_HTTP_TIMEOUT_MS) });
    // 503: WLED's JSON buffer was busy (e.g. sending a state echo over the WebSocket)
    if (res.status === 503 && attempt < WLED_BUSY_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, WLED_BUSY_RETRY_MS));
      return this.getJson<T>(url, attempt + 1);
    }
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    try {
      return (await res.json()) as T;
    } catch (error) {
      // WLED sometimes closes a large response (/json/fxdata, ~17 KB) early: the body is a cut-off prefix
      if (!(error instanceof SyntaxError) || attempt >= WLED_BUSY_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, WLED_BUSY_RETRY_MS));
      return this.getJson<T>(url, attempt + 1);
    }
  }

  onModuleDestroy(): void {
    for (const host of [...this.connections.keys()]) this.forget(host);
    clearInterval(this.pingTimer);
    this.udp?.close();
    this.udp = null;
  }
}
