// Types for rekordbox-reader (index.js + build/Release/rekordbox-reader.node).
// The deck values come from StemMixer's shared-memory block (src/deckstate.h);
// a value only means something while its valid bit is set.

/** Positions in the `Changes` tuple passed to `trackChanges`. */
export declare enum ChangeIndexes {
  d1ChannelFader = 0,
  d1Time = 1,
  d1Tempo = 2,
  d1IsPlaying = 3,
  d1SongId = 4,
  d1LowKnob = 5,
  d1MidKnob = 6,
  d1HighKnob = 7,

  d2ChannelFader = 8,
  d2Time = 9,
  d2Tempo = 10,
  d2IsPlaying = 11,
  d2SongId = 12,
  d2LowKnob = 13,
  d2MidKnob = 14,
  d2HighKnob = 15,
}

/** Bits of `DeckStateInfo.valid` (deckstate.h kDsValid*). */
export declare enum DeckStateValid {
  position = 1 << 0,
  bpm = 1 << 1,
  pitch = 1 << 2,
  contentId = 1 << 3,
  playing = 1 << 4,
  fader = 1 << 5,
  trim = 1 << 6,
  eqHi = 1 << 7,
  eqMid = 1 << 8,
  eqLow = 1 << 9,
  cfx = 1 << 10,
  stems = 1 << 11,
}

/** Bits of `TrackState.validGlobal`. */
export declare enum DeckStateGlobalValid {
  crossfader = 1 << 0,
}

/** One deck as StemMixer publishes it (deckstate.h DeckState). */
export interface DeckStateInfo {
  /** Playhead in seconds. rekordbox moves it in ~43 ms steps while playing. */
  positionSec: number;
  /** Current tempo (after pitch). */
  bpm: number;
  /** Tempo slider in percent. */
  pitchPercent: number;
  /** djmdContent.ID of the loaded track; 0 = no track / unknown. */
  contentId: number;
  /** Audio running: false while paused and once the track has played to its end. */
  playing: boolean;
  /** Channel fader 0..1. */
  fader: number;
  /** Trim 0..1. */
  trim: number;
  eqHi: number;
  eqMid: number;
  eqLow: number;
  /** Color FX knob 0..1, 0.5 = centre; valid bit clear when the layout has no COLOR FX panel. */
  cfx: number;
  /** StemMixer's stem levels 0..1 (128/255 = 0 dB), order VOCAL, INST, BASS, DRUMS. */
  stems: [vocal: number, inst: number, bass: number, drums: number];
  /** `DeckStateValid` bits. */
  valid: number;
}

/** The whole block (deckstate.h DeckStateBlock). */
export interface TrackState {
  /** Decks in the current layout (2 or 4). */
  deckCount: number;
  /** 0..1, meaningful while `validGlobal & DeckStateGlobalValid.crossfader`. */
  crossfader: number;
  /** `DeckStateGlobalValid` bits. */
  validGlobal: number;
  /** Always 4 entries, also for decks beyond `deckCount`. */
  decks: [DeckStateInfo, DeckStateInfo, DeckStateInfo, DeckStateInfo];
}

/** Decks 1 and 2 as a flat tuple (the old reader's format). Invalid values read 0. */
export type Changes = [
  d1ChannelFader: number,
  d1Time: number,
  d1Tempo: number,
  d1IsPlaying: boolean,
  d1SongId: number,
  d1LowKnob: number,
  d1MidKnob: number,
  d1HighKnob: number,

  d2ChannelFader: number,
  d2Time: number,
  d2Tempo: number,
  d2IsPlaying: boolean,
  d2SongId: number,
  d2LowKnob: number,
  d2MidKnob: number,
  d2HighKnob: number
];

/**
 * Stops a subscription: no callback runs after it returns, its reader thread
 * ends, and it no longer keeps the process alive. Calling it again does nothing;
 * it may be called from inside the callback.
 */
export type Unsubscribe = () => void;

/**
 * Calls `callback` whenever a published value changes (one call per change,
 * coalesced to the newest values if JS is busy), and once with `[]` when no
 * publisher runs (rekordbox + StemMixer closed). Polls on its own thread until
 * the returned function is called; while subscribed it keeps the process alive.
 * Throws TypeError when `callback` is not a function.
 */
export declare function trackChanges(callback: (changes: Changes | []) => void): Unsubscribe;

/** Like `trackChanges`, with the whole block; `null` when no publisher runs. */
export declare function trackState(callback: (state: TrackState | null) => void): Unsubscribe;

/**
 * Reads one track from rekordbox's encrypted master.db (read-only); `null` when
 * no row has that ID. Default path: %APPDATA%\Pioneer\rekordbox\master.db on
 * Windows, ~/Library/Pioneer/rekordbox/master.db on macOS.
 */
export declare function getSongByID(songId: number | string, masterDBPath?: string): Promise<djmdContent | null>;

/** A djmdContent row as sqlite returns it. */
export interface djmdContent {
  ID: string;
  FolderPath: string;
  FileNameL: string;
  FileNameS: string;
  Title: string;
  ArtistID: string;
  AlbumID: string;
  GenreID: string;
  BPM: number;
  Length: number;
  TrackNo: number;
  BitRate: number;
  BitDepth: number;
  Commnt: string;
  FileType: number;
  Rating: number;
  ReleaseYear: number;
  RemixerID: string;
  LabelID: string;
  OrgArtistID: string;
  KeyID: string;
  StockDate: string;
  ColorID: string;
  DJPlayCount: number;
  ImagePath: string;
  MasterDBID: string;
  MasterSongID: string;
  AnalysisDataPath: string;
  SearchStr: string;
  FileSize: number;
  DiscNo: number;
  ComposerID: string;
  Subtitle: string;
  SampleRate: number;
  DisableQuantize: number;
  Analysed: number;
  ReleaseDate: string;
  DateCreated: string;
  ContentLink: number;
  Tag: string;
  ModifiedByRBM: string;
  HotCueAutoLoad: string;
  DeliveryControl: string;
  DeliveryComment: string;
  CueUpdated: string;
  AnalysisUpdated: string;
  TrackInfoUpdated: string;
  Lyricist: string;
  ISRC: string;
  SamplerTrackInfo: number;
  SamplerPlayOffset: number;
  SamplerGain: number;
  VideoAssociate: string;
  LyricStatus: number;
  ServiceID: number;
  OrgFolderPath: string;
  Reserved1: string;
  Reserved2: string;
  Reserved3: string;
  Reserved4: string;
  ExtInfo: string;
  rb_file_id: string;
  DeviceID: string;
  rb_LocalFolderPath: string;
  SrcID: string;
  SrcTitle: string;
  SrcArtistName: string;
  SrcAlbumName: string;
  SrcLength: number;
  UUID: string;
  rb_data_status: number;
  rb_local_data_status: number;
  rb_local_deleted: number;
  rb_local_synced: number;
  usn: number;
  rb_local_usn: number;
  created_at: number;
  updated_at: number;
}
