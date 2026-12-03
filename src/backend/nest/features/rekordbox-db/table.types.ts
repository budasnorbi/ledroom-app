// ============================================================
// Rekordbox master_db Zod Schemas
// Only the tables the app reads (generated from master_db.sql; the rest were never used)
// ============================================================
import { z } from "zod";

// ----------------------------------------------------------
// Shared base schema for tables with cloud sync fields
// ----------------------------------------------------------
export const RbSyncBaseSchema = z.object({
  UUID: z.string().nullable(),
  rb_data_status: z.number().int(),
  rb_local_data_status: z.number().int(),
  rb_local_deleted: z.number().int(), // TINYINT(1): 0 | 1
  rb_local_synced: z.number().int(), // TINYINT(1): 0 | 1
  usn: z.number().int().nullable(),
  rb_local_usn: z.number().int().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

export type RbSyncBase = z.infer<typeof RbSyncBaseSchema>;

// ----------------------------------------------------------
// djmdContent  (main track/content table)
// ----------------------------------------------------------
export const DjmdContentSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  FolderPath: z.string(),
  FileNameL: z.string().nullable(),
  FileNameS: z.string().nullable(),
  Title: z.string().nullable(),
  ArtistID: z.string().nullable(),
  AlbumID: z.string().nullable(),
  GenreID: z.string().nullable(),
  BPM: z
    .number()
    .int()
    .nullable()
    .transform((bpm) => (bpm !== null ? bpm / 100 : null)),
  Length: z.number().int().nullable(),
  TrackNo: z.number().int().nullable(),
  BitRate: z.number().int().nullable(),
  BitDepth: z.number().int().nullable(),
  Commnt: z.string().nullable(),
  FileType: z.number().int().nullable(),
  Rating: z.number().int().nullable(),
  ReleaseYear: z.number().int().nullable(),
  RemixerID: z.string().nullable(),
  LabelID: z.string().nullable(),
  OrgArtistID: z.string().nullable(),
  KeyID: z.string().nullable(),
  StockDate: z.string().nullable(),
  ColorID: z.string().nullable(),
  DJPlayCount: z.number().int().nullable(),
  ImagePath: z
    .string()
    .nullable()
    .transform((value) => (value === "" ? null : value)),
  MasterDBID: z.string().nullable(),
  MasterSongID: z.string().nullable(),
  AnalysisDataPath: z.string().nullable(),
  SearchStr: z.string().nullable(),
  FileSize: z.number().int().nullable(),
  DiscNo: z.number().int().nullable(),
  ComposerID: z.string().nullable(),
  Subtitle: z.string().nullable(),
  SampleRate: z.number().int().nullable(),
  DisableQuantize: z.number().int().nullable(),
  Analysed: z.number().int().nullable(),
  ReleaseDate: z.string().nullable(),
  DateCreated: z.string().nullable(),
  ContentLink: z.number().int().nullable(),
  Tag: z.string().nullable(),
  ModifiedByRBM: z.string().nullable(),
  HotCueAutoLoad: z.string().nullable(),
  DeliveryControl: z.string().nullable(),
  DeliveryComment: z.string().nullable(),
  CueUpdated: z.string().nullable(),
  AnalysisUpdated: z.string().nullable(),
  TrackInfoUpdated: z.string().nullable(),
  Lyricist: z.string().nullable(),
  ISRC: z.string().nullable(),
  SamplerTrackInfo: z.number().int().nullable(),
  SamplerPlayOffset: z.number().int().nullable(),
  SamplerGain: z.number().nullable(), // FLOAT
  VideoAssociate: z.string().nullable(),
  LyricStatus: z.number().int().nullable(),
  ServiceID: z.number().int().nullable(),
  OrgFolderPath: z.string().nullable(),
  Reserved1: z.string().nullable(),
  Reserved2: z.string().nullable(),
  Reserved3: z.string().nullable(),
  Reserved4: z.string().nullable(),
  ExtInfo: z.string().nullable(),
  rb_file_id: z.string().nullable(),
  DeviceID: z.string().nullable(),
  rb_LocalFolderPath: z.string().nullable(),
  SrcID: z.string().nullable(),
  SrcTitle: z.string().nullable(),
  SrcArtistName: z.string().nullable(),
  SrcAlbumName: z.string().nullable(),
  SrcLength: z.number().int().nullable()
});

export type DjmdContent = z.infer<typeof DjmdContentSchema>;

export const SongListItemSchema = DjmdContentSchema.pick({
  ID: true,
  Title: true,
  ImagePath: true
}).extend({
  /** The artist's name (djmdArtist); null for tracks without one. */
  Artist: z.string().nullable()
});

export type SongListItem = z.infer<typeof SongListItemSchema>;

export const SongsListSchema = z.array(SongListItemSchema);

export type SongsList = z.infer<typeof SongsListSchema>;
