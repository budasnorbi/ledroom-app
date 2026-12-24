/** @vitest-environment jsdom */
import { StageObjectBuilder } from "@render/components/StageObjectBuilder";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@render/utils/trpc", async () => (await import("./trpc-mock")).trpcModule({}));
globalThis.ResizeObserver ??= class {
  observe = () => undefined;
  unobserve = () => undefined;
  disconnect = () => undefined;
};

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
