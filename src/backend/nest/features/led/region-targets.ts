import type { Region } from "./led.types";

/**
 * Whether a region plays on a device: on its own device, or on every device
 * when it is sent to all strips (then `deviceId` only says whose effect list
 * the editor shows).
 */
export const playsOn = (
  region: Pick<Region, "deviceId" | "allStrips">,
  deviceId: string
): boolean => !!region.allStrips || region.deviceId === deviceId;

/**
 * The strip segments a region plays on: with `allSegments` every one of the
 * strip's own segments (`ownSegIds`; while they aren't known yet, `segId`),
 * else its `segId`.
 */
export const segIdsOf = (
  region: Pick<Region, "segId" | "allSegments">,
  ownSegIds: readonly number[]
): number[] => (region.allSegments && ownSegIds.length ? [...ownSegIds] : [region.segId]);
