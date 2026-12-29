/** @vitest-environment jsdom */
import type { Region, Rgb } from "@backend/nest/features/led/led.types";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  settings: { data: { songId: "1" } as { songId: string; palette?: unknown } },
  update: vi.fn()
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    songSettings: { useQuery: () => backend.settings },
    listSongSettings: {
      useQuery: () => ({
        data: [
          {
            songId: "2",
            palette: [
              [255, 0, 0],
              [0, 0, 255]
            ]
          }
        ]
      })
    },
    updateSongSettings: { useMutation: () => ({ mutate: backend.update }) },
    useUtils: () => ({ songSettings: { setData: vi.fn() } })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { SongPalette } = await import("@render/components/SongPalette");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");
const { redo, resetHistory, stopHistory, undo } = await import("@render/utils/region-history");

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const region = (id: string, col: [Rgb, Rgb, Rgb]): Region =>
  ({
    id,
    songId: "1",
    label: id,
    startMs: 0,
    endMs: 1,
    effect: { col }
  }) as Region;
const cols = () => Object.values(useWavesurferStore.getState().ledRegions).map((r) => r.effect.col);

describe("SongPalette", () => {
  beforeEach(() => {
    backend.settings = { data: { songId: "1" } };
    backend.update.mockReset();
    useWavesurferStore.setState({
      ledRegions: { a: region("a", [RED, [0, 0, 0], BLUE]), b: region("b", [RED, RED, BLUE]) }
    });
    resetHistory();
    return () => stopHistory();
  });

  it("recolors the show with a picked color, as one undo step", async () => {
    render(<SongPalette songId="1" />);
    await userEvent.click(screen.getByRole("button", { name: "Song colors" }));
    fireEvent.change(screen.getByLabelText("Main"), { target: { value: "#00ff00" } });
    const GREEN: Rgb = [0, 255, 0];
    await waitFor(() =>
      expect(backend.update).toHaveBeenCalledWith({ songId: "1", palette: [GREEN, BLUE] })
    );
    expect(cols()[0]).toEqual([GREEN, [0, 0, 0], BLUE]);
    undo();
    expect(cols()[0]).toEqual([RED, [0, 0, 0], BLUE]);
  });

  it("a white accent changed again leaves the show's own whites alone", async () => {
    const WHITE: Rgb = [255, 255, 255];
    const GREEN: Rgb = [0, 255, 0];
    useWavesurferStore.setState({ ledRegions: { a: region("a", [RED, WHITE, BLUE]) } });
    resetHistory();
    const { rerender } = render(<SongPalette songId="1" />);
    await userEvent.click(screen.getByRole("button", { name: "Song colors" }));
    fireEvent.change(screen.getByLabelText("Accent"), { target: { value: "#ffffff" } });
    await waitFor(() => expect(cols()[0]).toEqual([RED, WHITE, WHITE]));
    backend.settings = { data: { songId: "1", palette: [RED, WHITE] } };
    rerender(<SongPalette songId="1" />);
    fireEvent.change(screen.getByLabelText("Accent"), { target: { value: "#00ff00" } });
    await waitFor(() => expect(cols()[0]).toEqual([RED, WHITE, GREEN]));
  });

  it("an accent no region uses makes no undo step and keeps the redo", async () => {
    const plain = { a: region("a", [RED, [0, 0, 0], RED]) };
    useWavesurferStore.setState({ ledRegions: plain });
    resetHistory();
    useWavesurferStore.getState().setLedRegion({ ...plain.a, label: "Drop" });
    undo();
    render(<SongPalette songId="1" />);
    await userEvent.click(screen.getByRole("button", { name: "Song colors" }));
    fireEvent.change(screen.getByLabelText("Accent"), { target: { value: "#00ff00" } });
    await waitFor(() => expect(backend.update).toHaveBeenCalled());
    redo();
    expect(useWavesurferStore.getState().ledRegions.a.label).toBe("Drop");
  });

  it("generates new colors for every region once confirmed, as one undo step", async () => {
    render(<SongPalette songId="1" />);
    await userEvent.click(screen.getByRole("button", { name: "Song colors" }));
    await userEvent.click(screen.getByRole("button", { name: "Generate new colors" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Every region's effect");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(backend.update).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Generate new colors" }));
    const dialog = within(screen.getByRole("alertdialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Generate new colors" }));
    const [main, accent] = backend.update.mock.calls[0][0].palette;
    expect(main).not.toEqual(RED);
    expect(cols()).toEqual([
      [main, [0, 0, 0], accent],
      [main, main, accent]
    ]);
    undo();
    expect(cols()[0]).toEqual([RED, [0, 0, 0], BLUE]);
  });

  it("closes on Escape", async () => {
    render(<SongPalette songId="1" />);
    await userEvent.click(screen.getByRole("button", { name: "Song colors" }));
    expect(screen.getByLabelText("Main")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByLabelText("Main")).not.toBeInTheDocument();
  });
});
