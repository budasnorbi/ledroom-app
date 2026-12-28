/** @vitest-environment jsdom */
import { StageObjectBuilder } from "@render/components/StageObjectBuilder";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@render/utils/trpc", async () => (await import("./trpc-mock")).trpcModule({}));
globalThis.ResizeObserver ??= class {
  observe = () => undefined;
  unobserve = () => undefined;
  disconnect = () => undefined;
};

afterEach(cleanup);

it("puts a second strip into an object from its first LED, whole", () => {
  const onSave = vi.fn();
  const devices = ["A", "B"].map((id) => ({ id, name: id, host: id, x: 0, y: 0, rotation: 0 }));
  const catalogs = new Map([
    ["A", { ledCount: 146 }],
    ["B", { ledCount: 91 }]
  ]);
  render(
    <StageObjectBuilder
      object={{ name: "Room", lines: [] }}
      devices={devices as never}
      catalogs={catalogs as never}
      onSave={onSave}
      onClose={() => undefined}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "Line" }));
  fireEvent.click(screen.getByRole("button", { name: "Line" }));
  fireEvent.change(screen.getByLabelText("Line 2 strip"), { target: { value: "B" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(onSave.mock.calls[0][0].lines).toMatchObject([
    { deviceId: "A", start: 0, count: 146 },
    { deviceId: "B", start: 0, count: 91 }
  ]);
});

it.each([
  [31, true, true],
  [32, false, true],
  [33, false, false]
])("with %d lines: another one %s, saving %s", (count, more, save) => {
  const line = { deviceId: "A", start: 0, count: 1, turn: 0 };
  render(
    <StageObjectBuilder
      object={{ name: "Wave", lines: Array(count).fill(line) }}
      devices={[{ id: "A", name: "A", host: "A", x: 0, y: 0, rotation: 0 }] as never}
      catalogs={new Map([["A", { ledCount: 146 }]]) as never}
      onSave={() => undefined}
      onClose={() => undefined}
    />
  );
  const enabled = (name: string) =>
    !screen.getByRole<HTMLButtonElement>("button", { name }).disabled;
  expect([enabled("Line"), enabled("Save")]).toEqual([more, save]);
});

it("a number emptied to type another one leaves no 0 in front of it", () => {
  const line = { deviceId: "A", start: 4, count: 20, turn: 0 };
  render(
    <StageObjectBuilder
      object={{ name: "Wave", lines: [line] }}
      devices={[{ id: "A", name: "A", host: "A", x: 0, y: 0, rotation: 0 }] as never}
      catalogs={new Map([["A", { ledCount: 146 }]]) as never}
      onSave={() => undefined}
      onClose={() => undefined}
    />
  );
  for (const was of ["20", "5"]) {
    const field = screen.getByDisplayValue<HTMLInputElement>(was);
    fireEvent.change(field, { target: { value: "" } });
    expect(field.value).toBe("");
  }
});
