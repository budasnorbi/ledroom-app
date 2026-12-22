import { parseDevCommand } from "@backend/dev-control";
import { describe, expect, it } from "vitest";

const parse = (method: string, path: string) => parseDevCommand(method, new URL(path, "http://localhost"));

describe("parseDevCommand (the development control Claude drives the editor with)", () => {
  it("reads loop and seek requests", () => {
    expect(parse("POST", "/loop?region=r1")).toEqual({ name: "loop", regionId: "r1" });
    expect(parse("POST", "/loop")).toEqual({ name: "loop", regionId: null });
    expect(parse("POST", "/seek?ms=111800")).toEqual({ name: "seek", ms: 111800, play: false });
    expect(parse("POST", "/seek?ms=111800.5&play=1")).toEqual({ name: "seek", ms: 111800.5, play: true });
    expect(parse("POST", "/reload")).toEqual({ name: "reload" });
  });

  it("refuses anything else (the usage is the reply)", () => {
    expect(parse("GET", "/loop?region=r1")).toBeNull();
    expect(parse("POST", "/seek")).toBeNull();
    expect(parse("POST", "/seek?ms=-5")).toBeNull();
    expect(parse("POST", "/seek?ms=soon")).toBeNull();
    expect(parse("POST", "/play")).toBeNull();
  });
});
