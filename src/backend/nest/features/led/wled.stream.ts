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

/** A keyframe of an uploaded show; `glides`: straight on to the segment's next one. */
export interface ShowFrame {
  ms: number;
  block: Buffer;
  glides?: boolean;
}

/** Block bytes that glide (speed, intensity, custom 1-3, colors); the opacity too, as 16 bit. */
const GLIDE_BYTES = [3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17, 18, 19];
/** Bytes that must be the same for two states to look the same, whatever glides. */
const FIXED_BYTES = [0, 1, 2, 8, 9, 29, 30, 31, 32, 33, 34, 35, 36, 37];
/** Clock position error (cycles) nobody sees: 1/200 of a cycle. */
const GLIDE_POSITION = 65536 / 200;

const opacityOf = (block: Buffer) => (block[10] << 8) | block[28];

/** The state `ms` after `block` when nothing changes but the running clock. */
export function holdBlock(block: Buffer, ms: number): Buffer {
  const out = Buffer.from(block);
  const periodUs = block.readInt32LE(20);
  if (periodUs && !(block[8] & OPT_HOLD))
    out.writeInt32LE((block.readInt32LE(24) + Math.round((ms * 1000 * 65536) / periodUs)) | 0, 24);
  return out;
}

/**
 * What the strip shows at share `u` of the way from keyframe `a` to `b`, `ms` after `a`
 * (festival_fx showGlide()): the clock, effect and options are `a`'s.
 */
export function glideBlock(a: Buffer, b: Buffer, u: number, ms: number): Buffer {
  const out = holdBlock(a, ms);
  for (const i of GLIDE_BYTES) out[i] = Math.round(a[i] + (b[i] - a[i]) * u);
  const from = opacityOf(a);
  const opacity = Math.round(from + (opacityOf(b) - from) * u);
  out[10] = opacity >> 8;
  out[28] = opacity & 0xff;
  return out;
}

/**
 * Whether two states look the same: values at most one step apart (opacity: 2 %, the
 * eye's limit, as it has 16 bits). `values`: the gliding ones only.
 */
export function sameGlide(a: Buffer, b: Buffer, values = false): boolean {
  const oa = opacityOf(a);
  const ob = opacityOf(b);
  if (Math.abs(oa - ob) > Math.max(16, Math.max(oa, ob) * 0.02)) return false;
  if (GLIDE_BYTES.some((i) => Math.abs(a[i] - b[i]) > 1)) return false;
  if (values) return true;
  if (FIXED_BYTES.some((i) => (a[i] ?? 0) !== (b[i] ?? 0))) return false;
  // the cycle length: its effect is the position, so a drifting one (direction curve) may differ a bit
  const pa = a.readInt32LE(20);
  const pb = b.readInt32LE(20);
  return (
    Math.sign(pa) === Math.sign(pb) &&
    Math.abs(pa - pb) <= Math.abs(pa) * 0.05 &&
    Math.abs((a.readInt32LE(24) - b.readInt32LE(24)) | 0) <= GLIDE_POSITION
  );
}

/** Keyframe of a gliding show (see encodeGlideShow). */
export const GLIDE_FRAME_BYTES = 16;
export const GLIDE_HEADER_BYTES = SHOW_HEADER_BYTES + 4;
/** The segment mask holds this many segments. */
export const GLIDE_MAX_SEGMENTS = 32;
/** Bit of a keyframe's look number: glides to the segment's next keyframe. */
const FRAME_GLIDES = 0x8000;

/**
 * Uploaded show for firmware that glides between keyframes (`fglide`): "LRS3", the
 * header as in encodeShowUpload, look count (u32), the keyframes sorted by time, then
 * the looks. A keyframe: song time (f32 ms), the segments it is for (u32, bit = segment
 * id), its look (u16; bit 15: runs in straight lines to the segment's next keyframe),
 * opacity (u16), clock position (i32, 1/65536 cycles). A look: an LRF4 segment block
 * with id, opacity and clock position 0. Kept apart as most keyframes only move the
 * brightness.
 */
export function encodeGlideShow(
  deck: number,
  hash: number,
  frames: (ShowFrame & { segments: number })[]
): Buffer {
  const looks = new Map<string, number>();
  const blocks: Buffer[] = [];
  const keyframes = Buffer.alloc(frames.length * GLIDE_FRAME_BYTES);
  frames.forEach(({ ms, block, glides, segments }, i) => {
    const look = Buffer.from(block);
    look[0] = look[10] = look[28] = 0;
    look.writeInt32LE(0, 24);
    const key = look.toString("latin1");
    let n = looks.get(key);
    if (n === undefined) {
      looks.set(key, (n = blocks.length));
      blocks.push(look);
    }
    const o = i * GLIDE_FRAME_BYTES;
    keyframes.writeFloatLE(ms, o);
    keyframes.writeUInt32LE(segments >>> 0, o + 4);
    keyframes.writeUInt16LE((n & (FRAME_GLIDES - 1)) | (glides ? FRAME_GLIDES : 0), o + 8);
    keyframes.writeUInt16LE(opacityOf(block), o + 10);
    keyframes.writeInt32LE(block.readInt32LE(24), o + 12);
  });
  const header = Buffer.alloc(GLIDE_HEADER_BYTES);
  header.write("LRS3", 0, "ascii");
  header[4] = deck;
  header.writeUInt32LE(hash >>> 0, 8);
  header.writeUInt32LE(frames.length, 12);
  header.writeUInt32LE(blocks.length, 16);
  return Buffer.concat([header, keyframes, ...blocks]);
}

/** The keyframes of an encodeGlideShow() body, as the strip reads them. */
export function decodeGlideShow(body: Buffer): (ShowFrame & { segments: number })[] {
  const count = body.readUInt32LE(12);
  const looksAt = GLIDE_HEADER_BYTES + count * GLIDE_FRAME_BYTES;
  return Array.from({ length: count }, (_, i) => {
    const o = GLIDE_HEADER_BYTES + i * GLIDE_FRAME_BYTES;
    const look = body.readUInt16LE(o + 8);
    const at = looksAt + (look & (FRAME_GLIDES - 1)) * SEGMENT_BYTES[4];
    const block = Buffer.from(body.subarray(at, at + SEGMENT_BYTES[4]));
    const opacity = body.readUInt16LE(o + 10);
    block[10] = opacity >> 8;
    block[28] = opacity & 0xff;
    block.writeInt32LE(body.readInt32LE(o + 12), 24);
    return {
      ms: body.readFloatLE(o),
      block,
      glides: (look & FRAME_GLIDES) !== 0,
      segments: body.readUInt32LE(o + 4)
    };
  });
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
