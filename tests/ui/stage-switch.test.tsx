/** @vitest-environment jsdom */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const { backend } = vi.hoisted(() => ({
  backend: { activeId: "room", shown: {} as Record<string, unknown> }
}));
const stages = ["room", "club", "bar"].map((id) => ({ id, name: id }));

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    stageList: { useQuery: () => ({ data: { activeId: "room", stages } }) },
    stageSelect: {
      useMutation: (o: { onSuccess: () => unknown }) => ({
        mutate: ({ id }: { id: string }) => {
          backend.activeId = id;
          void o.onSuccess();
        }
      })
    },
    stageCreate: { useMutation: () => ({}) },
    stageRename: { useMutation: () => ({}) },
    stageDelete: { useMutation: () => ({}) },
    useUtils: () => ({
      stageList: { setData: (_: unknown, v: unknown) => (backend.shown.list = v) },
      wledListDevices: { setData: (_: unknown, v: unknown) => (backend.shown.devices = v) },
      stageObjects: { setData: (_: unknown, v: unknown) => (backend.shown.objects = v) },
      // the club's strip is switched off: its LED count takes seconds to fail
      wledGetCatalog: {
        fetch: ({ deviceId }: { deviceId: string }) =>
          deviceId === "club-strip" ? new Promise(() => undefined) : Promise.resolve({})
      },
      client: {
        stageList: { query: async () => ({ activeId: backend.activeId, stages }) },
        wledListDevices: { query: async () => [{ id: `${backend.activeId}-strip` }] },
        stageObjects: { query: async () => [{ id: `${backend.activeId}-object` }] }
      }
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { StageSelector } from "@render/components/StageSelector";

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;

it("shows the stage picked last, though the one before it has a strip that is off", async () => {
  const user = userEvent.setup();
  render(<StageSelector editing={false} />);
  for (const name of ["club", "bar"]) {
    await user.click(screen.getByRole("combobox", { name: "Stage" }));
    await user.click(await screen.findByRole("option", { name }));
  }
  await vi.waitFor(() => expect(backend.shown.devices).toEqual([{ id: "bar-strip" }]));
  await act(() => new Promise((r) => setTimeout(r, 1200)));
  expect(backend.activeId).toBe("bar");
  expect(backend.shown).toMatchObject({
    list: { activeId: "bar" },
    devices: [{ id: "bar-strip" }],
    objects: [{ id: "bar-object" }]
  });
});
