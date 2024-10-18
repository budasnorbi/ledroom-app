const getPhrase = (file, base) => {
  return {
    index: file.readIntBE(base, 2),
    beat: file.readIntBE(base + 2, 2),
    kind: file.readIntBE(base + 4, 2),
    //empty_: file.readIntBE(base + 6, 1),
    k1: file.readIntBE(base + 7, 1),
    //empty_1: file.readIntBE(base + 8, 1),
    k2: file.readIntBE(base + 9, 1),
    //empty_2: file.readIntBE(base + 10, 1),
    b: file.readIntBE(base + 11, 1),
    beat2: file.readIntBE(base + 12, 2),
    beat3: file.readIntBE(base + 14, 2),
    beat4: file.readIntBE(base + 16, 2),
    //empty_3: file.readIntBE(base + 18, 1),
    k3: file.readIntBE(base + 19, 1),
    //empty_4: file.readIntBE(base + 20, 1),
    fill: file.readIntBE(base + 21, 1),
    beatFill: file.readIntBE(base + 22, 2),
  };
};

const getPhraseDetails = (mood, phrases, beat) => {
  const { kind, k1, k2, k3 } = phrases[phrases.length - 1];

  const label = { name: "", barStart: Math.ceil(beat / 4) };

  if (mood === 1) {
    if (kind === 1) {
      if (k1 === 1 && k2 === 0 && k3 === 0) {
        label.name = "Intro 1";
      }
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Intro 2";
      }
    }

    if (kind === 2) {
      if (
        (k1 === 0 && k2 === 0 && k3 === 1) ||
        (k1 === 0 && k2 === 0 && k3 === 0)
      ) {
        label.name = "Up 1";
      }

      const {
        k1: prevK1,
        k2: prevK2,
        k3: prevK3,
      } = phrases[phrases.length - 2];
      if (
        k1 === 0 &&
        k2 === 0 &&
        k3 === 1 &&
        k1 === prevK1 &&
        k2 === prevK2 &&
        k3 === prevK3
      ) {
        label.name = "Up 2";
      }

      if (
        (k1 === 0 && k2 === 1 && k3 === 1) ||
        (k1 === 0 && k2 === 1 && k3 === 0)
      ) {
        label.name = "Up 3";
      }
    }
    if (kind === 3) {
      if (
        (k1 === 0 && k2 === 0 && k3 === 1) ||
        (k1 === 0 && k2 === 0 && k3 === 0)
      ) {
        label.name = "Down";
      }
    }
    if (kind === 5) {
      if (
        (k1 === 1 && k2 === 0 && k3 === 1) ||
        (k1 === 1 && k2 === 0 && k3 === 0)
      ) {
        label.name = "Chorus 1";
      }
      if (
        (k1 === 0 && k2 === 0 && k3 === 1) ||
        (k1 === 0 && k2 === 0 && k3 === 0)
      ) {
        label.name = "Chorus 2";
      }
    }
    if (kind === 6) {
      if (
        (k1 === 1 && k2 === 0 && k3 === 1) ||
        (k1 === 1 && k2 === 0 && k3 === 0)
      ) {
        label.name = "Outro 1";
      }
      if (
        (k1 === 0 && k2 === 0 && k3 === 1) ||
        (k1 === 0 && k2 === 0 && k3 === 0)
      ) {
        label.name = "Outro 2";
      }
    }
  }
  if (mood === 2) {
    if (kind === 1) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Intro";
      }
    }
    if (kind === 2) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 1";
      }
    }
    if (kind === 3) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 2";
      }
    }
    if (kind === 4) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 3";
      }
    }
    if (kind === 5) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 4";
      }
    }
    if (kind === 6) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 5";
      }
    }
    if (kind === 7) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 6";
      }
    }
    if (kind === 8) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Bridge";
      }
    }
    if (kind === 9) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Chorus";
      }
    }
    if (kind === 10) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Outro";
      }
    }
  }
  if (mood === 3) {
    if (kind === 1) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Intro";
      }
    }
    if (kind === 2) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 1";
      }
    }
    if (kind === 3) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 1";
      }
    }
    if (kind === 4) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 1";
      }
    }
    if (kind === 5) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 2";
      }
    }
    if (kind === 6) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 2";
      }
    }
    if (kind === 7) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Verse 1";
      }
    }
    if (kind === 8) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Bridge";
      }
    }
    if (kind === 9) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Chrorus";
      }
    }
    if (kind === 10) {
      if (k1 === 0 && k2 === 0 && k3 === 0) {
        label.name = "Outro";
      }
    }
  }

  return label;
};

const getSongDetails = (file) => {
  const PSSI_index = file.indexOf("PSSI");
  const PSSI_index_len_header = file.readIntBE(PSSI_index + 4, 4);
  //const len_tag = file.readIntBE(PSSI_index + 8, 4);
  const len_entry_bytes = file.readIntBE(PSSI_index + 12, 4);
  const len_entries = file.readIntBE(PSSI_index + 16, 2);
  const mood = file.readIntBE(PSSI_index + 18, 2);
  //const unk = file.readIntBE(PSSI_index + 20, 6);
  //const end = file.readIntBE(PSSI_index + 26, 2);
  //const unk2 = file.readIntBE(PSSI_index + 28, 2);
  //const bank = file.readIntBE(PSSI_index + 30, 1);
  //const unk3 = file.readIntBE(PSSI_index + 31, 1);

  const labels = [];
  const phrases = [];
  const phrasesEntriesStart = PSSI_index + PSSI_index_len_header;
  for (let i = 0; i < len_entries; i++) {
    const phrase = getPhrase(file, phrasesEntriesStart + i * len_entry_bytes);
    phrases.push(phrase);
    const label = getPhraseDetails(mood, phrases, phrase.beat);
    labels.push(label);
  }

  /*   const PCOB = file.indexOf("PCO2");
  const len_header = file.readIntBE(PCOB + 4, 4);
  const len_tag = file.readIntBE(PCOB + 8, 4);
  const type = file.readIntBE(PCOB + 12, 4);
  const unk = file.readIntBE(PCOB + 16, 2);
  const cue_length = file.readIntBE(PCOB + 18, 2);
  const memory_count = file.readIntBE(PCOB + 20, 4); */

  const PQT2Index = file.indexOf("PQT2");
  const PQT2Index_len_header = file.readIntBE(PQT2Index + 4, 4);
  const len_tag = file.readIntBE(PQT2Index + 8, 4);
  const unk1 = file.readIntBE(PQT2Index + 12, 4);
  const unk2 = file.readIntBE(PQT2Index + 16, 4);
  const len_beats = file.readIntBE(PQT2Index + 20, 4);

  const entries_start = PQT2Index + 24;
  const b_num = file.readIntBE(entries_start, 2);
  const tempo = file.readIntBE(entries_start + 2, 2) / 100;
  const firstBeatTime = file.readIntBE(entries_start + 4, 4) / 1000;

  /* const b_num2 = file.readIntBE(entries_start + 8, 2);
  const tempo2 = file.readIntBE(entries_start + 10, 2) / 100;
  const time2 = file.readIntBE(entries_start + 12, 4) / 1000;

  const b_num3 = file.readIntBE(entries_start + 16, 2);
  const tempo3 = file.readIntBE(entries_start + 18, 2) / 100;
  const time3 = file.readIntBE(entries_start + 20, 4) / 1000; */
  /*   const len_header = file.readIntBE(PCOB + 4, 4);
  const len_entry = file.readIntBE(PCOB + 8, 4);
  const hot_cue = file.readIntBE(PCOB + 12, 4);
  const status = file.readIntBE(PCOB + 16, 4);

  const unk1 = file.readIntBE(PCOB + 20, 4);
  const oFirst = file.readIntBE(PCOB + 24, 2);
  const oLast = file.readIntBE(PCOB + 26, 2);
  const t = file.readIntBE(PCOB + 28, 1);
  const unk2 = file.readIntBE(PCOB + 29, 3);
  const time = file.readIntBE(PCOB + 32, 4);
  const loop_time = file.readIntBE(PCOB + 36, 4); */
  return {
    mood,
    phrases,
    tempo,
    firstBeatTime,
  };
};

const getSongBeats = (buffer) => {
  const PQTZIndex = buffer.indexOf("PQTZ");
  const headSize = buffer.readIntBE(PQTZIndex + 4, 4);
  const tagSize = buffer.readIntBE(PQTZIndex + 8, 4);
  const unk0 = buffer.readIntBE(PQTZIndex + 12, 4);
  const unk1 = buffer.readIntBE(PQTZIndex + 16, 4);
  const numOfEntries = buffer.readIntBE(PQTZIndex + 20, 4);

  const entries = [];
  const entriesStartIndex = PQTZIndex + 24;

  for (let i = 0; i < numOfEntries; i++) {
    const offset = entriesStartIndex + i * 8;

    const phase = buffer.readIntBE(offset, 2);
    const bpm = buffer.readIntBE(offset + 2, 2);
    const time = buffer.readIntBE(offset + 4, 4);

    entries.push({ phase, bpm: bpm / 100, time: time / 1000 });
  }

  return entries;
};

module.exports = { getSongDetails, getSongBeats };
