/** LED count assumed for a strip whose catalog was never read (it was never reachable). */
export const DEFAULT_LED_COUNT = 60;

/** Most lines a stage object can have. */
export const MAX_OBJECT_LINES = 32;

/** Longest name of a stage or strip group. */
export const MAX_STAGE_NAME = 60;

/** Beats per bar assumed for bar-phase math (4/4). */
export const BEATS_PER_BAR = 4;

/** How often the region scheduler checks for region boundaries while playing. */
export const SCHEDULER_INTERVAL_MS = 10;

/** How often automated (curve) parameters are re-sent to WLED while playing, at most. */
export const AUTOMATION_INTERVAL_MS = 33;

/**
 * How often the full segment state is streamed over UDP to devices that support
 * it (festival_fx), at most. Region changes are sent right away.
 */
export const WLED_STREAM_INTERVAL_MS = 25;

/**
 * Streamed regions are sent this long (ms) before they start, holding their first
 * frame until then: a region switched only when the scheduler's tick notices its
 * start reaches the strip a tick and a frame late, and loses a short first beat
 * (a strobe or heartbeat flash shorter than that). One tick (Windows timers: ~16 ms)
 * plus a little, so the held frame shows at most about a frame early.
 */
export const SWITCH_AHEAD_MS = 20;

/**
 * Devices that take the lookahead block (festival_fx `fahead`) get each segment's
 * next state up to this long (ms) before it is due and switch on their own, so a
 * late or lost packet (WiFi stall) doesn't delay a region switch.
 */
export const STREAM_LOOKAHEAD_MS = 500;

/** Per-address timeout of the network scan for WLED devices. */
export const WLED_DISCOVERY_PROBE_TIMEOUT_MS = 800;
/** Background rescan, so saved devices follow IP changes (DHCP). */
export const WLED_DISCOVERY_RESCAN_MS = 5 * 60 * 1000;

/** How often streaming devices are pinged to measure their delay. */
export const WLED_PING_INTERVAL_MS = 1000;
/** Round trips kept per device; the median is used, so single slow packets don't count. */
export const WLED_PING_SAMPLES = 15;

/** Segment limit assumed when a device doesn't report `maxseg` (WLED on ESP8266). */
export const WLED_DEFAULT_MAX_SEGMENTS = 16;

/**
 * Name of the WLED segments DJ mode creates for deck 2's layer (over the LEDs of
 * the strip's own segments). They are not offered for regions.
 */
export const DJ_LAYER_SEGMENT_NAME = "LEDroom deck 2";

/** Highest region layer (0 = the strip's own segments; layers 1.. play on overlay segments). */
export const MAX_REGION_LAYER = 2;

/** Name of the overlay segments a region layer plays on (shown to the user as "Layer n"). */
export const regionLayerSegmentName = (layer: number): string => `LEDroom layer ${layer + 1}`;

/** Segments the app creates itself (DJ deck 2, region layers): not offered for regions. */
export const isAppSegment = (name: string | undefined): boolean =>
  name === DJ_LAYER_SEGMENT_NAME || !!name?.startsWith("LEDroom layer ");

/** WLED segment blend mode of overlay segments (FX.h Segment::blendMode: 10 = screen). */
export const OVERLAY_BLEND_MODE = 10;
/** Blend mode of a darkening layer region (FX.h Segment::blendMode: 6 = multiply). */
export const MULTIPLY_BLEND_MODE = 6;

/** The blend mode a region's segment needs: layer regions only (the base layer keeps its own). */
export const layerBlendMode = (region: {
  layer?: number;
  effect: { blend?: "darken" };
}): number | undefined =>
  region.layer
    ? region.effect.blend === "darken"
      ? MULTIPLY_BLEND_MODE
      : OVERLAY_BLEND_MODE
    : undefined;

/** WLED HTTP request timeout (catalog fetch, state fallback). */
export const WLED_HTTP_TIMEOUT_MS = 3000;

/** WLED firmware defaults (wled00/FX.h WLED_FPS, MIN_FRAME_DELAY on ESP32) if the config can't be read. */
export const WLED_DEFAULT_FPS = 42;
export const WLED_MIN_FRAME_DELAY_MS = 2;

/**
 * Holding a regular WLED effect (no cycle clock) uses WLED's segment freeze, sent
 * once the new settings had time to render: this many device frames plus a margin
 * for message handling. Kept short, since the effect keeps animating until then
 * and each paused edit would otherwise move it on visibly.
 */
export const WLED_FREEZE_FRAMES = 2;
export const WLED_FREEZE_MARGIN_MS = 10;
/** Frame time assumed when the device catalog is not loaded yet (WLED default 42 fps). */
export const WLED_DEFAULT_FRAME_MS = 24;

/** WebSocket reconnect backoff bounds. */
export const WLED_WS_RETRY_MIN_MS = 500;
export const WLED_WS_RETRY_MAX_MS = 10000;
