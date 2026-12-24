import path from "path";

/** rekordbox `FileType`s without an MP3 encoder delay: M4A, FLAC, WAV, AIFF. */
const NO_DELAY_FILE_TYPES = [4, 5, 11, 12];
const NO_DELAY_EXTENSIONS = [".m4a", ".mp4", ".aac", ".flac", ".wav", ".aif", ".aiff"];

/**
 * Whether a file's decoded audio starts late by the MP3 encoder delay. Only MP3s
 * do: shifting the beat grid of a WAV or AIFF by it puts every beat ~13 ms off.
 * The file's extension counts as well as rekordbox's type, which may be missing.
 */
export const hasEncoderDelay = (filePath: string, fileType: number | null): boolean =>
  !(fileType !== null && NO_DELAY_FILE_TYPES.includes(fileType)) &&
  !NO_DELAY_EXTENSIONS.includes(path.extname(filePath).toLowerCase());

/** Samples the encoder puts in front of the audio (LAME and most others). */
const ENCODER_DELAY_SAMPLES = 576;

/** Where the Xing / Info tag sits in an MP3's first frame, and how many samples a frame holds. */
export interface FirstFrame {
  /** Offset of the 4-byte tag from the frame's start. */
  tagOffset: number;
  samplesPerFrame: number;
}

/** A stereo MPEG-1 frame without CRC: by far the most common, and the guess for unreadable headers. */
export const DEFAULT_FIRST_FRAME: FirstFrame = { tagOffset: 36, samplesPerFrame: 1152 };

/**
 * Reads an MPEG audio frame header (its first 4 bytes). The tag follows the
 * header (4 bytes) and the side info, whose size depends on the MPEG version and on
 * mono / stereo: 32 or 17 bytes for MPEG-1, 17 or 9 for MPEG-2 and 2.5. A CRC does not
 * move it: encoders and decoders (LAME, ffmpeg) leave it at the place without one. Null when the bytes are no Layer III frame header.
 */
export function firstFrame(header: Uint8Array): FirstFrame | null {
  if (header.length < 4 || header[0] !== 0xff || (header[1] & 0xe0) !== 0xe0) return null;
  const version = (header[1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5, 1 = reserved
  const layer = (header[1] >> 1) & 3; // 1 = Layer III
  if (version === 1 || layer !== 1) return null;
  const mono = ((header[3] >> 6) & 3) === 3;
  const mpeg1 = version === 3;
  const sideInfo = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
  return { tagOffset: 4 + sideInfo, samplesPerFrame: mpeg1 ? 1152 : 576 };
}

/**
 * How much later (ms) the decoded audio starts than rekordbox's beat grid has
 * it: the encoder's delay, plus the whole Xing / Info frame when the file has
 * one (rekordbox counts it as audio, the browser's decoder skips it).
 */
export const encoderDelayMs = (
  hasInfoFrame: boolean,
  samplesPerFrame: number,
  sampleRate: number
): number =>
  (((hasInfoFrame ? samplesPerFrame : 0) + ENCODER_DELAY_SAMPLES) / (sampleRate || 44100)) * 1000;
