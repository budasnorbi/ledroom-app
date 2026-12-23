import type { StripWindow } from "./canvas";
import { WledEffect } from "./led.types";

/**
 * Binary segment-state packet for the festival_fx usermod's UDP receiver
 * (usermods/festival_fx: applyStatePacket). Little endian:
 *
 *   header (10 bytes): "LRF2" / "LRF3" / "LRF4", sequence (u32), flags (u8, bit 0 = output muted), segment count (u8)
 *   per segment (LRF2: 29 bytes, LRF3: 32 bytes, LRF4: 38 bytes):
 *     0 id  1 on  2 fx  3 sx  4 ix  5 c1  6 c2  7 c3
 *     8 options (bit 0-2 = o1-o3, bit 3 = reverse, bit 4 = hold, bit 5 = multiply blend)  9 pal
 *     10 bri high byte (segment opacity, 16 bit with byte 28)
 *     11-19 col 1-3 (RGB)
 *     20-23 cycle length in us (i32; 0 = no cycle clock, negative = runs backwards)
 *     24-27 cycle position (Q16.16 cycles) at arrival
 *     28 bri low byte
 *     from LRF3:
 *     29 audio slot the brightness follows (NO_AUDIO = none)  30 its amount  31 its floor (0..255 = 0..1)
 *     from LRF4 (firmware reporting `fwin`), the segment's window of the scene canvas (canvas.ts):
 *     32 from (u16)  34 to (u16)  36 canvas length (u16; 0 = none, the segment plays the whole effect)
 *   from LRF3, audio block after the segments: slots (u8), frames (u8), step ms (u8),
 *   then per slot `frames` levels (0..255), the first for the moment of arrival.
 *   Optional lookahead block after it (firmware reporting `fahead`): sender time (u32 ms),
 *   entry count (u8), per entry: due in ms after the sender time (u16) + a segment
 *   block. The device applies each entry on its own when due, so a region switch lands on
 *   time even if the packets around it are late; firmware without it ignores the block.
 *
 * The app no longer streams audio (the brightness follow was removed): LRF3 goes
 * out with every segment on NO_AUDIO and an empty audio block, which also clears
 * a follow a strip still had from an older app version.
 */
/** Packet format a device takes: LRF2, LRF3 or LRF4. */
export type StreamFormat = 2 | 3 | 4;
const HEADER_BYTES = 10;
const SEGMENT_BYTES: Record<StreamFormat, number> = { 2: 29, 3: 32, 4: 38 };
const AUDIO_HEADER_BYTES = 3;
const FLAG_MUTED = 0x01;
const OPT_REVERSE = 0x08;
const OPT_HOLD = 0x10;
const OPT_MULTIPLY = 0x20;
/** The segment count is one byte. */
const MAX_SEGMENTS = 255;
/** No audio slot (no brightness follow). */
export const NO_AUDIO = 0xff;
/** Step byte of the empty audio block (any value: there are no levels). */
const AUDIO_STEP_MS = 10;
const AHEAD_HEADER_BYTES = 5;

export interface StreamSegment {
  segId: number;
  /** Omit to switch the segment off. */
  effect?: WledEffect;
  /** Cycle clock of clock effects: length and the position the device should be at on arrival. */
  clock?: { periodMs: number; position: number };
  hold?: boolean;
  /** Play the segment backwards (a mirrored strip, see variation.ts). */
  reverse?: boolean;
  /** Blend the segment onto the ones under it with multiply (a darkening layer). */
  multiply?: boolean;
  /** The part of the scene canvas the segment shows (LRF4); none: the whole effect. */
  window?: StripWindow;
  /** The segment's next state and how long (ms) after this one shows it is due (lookahead block). */
  next?: { inMs: number; state: StreamSegment };
}

/**
 * The packet for `segments` in the newest `format` the firmware takes.
 * `senderMs` (the sender's monotonic clock, ms) adds the lookahead block with the
 * segments' `next` states (from LRF3).
 */
export function encodeStatePacket(
  seq: number,
  muted: boolean,
  segments: StreamSegment[],
  format: StreamFormat = 2,
  senderMs?: number
): Buffer {
  const count = Math.min(segments.length, MAX_SEGMENTS);
  const segBytes = SEGMENT_BYTES[format];
  const aheadBytes = 2 + segBytes;
  const ahead =
    format > 2 && senderMs !== undefined
      ? segments.slice(0, count).flatMap((s) => (s.next ? [s.next] : []))
      : null;
  const audioAt = HEADER_BYTES + count * segBytes;
  const aheadAt = audioAt + (format > 2 ? AUDIO_HEADER_BYTES : 0);
  const buf = Buffer.alloc(aheadAt + (ahead ? AHEAD_HEADER_BYTES + ahead.length * aheadBytes : 0));
  buf.write(`LRF${format}`, 0, "ascii");
  buf.writeUInt32LE(seq >>> 0, 4);
  buf[8] = muted ? FLAG_MUTED : 0;
  buf[9] = count;
  for (let i = 0; i < count; i++)
    writeSegment(buf, HEADER_BYTES + i * segBytes, segments[i], format);
  // the empty audio block: no slots, no frames
  if (format > 2) buf[audioAt + 2] = AUDIO_STEP_MS;
  if (ahead) {
    buf.writeUInt32LE(Math.round(senderMs!) >>> 0, aheadAt);
    buf[aheadAt + 4] = ahead.length;
    ahead.forEach(({ inMs, state }, i) => {
      const o = aheadAt + AHEAD_HEADER_BYTES + i * aheadBytes;
      buf.writeUInt16LE(Math.max(0, Math.min(0xffff, Math.round(inMs))), o);
      writeSegment(buf, o + 2, state, format);
    });
  }
  return buf;
}

function writeSegment(buf: Buffer, o: number, segment: StreamSegment, format: StreamFormat): void {
  const { segId, effect: e, clock, hold, reverse, multiply, window } = segment;
  buf[o] = segId;
  if (format > 2) buf[o + 29] = NO_AUDIO;
  if (!e) return; // on = 0
  buf[o + 1] = 1;
  // curves give fractional values; Uint8Array would wrap instead of clamping
  buf[o + 2] = byte(e.fx);
  buf[o + 3] = byte(e.sx);
  buf[o + 4] = byte(e.ix);
  buf[o + 5] = byte(e.c1);
  buf[o + 6] = byte(e.c2);
  buf[o + 7] = byte(e.c3);
  buf[o + 8] =
    (e.o1 ? 1 : 0) |
    (e.o2 ? 2 : 0) |
    (e.o3 ? 4 : 0) |
    (reverse ? OPT_REVERSE : 0) |
    (hold ? OPT_HOLD : 0) |
    (multiply ? OPT_MULTIPLY : 0);
  buf[o + 9] = byte(e.pal);
  // 16 bit: curves fade in finer steps than the 0-255 value (16 bit LEDs show them)
  const bri = Math.max(0, Math.min(65535, Math.round((e.bri ?? 255) * 257)));
  buf[o + 10] = bri >> 8;
  buf[o + 28] = bri & 0xff;
  e.col.forEach((rgb, c) => buf.set(rgb.map(byte), o + 11 + c * 3));
  if (clock) {
    const us = Math.max(1000, Math.min(2 ** 31 - 1, Math.round(Math.abs(clock.periodMs) * 1000)));
    buf.writeInt32LE(clock.periodMs < 0 ? -us : us, o + 20);
    buf.writeInt32LE(Math.round(clock.position * 65536) | 0, o + 24);
  }
  if (format === 4 && window) {
    buf.writeUInt16LE(window.from, o + 32);
    buf.writeUInt16LE(window.to, o + 34);
    buf.writeUInt16LE(window.total, o + 36);
  }
}

const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

/** Segment block of an uploaded show: with windows (LRF4) for a firmware that takes them. */
export type ShowFormat = 3 | 4;

/** One segment's state as a segment block (uploaded shows). */
export function encodeSegmentBlock(segment: StreamSegment, format: ShowFormat = 3): Buffer {
  const buf = Buffer.alloc(SEGMENT_BYTES[format]);
  writeSegment(buf, 0, segment, format);
  return buf;
}

/**
 * Uploaded show (festival_fx SHOW_SLOTS, HTTP POST /fshow): "LRS1" (LRF3 segment
 * blocks) or "LRS2" (LRF4 ones), deck (u8), 3
 * reserved, show hash (u32), keyframe count (u32), then per keyframe the song time
 * (f32 ms) and its segment block, sorted by time. A segment's state at song time t
 * is its last keyframe at or before t.
 */
export const SHOW_HEADER_BYTES = 16;
export const showFrameBytes = (format: ShowFormat): number => 4 + SEGMENT_BYTES[format];

export function encodeShowUpload(
  deck: number,
  hash: number,
  frames: { ms: number; block: Buffer }[],
  format: ShowFormat = 3
): Buffer {
  const frameBytes = showFrameBytes(format);
  const buf = Buffer.alloc(SHOW_HEADER_BYTES + frames.length * frameBytes);
  buf.write(format === 4 ? "LRS2" : "LRS1", 0, "ascii");
  buf[4] = deck;
  buf.writeUInt32LE(hash >>> 0, 8);
  buf.writeUInt32LE(frames.length, 12);
  frames.forEach(({ ms, block }, i) => {
    const o = SHOW_HEADER_BYTES + i * frameBytes;
    buf.writeFloatLE(ms, o);
    block.copy(buf, o + 4);
  });
  return buf;
}

/** Where a deck with an uploaded show is (see encodeTimePacket). */
export interface ShowTime {
  deck: number;
  hash: number;
  playing: boolean;
  /** 0..1: the show's brightness is scaled by it (fader and EQ). */
  level: number;
  /** Song time (ms, the show's time line) the device should be at when the packet arrives. */
  songMs: number;
  /** Playback speed: 1 = the song's own tempo. */
  rate: number;
}

const TIME_HEADER_BYTES = 9;
const TIME_ENTRY_BYTES = 16;

/**
 * Time packet: "LRT1", sequence (u32, shared with the state packets), deck count (u8),
 * per deck: deck (u8), flags (u8, bit 0 = playing), level (u16), show hash (u32),
 * song time (f32 ms), rate (f32). Decks left out stop driving their segments.
 */
export function encodeTimePacket(seq: number, decks: ShowTime[]): Buffer {
  const count = Math.min(decks.length, 255);
  const buf = Buffer.alloc(TIME_HEADER_BYTES + count * TIME_ENTRY_BYTES);
  buf.write("LRT1", 0, "ascii");
  buf.writeUInt32LE(seq >>> 0, 4);
  buf[8] = count;
  for (let i = 0; i < count; i++) {
    const d = decks[i];
    const o = TIME_HEADER_BYTES + i * TIME_ENTRY_BYTES;
    buf[o] = d.deck;
    buf[o + 1] = d.playing ? 1 : 0;
    buf.writeUInt16LE(Math.round(Math.max(0, Math.min(1, d.level)) * 65535), o + 2);
    buf.writeUInt32LE(d.hash >>> 0, o + 4);
    buf.writeFloatLE(d.songMs, o + 8);
    buf.writeFloatLE(d.rate, o + 12);
  }
  return buf;
}
