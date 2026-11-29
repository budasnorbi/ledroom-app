// ============================================================
// Rekordbox master_db Zod Schemas
// Auto-generated from master_db.sql schema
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
// agentNotification
// ----------------------------------------------------------
export const AgentNotificationSchema = z.object({
  ID: z.number().int(),
  graphic_area: z.number().int(),
  text_area: z.number().int(),
  os_notification: z.number().int(),
  start_datetime: z.string().nullable(),
  end_datetime: z.string().nullable(),
  display_datetime: z.string().nullable(),
  interval: z.number().int(),
  category: z.string().nullable(),
  category_color: z.string().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  url: z.string().nullable(),
  image: z.string().nullable(),
  image_path: z.string().nullable(),
  read_status: z.number().int(),
  last_displayed_datetime: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

export type AgentNotification = z.infer<typeof AgentNotificationSchema>;

// ----------------------------------------------------------
// agentNotificationLog
// ----------------------------------------------------------
export const AgentNotificationLogSchema = z.object({
  ID: z.number().int(),
  gigya_uid: z.string().nullable(),
  event_date: z.number().int().nullable(),
  reported_datetime: z.string().nullable(),
  kind: z.number().int().nullable(),
  value: z.number().int().nullable(),
  notification_id: z.number().int().nullable(),
  link: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

export type AgentNotificationLog = z.infer<typeof AgentNotificationLogSchema>;

// ----------------------------------------------------------
// agentRegistry
// ----------------------------------------------------------
export const AgentRegistrySchema = z.object({
  registry_id: z.string(),
  id_1: z.string().nullable(),
  id_2: z.string().nullable(),
  int_1: z.number().int().nullable(),
  int_2: z.number().int().nullable(),
  str_1: z.string().nullable(),
  str_2: z.string().nullable(),
  date_1: z.string().nullable(),
  date_2: z.string().nullable(),
  text_1: z.string().nullable(),
  text_2: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

export type AgentRegistry = z.infer<typeof AgentRegistrySchema>;

// ----------------------------------------------------------
// cloudAgentRegistry
// ----------------------------------------------------------
export const CloudAgentRegistrySchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  int_1: z.number().int().nullable(),
  int_2: z.number().int().nullable(),
  str_1: z.string().nullable(),
  str_2: z.string().nullable(),
  date_1: z.string().nullable(),
  date_2: z.string().nullable(),
  text_1: z.string().nullable(),
  text_2: z.string().nullable()
});

export type CloudAgentRegistry = z.infer<typeof CloudAgentRegistrySchema>;

// ----------------------------------------------------------
// contentActiveCensor
// ----------------------------------------------------------
export const ContentActiveCensorSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID: z.string().nullable(),
  ActiveCensors: z.string().nullable(),
  rb_activecensor_count: z.number().int().nullable()
});

export type ContentActiveCensor = z.infer<typeof ContentActiveCensorSchema>;

// ----------------------------------------------------------
// contentCue
// ----------------------------------------------------------
export const ContentCueSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID: z.string().nullable(),
  Cues: z.string().nullable(), // JSON string
  rb_cue_count: z.number().int().nullable()
});

export type ContentCue = z.infer<typeof ContentCueSchema>;

// ----------------------------------------------------------
// contentFile
// ----------------------------------------------------------
export const ContentFileSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID: z.string().nullable(),
  Path: z.string().nullable(),
  Hash: z.string().nullable(),
  Size: z.number().int().nullable(),
  rb_local_path: z.string().nullable(),
  rb_insync_hash: z.string().nullable(),
  rb_insync_local_usn: z.number().int().nullable(),
  rb_file_hash_dirty: z.number().int(),
  rb_local_file_status: z.number().int(),
  rb_in_progress: z.number().int(), // TINYINT(1)
  rb_process_type: z.number().int(),
  rb_temp_path: z.string().nullable(),
  rb_priority: z.number().int(),
  rb_file_size_dirty: z.number().int()
});

export type ContentFile = z.infer<typeof ContentFileSchema>;

// ----------------------------------------------------------
// djmdActiveCensor
// ----------------------------------------------------------
export const DjmdActiveCensorSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID: z.string().nullable(),
  InMsec: z.number().int().nullable(),
  OutMsec: z.number().int().nullable(),
  Info: z.number().int().nullable(),
  ParameterList: z.string().nullable(),
  ContentUUID: z.string().nullable()
});

export type DjmdActiveCensor = z.infer<typeof DjmdActiveCensorSchema>;

// ----------------------------------------------------------
// djmdAlbum
// ----------------------------------------------------------
export const DjmdAlbumSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Name: z.string().nullable(),
  AlbumArtistID: z.string().nullable(),
  ImagePath: z.string().nullable(),
  Compilation: z.number().int().nullable(),
  SearchStr: z.string().nullable()
});

export type DjmdAlbum = z.infer<typeof DjmdAlbumSchema>;

// ----------------------------------------------------------
// djmdArtist
// ----------------------------------------------------------
export const DjmdArtistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Name: z.string().nullable(),
  SearchStr: z.string().nullable()
});

export type DjmdArtist = z.infer<typeof DjmdArtistSchema>;

// ----------------------------------------------------------
// djmdCategory
// ----------------------------------------------------------
export const DjmdCategorySchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  MenuItemID: z.string().nullable(),
  Seq: z.number().int().nullable(),
  Disable: z.number().int().nullable(),
  InfoOrder: z.number().int().nullable()
});

export type DjmdCategory = z.infer<typeof DjmdCategorySchema>;

// ----------------------------------------------------------
// djmdCloudExportPlaylist
// ----------------------------------------------------------
export const DjmdCloudExportPlaylistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Seq: z.number().int().nullable(),
  Name: z.string().nullable(),
  ImagePath: z.string().nullable(),
  Attribute: z.number().int().nullable(),
  ParentID: z.string().nullable(),
  SmartList: z.string().nullable()
});

export type DjmdCloudExportPlaylist = z.infer<typeof DjmdCloudExportPlaylistSchema>;

// ----------------------------------------------------------
// djmdCloudExportSongPlaylist
// ----------------------------------------------------------
export const DjmdCloudExportSongPlaylistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  CloudExportPlaylistID: z.string().nullable(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable()
});

export type DjmdCloudExportSongPlaylist = z.infer<typeof DjmdCloudExportSongPlaylistSchema>;

// ----------------------------------------------------------
// djmdCloudFilterPlaylist
// ----------------------------------------------------------
export const DjmdCloudFilterPlaylistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  PlaylistUUID: z.string().nullable(),
  Seq: z.number().int(),
  ParentID: z.string().nullable()
});

export type DjmdCloudFilterPlaylist = z.infer<typeof DjmdCloudFilterPlaylistSchema>;

// ----------------------------------------------------------
// djmdCloudProperty
// ----------------------------------------------------------
export const DjmdCloudPropertySchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Reserved1: z.string().nullable(),
  Reserved2: z.string().nullable(),
  Reserved3: z.string().nullable(),
  Reserved4: z.string().nullable(),
  Reserved5: z.string().nullable()
});

export type DjmdCloudProperty = z.infer<typeof DjmdCloudPropertySchema>;

// ----------------------------------------------------------
// djmdColor
// ----------------------------------------------------------
export const DjmdColorSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ColorCode: z.number().int().nullable(),
  SortKey: z.number().int().nullable(),
  Commnt: z.string().nullable()
});

export type DjmdColor = z.infer<typeof DjmdColorSchema>;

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

// ----------------------------------------------------------
// djmdCue
// ----------------------------------------------------------
export const DjmdCueSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID: z.string().nullable(),
  InMsec: z.number().int().nullable(),
  InFrame: z.number().int().nullable(),
  InMpegFrame: z.number().int().nullable(),
  InMpegAbs: z.number().int().nullable(),
  OutMsec: z.number().int().nullable(),
  OutFrame: z.number().int().nullable(),
  OutMpegFrame: z.number().int().nullable(),
  OutMpegAbs: z.number().int().nullable(),
  Kind: z.number().int().nullable(),
  Color: z.number().int().nullable(),
  ColorTableIndex: z.number().int().nullable(),
  ActiveLoop: z.number().int().nullable(),
  Comment: z.string().nullable(),
  BeatLoopSize: z.number().int().nullable(),
  CueMicrosec: z.number().int().nullable(),
  InPointSeekInfo: z.string().nullable(),
  OutPointSeekInfo: z.string().nullable(),
  ContentUUID: z.string().nullable()
});

export type DjmdCue = z.infer<typeof DjmdCueSchema>;

// ----------------------------------------------------------
// djmdDevice
// ----------------------------------------------------------
export const DjmdDeviceSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  MasterDBID: z.string().nullable(),
  Name: z.string().nullable()
});

export type DjmdDevice = z.infer<typeof DjmdDeviceSchema>;

// ----------------------------------------------------------
// djmdGenre
// ----------------------------------------------------------
export const DjmdGenreSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Name: z.string().nullable()
});

export type DjmdGenre = z.infer<typeof DjmdGenreSchema>;

// ----------------------------------------------------------
// djmdHistory
// ----------------------------------------------------------
export const DjmdHistorySchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Seq: z.number().int().nullable(),
  Name: z.string().nullable(),
  Attribute: z.number().int().nullable(),
  ParentID: z.string().nullable(),
  DateCreated: z.string().nullable()
});

export type DjmdHistory = z.infer<typeof DjmdHistorySchema>;

// ----------------------------------------------------------
// djmdHotCueBanklist
// ----------------------------------------------------------
export const DjmdHotCueBanklistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Seq: z.number().int().nullable(),
  Name: z.string().nullable(),
  ImagePath: z.string().nullable(),
  Attribute: z.number().int().nullable(),
  ParentID: z.string().nullable()
});

export type DjmdHotCueBanklist = z.infer<typeof DjmdHotCueBanklistSchema>;

// ----------------------------------------------------------
// djmdKey
// ----------------------------------------------------------
export const DjmdKeySchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ScaleName: z.string().nullable(),
  Seq: z.number().int().nullable()
});

export type DjmdKey = z.infer<typeof DjmdKeySchema>;

// ----------------------------------------------------------
// djmdLabel
// ----------------------------------------------------------
export const DjmdLabelSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Name: z.string().nullable()
});

export type DjmdLabel = z.infer<typeof DjmdLabelSchema>;

// ----------------------------------------------------------
// djmdMenuItems
// ----------------------------------------------------------
export const DjmdMenuItemsSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Class: z.number().int().nullable(),
  Name: z.string().nullable()
});

export type DjmdMenuItems = z.infer<typeof DjmdMenuItemsSchema>;

// ----------------------------------------------------------
// djmdMixerParam
// ----------------------------------------------------------
export const DjmdMixerParamSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID: z.string().nullable(),
  GainHigh: z.number().int().nullable(),
  GainLow: z.number().int().nullable(),
  PeakHigh: z.number().int().nullable(),
  PeakLow: z.number().int().nullable()
});

export type DjmdMixerParam = z.infer<typeof DjmdMixerParamSchema>;

// ----------------------------------------------------------
// djmdMyTag
// ----------------------------------------------------------
export const DjmdMyTagSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Seq: z.number().int().nullable(),
  Name: z.string().nullable(),
  Attribute: z.number().int().nullable(),
  ParentID: z.string().nullable()
});

export type DjmdMyTag = z.infer<typeof DjmdMyTagSchema>;

// ----------------------------------------------------------
// djmdPlaylist
// ----------------------------------------------------------
export const DjmdPlaylistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Seq: z.number().int().nullable(),
  Name: z.string().nullable(),
  ImagePath: z.string().nullable(),
  Attribute: z.number().int().nullable(),
  ParentID: z.string().nullable(),
  SmartList: z.string().nullable()
});

export type DjmdPlaylist = z.infer<typeof DjmdPlaylistSchema>;

// ----------------------------------------------------------
// djmdProperty  (database metadata, no sync fields)
// ----------------------------------------------------------
export const DjmdPropertySchema = z.object({
  DBID: z.string(),
  DBVersion: z.string().nullable(),
  BaseDBDrive: z.string().nullable(),
  CurrentDBDrive: z.string().nullable(),
  DeviceID: z.string().nullable(),
  Reserved1: z.string().nullable(),
  Reserved2: z.string().nullable(),
  Reserved3: z.string().nullable(),
  Reserved4: z.string().nullable(),
  Reserved5: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

export type DjmdProperty = z.infer<typeof DjmdPropertySchema>;

// ----------------------------------------------------------
// djmdRecommendLike
// ----------------------------------------------------------
export const DjmdRecommendLikeSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID1: z.string().nullable(),
  ContentID2: z.string().nullable(),
  LikeRate: z.number().int().nullable(),
  DataCreatedH: z.number().int().nullable(),
  DataCreatedL: z.number().int().nullable()
});

export type DjmdRecommendLike = z.infer<typeof DjmdRecommendLikeSchema>;

// ----------------------------------------------------------
// djmdRelatedTracks
// ----------------------------------------------------------
export const DjmdRelatedTracksSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Seq: z.number().int().nullable(),
  Name: z.string().nullable(),
  Attribute: z.number().int().nullable(),
  ParentID: z.string().nullable(),
  Criteria: z.string().nullable()
});

export type DjmdRelatedTracks = z.infer<typeof DjmdRelatedTracksSchema>;

// ----------------------------------------------------------
// djmdSampler
// ----------------------------------------------------------
export const DjmdSamplerSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Seq: z.number().int().nullable(),
  Name: z.string().nullable(),
  Attribute: z.number().int().nullable(),
  ParentID: z.string().nullable()
});

export type DjmdSampler = z.infer<typeof DjmdSamplerSchema>;

// ----------------------------------------------------------
// djmdSharedPlaylist  (no standard sync fields)
// ----------------------------------------------------------
export const DjmdSharedPlaylistSchema = z.object({
  ID: z.string(),
  data_selection: z.number().int(),
  edited_at: z.string().nullable(),
  int_1: z.number().int().nullable(),
  int_2: z.number().int().nullable(),
  str_1: z.string().nullable(),
  str_2: z.string().nullable(),
  text_1: z.string().nullable(),
  text_2: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

export type DjmdSharedPlaylist = z.infer<typeof DjmdSharedPlaylistSchema>;

// ----------------------------------------------------------
// djmdSharedPlaylistUser  (composite PK: ID + member_id)
// ----------------------------------------------------------
export const DjmdSharedPlaylistUserSchema = z.object({
  ID: z.string(),
  member_type: z.number().int(),
  member_id: z.string(),
  status: z.number().int(),
  invitation_expires_at: z.string().nullable(),
  invited_at: z.string().nullable(),
  joined_at: z.string().nullable(),
  int_1: z.number().int().nullable(),
  int_2: z.number().int().nullable(),
  str_1: z.string().nullable(),
  str_2: z.string().nullable(),
  text_1: z.string().nullable(),
  text_2: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

export type DjmdSharedPlaylistUser = z.infer<typeof DjmdSharedPlaylistUserSchema>;

// ----------------------------------------------------------
// djmdSongHistory
// ----------------------------------------------------------
export const DjmdSongHistorySchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  HistoryID: z.string().nullable(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable()
});

export type DjmdSongHistory = z.infer<typeof DjmdSongHistorySchema>;

// ----------------------------------------------------------
// djmdSongHotCueBanklist
// ----------------------------------------------------------
export const DjmdSongHotCueBanklistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  HotCueBanklistID: z.string().nullable(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable(),
  CueID: z.string().nullable(),
  InMsec: z.number().int().nullable(),
  InFrame: z.number().int().nullable(),
  InMpegFrame: z.number().int().nullable(),
  InMpegAbs: z.number().int().nullable(),
  OutMsec: z.number().int().nullable(),
  OutFrame: z.number().int().nullable(),
  OutMpegFrame: z.number().int().nullable(),
  OutMpegAbs: z.number().int().nullable(),
  Color: z.number().int().nullable(),
  ColorTableIndex: z.number().int().nullable(),
  ActiveLoop: z.number().int().nullable(),
  Comment: z.string().nullable(),
  BeatLoopSize: z.number().int().nullable(),
  CueMicrosec: z.number().int().nullable(),
  InPointSeekInfo: z.string().nullable(),
  OutPointSeekInfo: z.string().nullable(),
  HotCueBanklistUUID: z.string().nullable()
});

export type DjmdSongHotCueBanklist = z.infer<typeof DjmdSongHotCueBanklistSchema>;

// ----------------------------------------------------------
// djmdSongMyTag
// ----------------------------------------------------------
export const DjmdSongMyTagSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  MyTagID: z.string().nullable(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable()
});

export type DjmdSongMyTag = z.infer<typeof DjmdSongMyTagSchema>;

// ----------------------------------------------------------
// djmdSongPlaylist
// ----------------------------------------------------------
export const DjmdSongPlaylistSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  PlaylistID: z.string().nullable(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable()
});

export type DjmdSongPlaylist = z.infer<typeof DjmdSongPlaylistSchema>;

// ----------------------------------------------------------
// djmdSongRelatedTracks
// ----------------------------------------------------------
export const DjmdSongRelatedTracksSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  RelatedTracksID: z.string().nullable(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable()
});

export type DjmdSongRelatedTracks = z.infer<typeof DjmdSongRelatedTracksSchema>;

// ----------------------------------------------------------
// djmdSongSampler
// ----------------------------------------------------------
export const DjmdSongSamplerSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  SamplerID: z.string().nullable(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable()
});

export type DjmdSongSampler = z.infer<typeof DjmdSongSamplerSchema>;

// ----------------------------------------------------------
// djmdSongTagList
// ----------------------------------------------------------
export const DjmdSongTagListSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  ContentID: z.string().nullable(),
  TrackNo: z.number().int().nullable()
});

export type DjmdSongTagList = z.infer<typeof DjmdSongTagListSchema>;

// ----------------------------------------------------------
// djmdSort
// ----------------------------------------------------------
export const DjmdSortSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  MenuItemID: z.string().nullable(),
  Seq: z.number().int().nullable(),
  Disable: z.number().int().nullable()
});

export type DjmdSort = z.infer<typeof DjmdSortSchema>;

// ----------------------------------------------------------
// hotCueBanklistCue
// ----------------------------------------------------------
export const HotCueBanklistCueSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  HotCueBanklistID: z.string().nullable(),
  Cues: z.string().nullable(), // JSON string
  rb_cue_count: z.number().int().nullable()
});

export type HotCueBanklistCue = z.infer<typeof HotCueBanklistCueSchema>;

// ----------------------------------------------------------
// imageFile
// ----------------------------------------------------------
export const ImageFileSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  TableName: z.string().nullable(),
  TargetUUID: z.string().nullable(),
  TargetID: z.string().nullable(),
  Path: z.string().nullable(),
  Hash: z.string().nullable(),
  Size: z.number().int().nullable(),
  rb_local_path: z.string().nullable(),
  rb_insync_hash: z.string().nullable(),
  rb_insync_local_usn: z.number().int().nullable(),
  rb_file_hash_dirty: z.number().int(),
  rb_local_file_status: z.number().int(),
  rb_in_progress: z.number().int(), // TINYINT(1)
  rb_process_type: z.number().int(),
  rb_temp_path: z.string().nullable(),
  rb_priority: z.number().int(),
  rb_file_size_dirty: z.number().int()
});

export type ImageFile = z.infer<typeof ImageFileSchema>;

// ----------------------------------------------------------
// settingFile
// ----------------------------------------------------------
export const SettingFileSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  Path: z.string().nullable(),
  Hash: z.string().nullable(),
  Size: z.number().int().nullable(),
  rb_local_path: z.string().nullable(),
  rb_insync_hash: z.string().nullable(),
  rb_insync_local_usn: z.number().int().nullable(),
  rb_file_hash_dirty: z.number().int(),
  rb_file_size_dirty: z.number().int()
});

export type SettingFile = z.infer<typeof SettingFileSchema>;

// ----------------------------------------------------------
// uuidIDMap
// ----------------------------------------------------------
export const UuidIDMapSchema = RbSyncBaseSchema.extend({
  ID: z.string(),
  TableName: z.string().nullable(),
  TargetUUID: z.string().nullable(),
  CurrentID: z.string().nullable()
});

export type UuidIDMap = z.infer<typeof UuidIDMapSchema>;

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
