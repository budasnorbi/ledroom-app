import {
  checkPlan,
  LookHistory,
  shuffled
} from "@backend/nest/features/show-director/show-director.service";
import fs from "fs";
import os from "os";
import path from "path";
import type {
  EffectControlsInfo,
  PlanLook,
  SectionSummary
} from "@backend/nest/features/show-director/show-plan";
import { describe, expect, it } from "vitest";

const section = (index: number, kind: SectionSummary["kind"]): SectionSummary => ({
  index,
  kind,
  startBar: 1 + index * 16,
  bars: 16,
  energy: 0.5,
  bass: 0.5,
  breaks: 0,
  partEnergy: [0.5, 0.5]
});
const sections = [section(0, "calm"), section(2, "drop")];
const CALM = ["Fest Scanner", "Beat Breathe"];
const DROP = ["Fest Strobe", "Fest Laser"];
const CONTROLS: Record<string, EffectControlsInfo> = {
  "Fest Scanner": {
    sliders: [
      { key: "ix", label: "Size" },
      { key: "c1", label: "Tail" }
    ],
    options: [{ key: "o2", label: "Dual" }]
  },
  "Beat Breathe": { sliders: [], options: [] },
  "Fest Strobe": {
    sliders: [
      { key: "ix", label: "Duty" },
      { key: "c1", label: "Decay" }
    ],
    options: []
  },
  "Fest Laser": {
    sliders: [
      { key: "ix", label: "Width" },
      { key: "c1", label: "Tail" }
    ],
    options: [{ key: "o2", label: "From center" }]
  }
};
const look = (effect: string, over: Partial<PlanLook> = {}): PlanLook => ({
  effect,
  params: {},
  options: {},
  curves: [],
  ...over
});
const answer = (sectionsOut: unknown[], over: Record<string, unknown> = {}) => ({
  reason: "",
  style: "hard",
  main: "#ff0033",
  accent: "#00c8ff",
  sections: sectionsOut,
  ...over
});
const check = (a: unknown) => checkPlan(a, sections, CALM, DROP, CONTROLS);

describe("checkPlan", () => {
  it("keeps a good answer with settings and curves", () => {
    const plan = check(
      answer([
        {
          index: 0,
          looks: [
            look("Fest Scanner", {
              params: { ix: 40 },
              options: { o2: true },
              curves: [
                {
                  param: "bri",
                  points: [
                    { at: 1, v: 255, bend: 0 },
                    { at: 0, v: 80, bend: 0.3 }
                  ]
                }
              ]
            })
          ],
          speed: 1
        },
        { index: 2, looks: [look("Fest Laser"), look("Fest Strobe")], speed: 2 }
      ])
    )!;
    expect(plan.colors).toEqual([
      [255, 0, 51],
      [0, 200, 255]
    ]);
    expect(plan.hard).toBe(true);
    const scanner = plan.sections[0].looks[0];
    expect(scanner.params).toEqual({ ix: 40 });
    expect(scanner.options).toEqual({ o2: true });
    // points sorted by time
    expect(scanner.curves[0].points.map((p) => p.at)).toEqual([0, 1]);
    expect(plan.sections[1].looks.map((l) => l.effect)).toEqual(["Fest Laser", "Fest Strobe"]);
  });

  it("drops settings the effect doesn't have and clamps values", () => {
    const plan = check(
      answer([
        {
          index: 2,
          looks: [
            look("Fest Strobe", {
              params: { ix: 999, c2: 50 },
              options: { o2: true },
              curves: [
                {
                  param: "c3",
                  points: [
                    { at: 0, v: 1, bend: 0 },
                    { at: 1, v: 9, bend: 0 }
                  ]
                },
                {
                  param: "c1",
                  points: [
                    { at: 0, v: 300, bend: 2 },
                    { at: 1, v: 9, bend: 0 }
                  ]
                },
                { param: "c1", points: [{ at: 0, v: 1, bend: 0 }] }
              ]
            })
          ],
          speed: 1
        }
      ])
    )!;
    const strobe = plan.sections[0].looks[0];
    expect(strobe.params).toEqual({ ix: 255 }); // no Custom 2 on Strobe
    expect(strobe.options).toEqual({}); // no checkbox 2 on Strobe
    expect(strobe.curves).toEqual([
      {
        param: "c1",
        points: [
          { at: 0, v: 255, bend: 1 },
          { at: 1, v: 9, bend: 0 }
        ]
      }
    ]);
  });

  it("drops colors that are black, white or too alike", () => {
    const s = [{ index: 0, looks: [look("Fest Scanner")], speed: 1 }];
    expect(check(answer(s, { main: "#000000" }))!.colors).toBeNull();
    expect(check(answer(s, { main: "#ffffff" }))!.colors).toBeNull();
    expect(check(answer(s, { main: "#ff0000", accent: "#ff2200" }))!.colors).toBeNull();
  });

  it("keeps looks only where their kind fits", () => {
    const plan = check(
      answer([
        { index: 0, looks: [look("Fest Strobe"), look("Beat Breathe")], speed: 1 }, // no strobe in calm
        { index: 2, looks: [look("Beat Breathe")], speed: 1 }, // no breathe in a drop
        { index: 7, looks: [look("Fest Laser")], speed: 1 } // unknown section
      ])
    )!;
    expect(plan.sections).toEqual([{ index: 0, looks: [look("Beat Breathe")], speed: 1 }]);
  });

  it("rejects answers without usable looks", () => {
    expect(check(null)).toBeNull();
    expect(check(answer([{ index: 2, looks: [look("Beat Breathe")], speed: 1 }]))).toBeNull();
  });
});

describe("variety across songs", () => {
  it("lists the effects in an order of its own per song, the same every time", () => {
    const items = Array.from({ length: 12 }, (_, i) => i);
    expect(shuffled(items, "Desire")).toEqual(shuffled(items, "Desire"));
    expect(shuffled(items, "Desire")).not.toEqual(shuffled(items, "Virus"));
    expect([...shuffled(items, "Virus")].sort((a, b) => a - b)).toEqual(items);
  });

  it("remembers the looks of recent songs and counts the most used", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-"));
    const file = path.join(dir, "history.json");
    const history = new LookHistory(file);
    const plan = (calm: string, drop: string) => ({
      colors: null,
      hard: true,
      reason: "",
      sections: [
        { index: 0, looks: [look(calm)], speed: 1 },
        { index: 2, looks: [look(drop)], speed: 1 }
      ]
    });
    history.add("A", plan("Fest Scanner", "Fest Laser"), sections);
    history.add("B", plan("Fest Scanner", "Fest Strobe"), sections);
    history.add("A", plan("Beat Breathe", "Fest Laser"), sections); // A again: replaced
    expect(history.mostUsed()).toEqual({
      calm: { "Fest Scanner": 1, "Beat Breathe": 1 },
      drop: { "Fest Strobe": 1, "Fest Laser": 1 }
    });
    // read back from the file
    expect(new LookHistory(file).mostUsed().drop["Fest Laser"]).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
