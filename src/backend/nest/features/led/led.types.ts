import z from "zod";
import {
  AutomationParamSchema,
  EditStatsSchema,
  SectionKindSchema,
  AutomationSchema,
  KeyframeSchema,
  ChildRegionSchema,
  ParentRegionSchema,
  RegionInputSchema,
  RegionSchema,
  RgbSchema,
  StoredRegionSchema,
  WledCatalogSchema,
  SongSettingsSchema,
  StageObjectSchema,
  StageSchema,
  StagesSchema,
  StripGroupSchema,
  WledDeviceSchema,
  WledEffectSchema
} from "./led.schemas";

// --- data model (source of truth = led.schemas.ts, so validation can't drift) ---

export type Rgb = z.infer<typeof RgbSchema>;
export type WledEffect = z.infer<typeof WledEffectSchema>;
export type AutomationParam = z.infer<typeof AutomationParamSchema>;
export type Keyframe = z.infer<typeof KeyframeSchema>;
export type Automation = z.infer<typeof AutomationSchema>;

/**
 * A time window on a song bound to a WLED effect. It plays on every strip of the
 * scene, spread over them as `spread` says (canvas.ts). A linked child (`parentId`)
 * comes resolved: its look is its parent's (region-links.ts).
 */
export type Region = z.infer<typeof RegionSchema>;
export type ParentRegion = z.infer<typeof ParentRegionSchema>;
export type ChildRegion = z.infer<typeof ChildRegionSchema>;
/** A region as stored: a child keeps only its placement and parent. */
export type StoredRegion = z.infer<typeof StoredRegionSchema>;
export type RegionInput = z.infer<typeof RegionInputSchema>;

export type SongSettings = z.infer<typeof SongSettingsSchema>;
export type EditStats = z.infer<typeof EditStatsSchema>;
export type SectionKindName = z.infer<typeof SectionKindSchema>;

export type WledDevice = z.infer<typeof WledDeviceSchema>;
export type StageObject = z.infer<typeof StageObjectSchema>;
export type Stage = z.infer<typeof StageSchema>;
export type Stages = z.infer<typeof StagesSchema>;
export type StripGroup = z.infer<typeof StripGroupSchema>;
export type WledDeviceInput = Omit<WledDevice, "id"> & { id?: string };

/** Effect/palette/segment metadata read from a WLED device's JSON API. */
/** A WLED device found on the network (see WledDiscovery). */
export interface DiscoveredWled {
  mac: string;
  /** WLED's server description (Config > User Interface). */
  name: string;
  host: string;
  ver: string;
  ledCount: number;
}

export type WledCatalog = z.infer<typeof WledCatalogSchema>;

// --- runtime-only types (no validation needed) ---

/** One frame of a device's current LED colors (WLED live view). */
export interface WledLiveFrame {
  deviceId: string;
  /** LEDs per row; equals the LED count for a 1D strip. */
  width: number;
  height: number;
  /** RGB triplets, row by row. */
  rgb: Uint8Array;
}

export type LiveFrameListener = (frame: WledLiveFrame) => void;

export type TransportStatus = "stopped" | "playing" | "paused";

export interface TransportState {
  status: TransportStatus;
  timeMs: number;
}

/** A device's link as the app sees it right now (header badge). */
export interface DeviceHealth {
  id: string;
  name: string;
  host: string;
  /** WebSocket (JSON commands) open. */
  connected: boolean;
  /** Takes the UDP state stream (festival_fx). */
  streaming: boolean;
  /** Its firmware can show a window of the scene canvas (canvas.ts), so regions can spread. */
  windows: boolean;
  /** Measured delay from sending to the LEDs (ms); null until measured. */
  delayMs: number | null;
  /** The device's frame rate, from the latency probe; null until measured. */
  fps: number | null;
  /** Its live LED view is streamed to the app (costs WiFi airtime). */
  liveView: boolean;
  /** festival_fx effects on the device the app doesn't know (other firmware), a few by name. */
  unknownEffects: string[];
  unknownEffectCount: number;
}
