/** @vitest-environment jsdom */
import type { Rgb } from "@backend/nest/features/led/led.types";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  settings: { data: { songId: "1" } as { songId: string; palette?: unknown; colors?: unknown } },
  update: vi.fn(async () => ({}))
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    songSettings: { useQuery: () => backend.settings },
    useUtils: () => ({
      songSettings: { setData: vi.fn(), getData: () => backend.settings.data },
      client: { updateSongSettings: { mutate: backend.update } }
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { useWavesurferStore } = await import("@render/store/wavesurfer.store");
const { ColorPopover } = await import("@render/components/curve-lanes/ColorPopover");

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const target = (apply = vi.fn()) => ({ songId: "1", x: 0, y: 0, value: RED, apply });

describe("ColorPopover", () => {
  beforeEach(() => {
    backend.settings = { data: { songId: "1", palette: [RED, BLUE], colors: [[0, 128, 0]] } };
    backend.update.mockClear();
  });

  it("has a hex field only, and offers the song's saved colors", () => {
    render(<ColorPopover target={target()} onClose={() => {}} />);
    expect(screen.getByLabelText("Hex color")).toHaveFocus();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    const names = screen.getAllByRole("button").map((b) => b.title);
    expect(names).toEqual(["Main", "Accent", "#008000", "White", "Black"]);
    // the song's own two are named, apart from the others
    expect(screen.getByRole("group", { name: "Song colors" })).toHaveTextContent("MainAccent");
  });

  it("offers every color the show uses, once, also those from color curves", () => {
    const region = {
      id: "a",
      startMs: 0,
      effect: { col: [[255, 170, 0], RED, [0, 128, 0]] },
      automation: { col1: [{ t: 0, v: [0, 220, 255] }] }
    };
    useWavesurferStore.setState({ ledRegions: { a: region } as never });
    render(<ColorPopover target={target()} onClose={() => {}} />);
    useWavesurferStore.setState({ ledRegions: {} });
    const names = screen.getAllByRole("button").map((b) => b.title);
    expect(names).toEqual(["Main", "Accent", "#FFAA00", "#008000", "#00DCFF", "White", "Black"]);
  });

  it("applies a typed color and keeps it for the song when it closes", async () => {
    const apply = vi.fn();
    const view = render(<ColorPopover target={target(apply)} onClose={() => {}} />);
    const field = screen.getByLabelText("Hex color");
    // a short form on the way is not applied
    fireEvent.change(field, { target: { value: "#ff0" } });
    fireEvent.change(field, { target: { value: "#ff00ff" } });
    await waitFor(() => expect(apply).toHaveBeenCalledWith([255, 0, 255]));
    expect(apply).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(backend.update).toHaveBeenCalledWith({
      songId: "1",
      colors: [
        [255, 0, 255],
        [0, 128, 0]
      ]
    });
  });

  it("does not keep a color the swatches have already", () => {
    const apply = vi.fn();
    const view = render(<ColorPopover target={target(apply)} onClose={() => {}} />);
    fireEvent.click(screen.getByTitle("White"));
    expect(apply).toHaveBeenCalledWith([255, 255, 255]);
    view.unmount();
    expect(backend.update).not.toHaveBeenCalled();
  });
});
