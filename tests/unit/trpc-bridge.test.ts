import { callProcedure } from "@backend/trpc-bridge";
import { describe, expect, it, vi } from "vitest";

describe("IPC tRPC bridge", () => {
  it("runs the named procedure with its parsed input", () => {
    const ledSeek = vi.fn(() => "state");
    const result = callProcedure(
      { ledSeek },
      { procedureName: "ledSeek", data: JSON.stringify({ timeMs: 1500 }) }
    );
    expect(ledSeek).toHaveBeenCalledWith({ timeMs: 1500 });
    expect(result).toBe("state");
  });

  it("passes a call without input as undefined, so optional inputs validate", () => {
    const ledPlay = vi.fn();
    callProcedure({ ledPlay }, { procedureName: "ledPlay", data: "null" });
    expect(ledPlay).toHaveBeenCalledWith(undefined);
  });

  it("keeps falsy inputs that are real values", () => {
    const proc = vi.fn();
    callProcedure({ proc }, { procedureName: "proc", data: "0" });
    callProcedure({ proc }, { procedureName: "proc", data: "false" });
    expect(proc.mock.calls).toEqual([[0], [false]]);
  });

  it("fails on an unknown procedure instead of answering nothing", () => {
    expect(() => callProcedure({}, { procedureName: "nope", data: "null" })).toThrow(
      'Unknown procedure "nope"'
    );
  });

  it("fails on a name that is no procedure", () => {
    expect(() =>
      callProcedure({ notAFunction: 1 }, { procedureName: "notAFunction", data: "null" })
    ).toThrow(/Unknown procedure/);
  });

  it("hands the procedure's own failure on", async () => {
    const failing = async () => {
      throw new Error("Not found");
    };
    await expect(
      callProcedure({ failing }, { procedureName: "failing", data: "null" })
    ).rejects.toThrow("Not found");
  });
});
