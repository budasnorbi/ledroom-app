import { WledEffect } from "./led.types";

/**
 * Binary segment-state packet for the festival_fx usermod's UDP receiver
 * (usermods/festival_fx: applyStatePacket). Little endian:
 *
 *   header (10 bytes): "LRF2" / "LRF3", sequence (u32), flags (u8, bit 0 = output muted), segment count (u8)
 *   per segment (LRF2: 29 bytes, LRF3: 32 bytes):
 *     0 id  1 on  2 fx  3 sx  4 ix  5 c1  6 c2  7 c3
 *     8 options (bit 0-2 = o1-o3, bit 3 = reverse, bit 4 = hold, bit 5 = multiply blend)  9 pal
 *     10 bri high byte (segment opacity, 16 bit with byte 28)
 *     11-19 col 1-3 (RGB)
 *     20-23 cycle length in us (i32; 0 = no cycle clock, negative = runs backwards)
 *     24-27 cycle position (Q16.16 cycles) at arrival
 *     28 bri low byte
 *     LRF3 only:
 *     29 audio slot the brightness follows (NO_AUDIO = none)  30 its amount  31 its floor (0..255 = 0..1)
 *   LRF3 audio block after the segments: slots (u8), frames (u8), step ms (u8),
 *   then per slot `frames` levels (0..255), the first for the moment of arrival.
 */
const MAGIC_V2 = [0x4c, 0x52, 0x46, 0x32]; // "LRF2"
const MAGIC_V3 = [0x4c, 0x52, 0x46, 0x33]; // "LRF3"
const HEADER_BYTES = 10;
const SEGMENT_BYTES = 29;
const SEGMENT3_BYTES = 32;
const AUDIO_HEADER_BYTES = 3;
const FLAG_MUTED = 0x01;
const OPT_REVERSE = 0x08;
const OPT_HOLD = 0x10;
const OPT_MULTIPLY = 0x20;
/** The segment count is one byte. */
const MAX_SEGMENTS = 255;
/** No audio slot (no brightness follow). */
export const NO_AUDIO = 0xff;
/** Audio slots and frames a packet carries at most (festival_fx: MAX_AUDIO_SLOTS, MAX_AUDIO_FRAMES). */
export const MAX_AUDIO_SLOTS = 8;
export const MAX_AUDIO_FRAMES = 16;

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
  /** Audio slot (of the packet's StreamAudio) its brightness follows. */
  audio?: { bri: { slot: number; amount: number; floor: number } };
}

/** The audio levels of a packet: per slot the coming levels (0..255), `stepMs` apart. */
export interface StreamAudio {
  stepMs: number;
  slots: Uint8Array[];
}

/**
 * The packet for `segments`: LRF3 with the audio block when `audio` is given (a
 * firmware that takes it), else LRF2 (audio left out).
 */
export function encodeStatePacket(
  seq: number,
  muted: boolean,
  segments: StreamSegment[],
  audio?: StreamAudio
): Buffer {
  const count = Math.min(segments.length, MAX_SEGMENTS);
  const segBytes = audio ? SEGMENT3_BYTES : SEGMENT_BYTES;
  const slots = audio ? audio.slots.slice(0, MAX_AUDIO_SLOTS) : [];
  const frames = Math.min(MAX_AUDIO_FRAMES, ...slots.map((s) => s.length));
  const audioBytes = audio ? AUDIO_HEADER_BYTES + slots.length * frames : 0;
  const buf = Buffer.alloc(HEADER_BYTES + count * segBytes + audioBytes);
  buf.set(audio ? MAGIC_V3 : MAGIC_V2, 0);
  buf.writeUInt32LE(seq >>> 0, 4);
  buf[8] = muted ? FLAG_MUTED : 0;
  buf[9] = count;
  for (let i = 0; i < count; i++) {
    const { segId, effect: e, clock, hold, reverse, multiply } = segments[i];
    const o = HEADER_BYTES + i * segBytes;
    buf[o] = segId;
    if (audio) buf[o + 29] = NO_AUDIO;
    if (!e) continue; // on = 0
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
    const follow = segments[i].audio?.bri;
    if (audio && follow && follow.slot < slots.length) {
      buf[o + 29] = follow.slot;
      buf[o + 30] = byte(follow.amount * 255);
      buf[o + 31] = byte(follow.floor * 255);
    }
  }
  if (audio) {
    const a = HEADER_BYTES + count * segBytes;
    buf[a] = slots.length;
    buf[a + 1] = slots.length ? frames : 0;
    buf[a + 2] = byte(audio.stepMs);
    slots.forEach((levels, s) =>
      buf.set(levels.subarray(0, frames), a + AUDIO_HEADER_BYTES + s * frames)
    );
  }
  return buf;
}

const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
