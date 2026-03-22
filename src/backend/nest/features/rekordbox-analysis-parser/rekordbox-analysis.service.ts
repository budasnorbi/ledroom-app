import { Beat, BeatGrid, Label, Mood, Phrase } from "./rekordbox-analysis.type";

export class RekordboxAnalysisService {
  static getPhrase(buffer: Buffer, baseOffset: number): Phrase {
    return {
      index: buffer.readIntBE(baseOffset, 2),
      beat: buffer.readIntBE(baseOffset + 2, 2),
      kind: buffer.readIntBE(baseOffset + 4, 2),
      //empty_: buffer.readIntBE(baseOffset + 6, 1),
      k1: buffer.readIntBE(baseOffset + 7, 1),
      //empty_1: buffer.readIntBE(baseOffset + 8, 1),
      k2: buffer.readIntBE(baseOffset + 9, 1),
      //empty_2: buffer.readIntBE(baseOffset + 10, 1),
      b: buffer.readIntBE(baseOffset + 11, 1),
      beat2: buffer.readIntBE(baseOffset + 12, 2),
      beat3: buffer.readIntBE(baseOffset + 14, 2),
      beat4: buffer.readIntBE(baseOffset + 16, 2),
      //empty_3: buffer.readIntBE(baseOffset + 18, 1),
      k3: buffer.readIntBE(baseOffset + 19, 1),
      //empty_4: buffer.readIntBE(baseOffset + 20, 1),
      fill: buffer.readIntBE(baseOffset + 21, 1),
      beatFill: buffer.readIntBE(baseOffset + 22, 2)
    };
  }

  static getPhraseDetails(mood: 1 | 2 | 3, phrase: Phrase, prevPhrase: Phrase | null): Label {
    const { kind, k1, k2, k3, beat } = phrase;

    let name: Mood | null = null;

    if (mood === 1) {
      if (kind === 1) {
        if (k1 === 1 && k2 === 0 && k3 === 0) {
          name = Mood.Intro1;
        }
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Intro2;
        }
      }

      if (kind === 2) {
        if ((k1 === 0 && k2 === 0 && k3 === 1) || (k1 === 0 && k2 === 0 && k3 === 0)) {
          name = Mood.Up1;
        }

        if (prevPhrase) {
          const { k1: prevK1, k2: prevK2, k3: prevK3 } = prevPhrase;
          if (k1 === 0 && k2 === 0 && k3 === 1 && k1 === prevK1 && k2 === prevK2 && k3 === prevK3) {
            name = Mood.Up2;
          }
        }

        if ((k1 === 0 && k2 === 1 && k3 === 1) || (k1 === 0 && k2 === 1 && k3 === 0)) {
          name = Mood.Up3;
        }
      }
      if (kind === 3) {
        if ((k1 === 0 && k2 === 0 && k3 === 1) || (k1 === 0 && k2 === 0 && k3 === 0)) {
          name = Mood.Down;
        }
      }
      if (kind === 5) {
        if ((k1 === 1 && k2 === 0 && k3 === 1) || (k1 === 1 && k2 === 0 && k3 === 0)) {
          name = Mood.Chorus1;
        }
        if ((k1 === 0 && k2 === 0 && k3 === 1) || (k1 === 0 && k2 === 0 && k3 === 0)) {
          name = Mood.Chorus2;
        }
      }
      if (kind === 6) {
        if ((k1 === 1 && k2 === 0 && k3 === 1) || (k1 === 1 && k2 === 0 && k3 === 0)) {
          name = Mood.Outro1;
        }
        if ((k1 === 0 && k2 === 0 && k3 === 1) || (k1 === 0 && k2 === 0 && k3 === 0)) {
          name = Mood.Outro2;
        }
      }
    }
    if (mood === 2) {
      if (kind === 1) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Intro;
        }
      }
      if (kind === 2) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse1;
        }
      }
      if (kind === 3) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse2;
        }
      }
      if (kind === 4) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse3;
        }
      }
      if (kind === 5) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse4;
        }
      }
      if (kind === 6) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse5;
        }
      }
      if (kind === 7) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse6;
        }
      }
      if (kind === 8) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Bridge;
        }
      }
      if (kind === 9) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Chorus;
        }
      }
      if (kind === 10) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Outro;
        }
      }
    }
    if (mood === 3) {
      if (kind === 1) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Intro;
        }
      }
      if (kind === 2) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse1;
        }
      }
      if (kind === 3) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse1;
        }
      }
      if (kind === 4) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse1;
        }
      }
      if (kind === 5) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse2;
        }
      }
      if (kind === 6) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse2;
        }
      }
      if (kind === 7) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Verse1;
        }
      }
      if (kind === 8) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Bridge;
        }
      }
      if (kind === 9) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Chorus;
        }
      }
      if (kind === 10) {
        if (k1 === 0 && k2 === 0 && k3 === 0) {
          name = Mood.Outro;
        }
      }
    }

    return { name, beat, barStart: Math.floor(beat / 4) };
  }

  static extParser(file: Buffer) {
    const PSSI_index = file.indexOf("PSSI");
    const len_header = file.readIntBE(PSSI_index + 4, 4);
    //const len_tag = file.readIntBE(PSSI_index + 8, 4);
    const len_entry_bytes = file.readIntBE(PSSI_index + 12, 4);
    const len_entries = file.readIntBE(PSSI_index + 16, 2);
    const mood = file.readIntBE(PSSI_index + 18, 2);

    if (mood !== 1 && mood !== 2 && mood !== 3) {
      return null;
    }
    //const unk = file.readIntBE(PSSI_index + 20, 6);
    //const end = file.readIntBE(PSSI_index + 26, 2);
    //const unk2 = file.readIntBE(PSSI_index + 28, 2);
    //const bank = file.readIntBE(PSSI_index + 30, 1);
    //const unk3 = file.readIntBE(PSSI_index + 31, 1);

    const labels: Label[] = [];
    const phrasesEntriesStart = PSSI_index + len_header;
    const phrases: Phrase[] = [];

    for (let i = 0; i < len_entries; i++) {
      const phrase = this.getPhrase(file, phrasesEntriesStart + i * len_entry_bytes);
      phrases.push(phrase);
      const label = this.getPhraseDetails(mood, phrase, i === 0 ? null : phrases[i - 1]);
      labels.push(label);
    }

    return labels;
  }

  static datParser(file: Buffer): Omit<BeatGrid, "encoderDelayMs"> | null {
    const PQTZ_TAG = Buffer.from("PQTZ");
    const pqtzIdx = file.indexOf(PQTZ_TAG);

    if (pqtzIdx === -1) return null;

    const headerLen = file.readUInt32BE(pqtzIdx + 4);
    const numEntries = file.readUInt32BE(pqtzIdx + 20); // len_beats field per Deep Symmetry spec

    if (numEntries === 0) return null;

    const entriesStart = pqtzIdx + headerLen;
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
