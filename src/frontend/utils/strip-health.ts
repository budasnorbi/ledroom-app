import type { DeviceHealth } from "@backend/nest/features/led/led.types";

/** Above this measured delay (ms) the LEDs feel late even when compensated. */
export const HIGH_DELAY_MS = 100;
/** A delay this many times its recent low (and SPIKE_MIN_MS above it) counts as a spike. */
const SPIKE_FACTOR = 2;
const SPIKE_MIN_MS = 20;

export type HealthLevel = "ok" | "warn" | "down";

export interface HealthView {
  level: HealthLevel;
  /** Short text after the strip's name, e.g. "23 ms". */
  text: string;
  /** Explanation on hover, one point per line. */
  details: string[];
}

/**
 * How a strip's link reads in the header: down when the app can't reach it, a
 * warning for a JSON-only link, a high or spiking delay or effects the app doesn't
 * know. `lowDelayMs` = the lowest delay measured recently (to spot spikes).
 */
export function healthView(h: DeviceHealth, lowDelayMs: number | null): HealthView {
  if (!h.connected && !h.streaming)
    return {
      level: "down",
      text: "offline",
      details: [`${h.name} (${h.host}) is not reachable: check its power and WiFi.`]
    };
  const details: string[] = [];
  let warn = false;
  if (!h.streaming) {
    warn = true;
    details.push("No UDP state stream (festival_fx missing): effects go over JSON, less exact.");
  }
  if (h.delayMs !== null) {
    const spike =
      lowDelayMs !== null &&
      h.delayMs > lowDelayMs * SPIKE_FACTOR &&
      h.delayMs - lowDelayMs > SPIKE_MIN_MS;
    details.push(
      `Delay to the LEDs: ${Math.round(h.delayMs)} ms` +
        (lowDelayMs !== null ? ` (recent low ${Math.round(lowDelayMs)} ms)` : "") +
        (h.fps ? `, ${h.fps} fps` : "")
    );
    if (h.delayMs > HIGH_DELAY_MS || spike) {
      warn = true;
      details.push(
        h.liveView
          ? "Delay high: the live LED view streams over WiFi and costs airtime. Turn it off while playing, or use Ethernet."
          : "Delay high: the WiFi link is busy or weak. Move the strip closer to the router, or use Ethernet."
      );
    }
  }
  if (h.unknownEffectCount > 0) {
    warn = true;
    const names = h.unknownEffects.map((n) => n.replace(/^Fest /, "")).join(", ");
    const more = h.unknownEffectCount - h.unknownEffects.length;
    details.push(
      `${h.unknownEffectCount} effects on the strip are unknown to the app (${names}${more > 0 ? ` +${more}` : ""}): it runs other firmware. Flash the firmware built from this repo.`
    );
  }
  return {
    level: warn ? "warn" : "ok",
    text: h.delayMs !== null ? `${Math.round(h.delayMs)} ms` : h.streaming ? "…" : "JSON",
    details
  };
}
