export enum ChangeIndexes {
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

// Bits of DeckStateInfo.valid: a field only means something while its bit is set.
export enum DeckStateValid {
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

// Bits of TrackState.validGlobal.
export enum DeckStateGlobalValid {
  crossfader = 1 << 0,
}

// One deck, fields as StemMixer publishes them (src/deckstate.h DeckState).
export interface DeckStateInfo {
  positionSec: number; // playhead, seconds
  bpm: number; // current tempo (after pitch)
  pitchPercent: number; // tempo slider, percent
  contentId: number; // djmdContent.ID of the loaded track, 0 = none/unknown
  playing: boolean;
  fader: number; // 0..1
  trim: number; // 0..1
  eqHi: number; // 0..1
  eqMid: number; // 0..1
  eqLow: number; // 0..1
  cfx: number; // 0..1
  stems: [vocal: number, inst: number, bass: number, drums: number]; // 0..1, 128/255 = unity
  valid: number; // DeckStateValid bits
}

// The full deck-state block (src/deckstate.h DeckStateBlock).
export interface TrackState {
  deckCount: number; // decks in the current layout (2 or 4)
  crossfader: number; // 0..1, meaningful while validGlobal & DeckStateGlobalValid.crossfader
  validGlobal: number; // DeckStateGlobalValid bits
  decks: DeckStateInfo[]; // always 4 entries, also for decks beyond deckCount
}

export type Changes = [
  d1ChannelFader: number,
  d1Time: number,
  d1Tempo: number,
  d1IsPlaying: number,
  d1SongId: number,
  d1LowKnob: number,
  d1MidKnob: number,
  d1HighKnob: number,

  d2ChannelFader: number,
  d2Time: number,
  d2Tempo: number,
  d2IsPlaying: number,
  d2SongId: number,
  d2LowKnob: number,
  d2MidKnob: number,
  d2HighKnob: number
];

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

declare module "rekordbox-reader" {
  export function trackChanges(callback: (changes: Changes) => void): void;
  export function trackState(
    callback: (state: TrackState | null) => void
  ): void;
  export function getSongByID(
    songId: number | string,
    masterDBPath?: string
  ): Promise<djmdContent>;
}
