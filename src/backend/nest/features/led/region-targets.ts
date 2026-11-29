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
