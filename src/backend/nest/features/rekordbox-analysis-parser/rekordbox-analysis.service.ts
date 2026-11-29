import { Beat, BeatGrid } from "./rekordbox-analysis.type";

export class RekordboxAnalysisService {
  static datParser(file: Buffer): Omit<BeatGrid, "encoderDelayMs"> | null {
    const PQTZ_TAG = Buffer.from("PQTZ");
    const pqtzIdx = file.indexOf(PQTZ_TAG);

    if (pqtzIdx === -1) return null;

    const headerLen = file.readUInt32BE(pqtzIdx + 4);
    const entriesStart = pqtzIdx + headerLen;
    // len_beats field per Deep Symmetry spec; a truncated file keeps the beats it has
    const numEntries = Math.min(
      file.readUInt32BE(pqtzIdx + 20),
      Math.max(0, Math.floor((file.length - entriesStart) / 8))
    );

    if (numEntries === 0) return null;

    const beats: Beat[] = [];

    for (let i = 0; i < numEntries; i++) {
      const base = entriesStart + i * 8;
      beats.push({
        beatWithinBar: file.readUInt16BE(base),
        bpm: file.readUInt16BE(base + 2) / 100,
        offsetMs: file.readUInt32BE(base + 4) // raw ms, no conversion needed
      });
    }

    return {
      startOffsetMs: beats[0].offsetMs,
      bpm: beats[0].bpm,
      totalBeats: numEntries,
      beats
    };
  }
}
