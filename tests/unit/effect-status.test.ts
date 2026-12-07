import { describe, expect, it } from "vitest";
import { effectIssue, effectIssueText } from "@renderer/utils/effect-status";

const region = (effect: { fx: number; fxName?: string }) =>
  ({ effect }) as Parameters<typeof effectIssue>[0];

describe("effectIssue", () => {
  it("is null while the catalog loads", () => {
    expect(effectIssue(region({ fx: 5, fxName: "Fest Wave" }), undefined)).toBeNull();
  });

  it("is null when the device has the effect under that number", () => {
    expect(
      effectIssue(region({ fx: 5, fxName: "Fest Aurora" }), { effects: { 5: "Fest Aurora" } })
    ).toBeNull();
  });

  it("reports 'missing' when the slot holds another effect", () => {
    const issue = effectIssue(region({ fx: 5, fxName: "Fest Aurora" }), {
      effects: { 5: "Solid" }
    });
    expect(issue).toEqual({ kind: "missing", expected: "Fest Aurora", onDevice: "Solid" });
  });

  it("reports 'noPreview' for an unknown Fest effect the slot does hold", () => {
    const issue = effectIssue(region({ fx: 5, fxName: undefined }), {
      effects: { 5: "Fest From The Future" }
    });
    expect(issue).toEqual({ kind: "noPreview", onDevice: "Fest From The Future" });
  });

  it("explains each issue without the 'Fest ' prefix", () => {
    expect(
      effectIssueText({ kind: "missing", expected: "Fest Aurora", onDevice: "Solid" })
    ).toContain('has no "Aurora": it plays "Solid"');
    expect(effectIssueText({ kind: "noPreview", onDevice: "Fest X" })).toContain(
      'No app preview for "X"'
    );
  });
});
