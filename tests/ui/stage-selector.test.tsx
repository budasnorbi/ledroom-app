/** @vitest-environment jsdom */
import { StageSchema } from "@backend/nest/features/led/led.schemas";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { backend, succeeds } = vi.hoisted(() => {
  /** A mutation that succeeds right away (runs the component's onSuccess). */
  const succeeds = (fn: (input: unknown) => void) => (options: { onSuccess?: () => unknown }) => ({
    mutate: (input: unknown) => {
      fn(input);
      void options.onSuccess?.();
    }
  });
  const backend = {
    list: {
      activeId: "room",
      stages: [
        { id: "room", name: "Room" },
        { id: "club", name: "Club" }
      ]
    },
    select: vi.fn(),
    create: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    setData: vi.fn(),
    fetchCatalog: vi.fn(async () => ({ ledCount: 500 }))
  };
  return { backend, succeeds };
});

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    stageList: { useQuery: () => ({ data: backend.list }) },
    stageSelect: { useMutation: succeeds((input) => backend.select(input)) },
    stageCreate: { useMutation: succeeds((input) => backend.create(input)) },
    stageRename: { useMutation: () => ({ mutate: backend.rename }) },
    stageDelete: { useMutation: succeeds((input) => backend.remove(input)) },
    useUtils: () => ({
      stageList: { setData: (_: unknown, v: unknown) => backend.setData("stageList", v) },
      wledListDevices: { setData: (_: unknown, v: unknown) => backend.setData("devices", v) },
      stageObjects: { setData: (_: unknown, v: unknown) => backend.setData("objects", v) },
      wledGetCatalog: { fetch: backend.fetchCatalog },
      client: {
        stageList: { query: async () => ({ activeId: "club", stages: [] }) },
        wledListDevices: { query: async () => [{ id: "clubStrip" }] },
        stageObjects: { query: async () => [{ id: "bar" }] }
      }
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { StageSelector } from "@render/components/StageSelector";

// Radix Select asks the DOM for what jsdom lacks
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;

beforeEach(() => {
  vi.clearAllMocks();
  backend.list = {
    activeId: "room",
    stages: [
      { id: "room", name: "Room" },
      { id: "club", name: "Club" }
    ]
  };
});

describe("StageSelector", () => {
  it("shows the active stage and switches to another", async () => {
    const user = userEvent.setup();
    render(<StageSelector editing={false} />);
    const select = screen.getByRole("combobox", { name: "Stage" });
    expect(select).toHaveTextContent("Room");
    // not editing the stage: no rename, new or delete
    expect(screen.queryByRole("button", { name: "+ Stage" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Stage name" })).toBeNull();

    await user.click(select);
    await user.click(await screen.findByRole("option", { name: "Club" }));
    expect(backend.select).toHaveBeenCalledWith({ id: "club" });

    // the new stage's strips and objects are shown together, once the strips' LED counts came
    await vi.waitFor(() => expect(backend.setData).toHaveBeenCalledTimes(3));
    expect(backend.fetchCatalog).toHaveBeenCalledWith({ deviceId: "clubStrip" }, expect.anything());
    expect(backend.setData).toHaveBeenCalledWith("devices", [{ id: "clubStrip" }]);
    expect(backend.setData).toHaveBeenCalledWith("objects", [{ id: "bar" }]);
  });

  it("makes a new stage with the next free number", async () => {
    const user = userEvent.setup();
    render(<StageSelector editing />);
    await user.click(screen.getByRole("button", { name: "+ Stage" }));
    expect(backend.create).toHaveBeenCalledWith({ name: "Stage 3" });
  });

  it("renames the active stage on Enter, and not when the name is blank", async () => {
    const user = userEvent.setup();
    render(<StageSelector editing />);
    const name = screen.getByLabelText("Stage name");
    await user.clear(name);
    await user.type(name, "Living room{Enter}");
    expect(backend.rename).toHaveBeenCalledWith({ id: "room", name: "Living room" });

    backend.rename.mockClear();
    await user.clear(name);
    await user.tab();
    expect(backend.rename).not.toHaveBeenCalled();
    expect(name).toHaveValue("Room");
  });

  it("takes no more of a name than can be saved", async () => {
    const user = userEvent.setup();
    render(<StageSelector editing />);
    const name = screen.getByLabelText("Stage name");
    await user.clear(name);
    await user.type(name, `${"x".repeat(70)}{Enter}`);
    const saved = backend.rename.mock.calls[0][0].name;
    expect(StageSchema.shape.name.safeParse(saved).success).toBe(true);
  });

  it("deletes the active stage only after confirming", async () => {
    const user = userEvent.setup();
    render(<StageSelector editing />);
    await user.click(screen.getByRole("button", { name: "Delete stage" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Delete the stage “Room”?");

    await user.click(screen.getByRole("button", { name: "Keep it" }));
    expect(backend.remove).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete stage" }));
    await user.click(
      screen
        .getAllByRole("button", { name: "Delete stage" })
        .find((b) => b.closest("[role=alertdialog]"))!
    );
    expect(backend.remove).toHaveBeenCalledWith({ id: "room" });
  });

  it("can't delete the last stage", () => {
    backend.list = { activeId: "room", stages: [{ id: "room", name: "Room" }] };
    render(<StageSelector editing />);
    expect(screen.getByRole("button", { name: "Delete stage" })).toBeDisabled();
  });
});
