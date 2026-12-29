/** @vitest-environment jsdom */
import { OffMarks } from "@render/plugins/OffMarks";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

const another = vi.hoisted(() => vi.fn(async () => undefined));
const state = vi.hoisted(() => ({ generated: {} as object | null }));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    ledOffMarks: {
      useQuery: () => ({ data: [{ at: "1", ms: 5, regions: [{ id: "a", label: "", layer: 1 }] }] })
    },
    generatedShow: { useQuery: () => ({ data: state.generated }) },
    anotherShow: { useMutation: () => ({ mutateAsync: another }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
afterEach(cleanup);

it("changes the marked parts, as long as they are in a generated show", async () => {
  const button = () => screen.queryByRole("button", { name: "Change them" });
  useWavesurferStore.setState({ ledRegions: { a: {} as never } });
  render(<OffMarks songId="s" title="Song" />);
  await userEvent.click(button()!);
  expect(another).toHaveBeenCalledWith({ songId: "s", marked: true });
  cleanup();
  useWavesurferStore.setState({ ledRegions: { b: {} as never } });
  render(<OffMarks songId="s" title="Song" />);
  expect(button()).toBeNull();
  expect(screen.getByRole("button", { name: "1 off" })).toBeInTheDocument();
  cleanup();
  state.generated = null;
  useWavesurferStore.setState({ ledRegions: { a: {} as never } });
  render(<OffMarks songId="s" title="Song" />);
  expect(button()).toBeNull();
});
