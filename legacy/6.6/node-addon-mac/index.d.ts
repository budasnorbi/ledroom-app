export type Beat = {
  phase: number;
  bpm: number;
  time: number;
};

export type Changes = [
  d1ChannelFader: number,
  d1SongId: number,
  d1CurrentTime: number,

  d2ChannelFader: number,
  d2SongId: number,
  d2CurrentTime: number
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

export interface djmdKey {
  ID: string;
  ScaleName: string;
  Seq: number;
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

export enum MOOD_1 {
  INTRO_1 = "Intro 1",
  INTRO_2 = "Intro 2",
  UP_1 = "Up 1",
  UP_2 = "Up 2",
  UP_3 = "Up 3",
  DOWN = "Down",
  CHORUS_1 = "CHORUS_1",
  CHORUS_2 = "CHORUS_2",
  OUTRO_1 = "Outro 1",
  OUTRO_2 = "Outro 2",
}

export enum MOOD_2 {
  INTRO = "Intro",
  VERSE_1 = "Verse 1",
  VERSE_2 = "Verse 2",
  VERSE_3 = "Verse 3",
  VERSE_4 = "Verse 4",
  VERSE_5 = "Verse 5",
  VERSE_6 = "Verse 6",
  BRIDGE = "Bridge",
  CHORUS = "Chorus",
  OUTRO = "Outro",
}

export enum MOOD_3 {
  INTRO = "Intro",
  VERSE_1 = "Verse 1",
  VERSE_2 = "Verse 2",
  BRIDGE = "Bridge",
  CHORUS = "Chorus",
  OUTRO = "Outro",
}

interface BaseData {
  tempo: number;
  firstBeatTime: number;
}
interface MOOD_1_DATA extends BaseData {
  mood: 1;
  phrases: { name: MOOD_1; barStart: number }[];
}

interface MOOD_2_DATA extends BaseData {
  mood: 2;
  phrases: { name: MOOD_2; barStart: number }[];
}

interface MOOD_3_DATA extends BaseData {
  mood: 3;
  phrases: { name: MOOD_3; barStart: number }[];
}

export class Reader {
  private decryptKey: string;
  constructor(dbPath: string, analyzedFolderPath: string);

  public trackChanges(callback: (changes: Changes) => void): void;

  public getSongAnalyzedData(
    songId: number | string
  ): Promise<MOOD_1_DATA | MOOD_2_DATA | MOOD_3_DATA | null>;

  public getSongByID(songId: string | number): Promise<djmdContent | null>;

  public getSongBeats(songId: string | number): Beat[];
}
