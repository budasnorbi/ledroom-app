import { EFFECTS } from "@backend/nest/features/led/effect-catalog";
import { LOOKS } from "@backend/nest/features/led/fest-looks-table";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { PREVIEW_COLORS, previewFrame } from "@render/utils/effect-preview";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

/**
 * The app and the festival_fx firmware (WLED repo in firmware/WLED) must know
 * the same effects: the app previews each one (fest-render.ts mirrors
 * festival_fx.cpp) and the generator / AI pick them by name. Skipped when the
 * WLED repo is not there.
 */
const FIRMWARE = path.resolve(
  __dirname,
  "../../firmware/WLED/usermods/festival_fx/festival_fx.cpp"
);
/** The generated table of look effects (gen_looks.py). */
const LOOK_TABLE = path.resolve(
  __dirname,
  "../../firmware/WLED/usermods/festival_fx/fest_looks_table.h"
);
/** The looks' engine, with the looks that made room for other effects. */
const LOOKS_ENGINE = path.resolve(
  __dirname,
  "../../firmware/WLED/usermods/festival_fx/fest_looks.h"
);
const hasFirmware = fs.existsSync(FIRMWARE);

/** Effect names and slider defaults from the firmware's PROGMEM metadata strings. */
function firmwareEffects(): Map<string, string> {
  const source = fs.readFileSync(FIRMWARE, "utf8") + fs.readFileSync(LOOK_TABLE, "utf8");
  return new Map(
    [...source.matchAll(/PROGMEM = "((?:Fest|Beat) [^@"]+)@?([^"]*)"/g)].map((m) => [m[1], m[2]])
  );
}

describe.skipIf(!hasFirmware)("app ↔ festival_fx firmware", () => {
  const firmware = hasFirmware ? firmwareEffects() : new Map<string, string>();
  const effect = { ...DEFAULT_WLED_EFFECT, col: PREVIEW_COLORS, clock: true, period: 1 };

  it("finds the firmware's effects", () => {
    expect(firmware.size).toBeGreaterThan(40);
  });

  it("has a catalog entry for every firmware effect, with the firmware's metadata", () => {
    const catalog = new Map(EFFECTS.map((e) => [e.name, e.data]));
    expect([...firmware.keys()].filter((name) => !catalog.has(name))).toEqual([]);
    expect([...catalog.keys()].filter((name) => !firmware.has(name))).toEqual([]);
    const differs = [...firmware].filter(([name, data]) => catalog.get(name) !== data);
    expect(differs).toEqual([]);
  });

  it("gives no look the name of a hand-written effect (effects are found by name)", () => {
    const handwritten = new Set(
      [...fs.readFileSync(FIRMWARE, "utf8").matchAll(/PROGMEM = "(Fest [^@"]+)@/g)].map((m) => m[1])
    );
    expect(Object.keys(LOOKS).filter((name) => handwritten.has(name))).toEqual([]);
  });

  it("knows the same look recipes as the firmware", () => {
    const rows = [
      ...fs
        .readFileSync(LOOK_TABLE, "utf8")
        .matchAll(/\{ LS_(\w+), LM_(\w+), LF_(\w+), LE_(\w+), LC_(\w+) \}, \/\/ (.+)/g)
    ];
    expect(rows.length).toBe(Object.keys(LOOKS).length);
    const looks: Record<string, unknown> = LOOKS;
    for (const [, shape, motion, frame, env, color, name] of rows)
      expect(looks[name.trim()]).toEqual({ shape, motion, frame, env, color });
  });

  it("fits WLED's 255 effect slots with Solid, the 10 kept stock effects and the retired looks gone", () => {
    const source = fs.readFileSync(LOOKS_ENGINE, "utf8");
    const list = /RETIRED_LOOKS\[\] = \{([^}]*)\}/.exec(source)![1];
    const retired = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(retired.filter((name) => !(name in LOOKS))).toEqual([]);
    expect(1 + 10 + firmware.size - retired.length).toBeLessThanOrEqual(255);
  });

  it("previews every firmware effect", () => {
    const missing = [...firmware.keys()].filter(
      (name) => previewFrame(name, effect, 36, 0.3, true) === null
    );
    expect(missing).toEqual([]);
  });
});
