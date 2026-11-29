/**
 * A look effect's recipe (festival_fx fest_looks.h, drawn by renderFest()): the
 * table of looks is generated (fest-looks-table.ts, by the firmware's
 * gen_looks.py) so app and firmware always know the same ones.
 */
export interface Look {
  shape: "BEAM" | "DOT" | "BAR" | "FILL" | "WAVE" | "SPARK" | "NOISE";
  motion:
    | "SWEEP"
    | "PINGPONG"
    | "BOUNCE"
    | "EASE_IN"
    | "EASE_OUT"
    | "SINE"
    | "ORBIT"
    | "JUMP"
    | "FIXED";
  frame: "STRIP" | "ENDS" | "CENTER";
  env: "HOLD" | "DECAY" | "SWELL" | "STROBE" | "GATE";
  color: "FX" | "ALTERNATE" | "ALONG" | "PER_COPY" | "PER_CYCLE";
}
