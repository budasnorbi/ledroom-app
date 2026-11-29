import type { Look } from "@backend/nest/features/led/look-recipe";

export type { Look };

/** Most copies of a look, set by its Copies slider (c3; as MAX_LOOK_COPIES in the firmware). */
export const MAX_LOOK_COPIES = 6;

const wrap = (x: number, m: number) => x - Math.floor(x / m) * m;

/** Position (0..1 of the span) and direction of travel of a copy at phase u (C++ lookMotion()). */
export function lookMotion(motion: Look["motion"], u: number): { pos: number; dir: number } {
  switch (motion) {
    case "PINGPONG":
      return { pos: 1 - Math.abs(2 * u - 1), dir: u < 0.5 ? 1 : -1 };
    case "BOUNCE":
      return { pos: 4 * u * (1 - u), dir: u < 0.5 ? 1 : -1 };
    case "EASE_IN":
      return { pos: u * u, dir: 1 };
    case "EASE_OUT":
      return { pos: 1 - (1 - u) * (1 - u), dir: 1 };
    case "SINE":
      return { pos: 0.5 - 0.5 * Math.cos(2 * Math.PI * u), dir: u < 0.5 ? 1 : -1 };
    case "ORBIT":
      return { pos: wrap(2 * u, 1), dir: 1 };
    default:
      return { pos: u, dir: 1 };
  }
}

/** Brightness of a copy over its cycle phase u (C++ lookEnvelope()). */
export function lookEnvelope(env: Look["env"], u: number): number {
  switch (env) {
    case "DECAY":
      return (1 - u) * (1 - u);
    case "SWELL":
      return 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
    case "STROBE":
      return u < 0.12 ? 1 : 0;
    case "GATE":
      return wrap(u, 0.5) < 0.25 ? 1 : 0;
    default:
      return 1;
  }
}
