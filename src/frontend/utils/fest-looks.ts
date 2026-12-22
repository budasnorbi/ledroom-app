import type { Look } from "@backend/nest/features/led/look-recipe";

export type { Look };

/** Most copies of a look, set by its Copies slider (c3; as MAX_LOOK_COPIES in the firmware). */
export const MAX_LOOK_COPIES = 6;

const wrap = (x: number, m: number) => x - Math.floor(x / m) * m;

/**
 * WLED's sin16_t() (wled00/wled_math.cpp): Bhaskara I's integer sine, theta
 * 0..65535 = one turn, result -32767..32767. The firmware's effects draw with it
 * (sin_approx/cos_approx), off from Math.sin by up to 0.0015: enough to move a
 * sharp beam edge by a visible step, so the app uses the same.
 */
function sin16(theta: number): number {
  theta &= 0xffff;
  let scale = 1;
  if (theta > 0x7fff) {
    theta = 0xffff - theta;
    scale = -1;
  }
  const precal = theta * (0x7fff - theta);
  return Math.trunc((precal * 4 * 0x7fff) / (1342095361 - precal)) * scale;
}
/** Radians to sin16 units, as the C++ float (0xFFFF / M_TWOPI). */
const TURN = Math.fround(0xffff / (2 * Math.PI));
/** C++ sin_approx(): the float multiply, then truncation towards zero like its (int) cast. */
export const sinApprox = (theta: number) => sin16(Math.trunc(Math.fround(theta * TURN))) / 0x7fff;
/** C++ cos_approx(). */
export const cosApprox = (theta: number) =>
  sin16(Math.trunc(Math.fround(theta * TURN)) + 0x4000) / 0x7fff;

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
      return { pos: 0.5 - 0.5 * cosApprox(2 * Math.PI * u), dir: u < 0.5 ? 1 : -1 };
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
      return 0.5 - 0.5 * cosApprox(2 * Math.PI * u);
    case "STROBE":
      return u < 0.12 ? 1 : 0;
    case "GATE":
      return wrap(u, 0.5) < 0.25 ? 1 : 0;
    default:
      return 1;
  }
}
