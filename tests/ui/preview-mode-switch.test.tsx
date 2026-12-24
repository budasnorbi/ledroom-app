/** @vitest-environment jsdom */
import type { Region } from "@backend/nest/features/led/led.types";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    ledPreviewAt: { useMutation: () => ({ mutate: () => calls.push("preview") }) },
    ledSetEnabled: {
      useMutation: () => ({
        mutate: (input: { enabled: boolean }, o?: { onSuccess?: () => void }) => {
          calls.push(`enabled ${input.enabled}`);
          o?.onSuccess?.();
        }
      })
    },
    useUtils: () => ({
      client: {
        ledPreviewAt: {
          mutate: async (input: { timeMs: number }) => void calls.push(`preview ${input.timeMs}`)
        }
      }
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { PreviewModeSwitch } = await import("@render/components/PreviewModeSwitch");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

it("paused, lights off and on again show the moment at the playhead, with nothing selected", async () => {
  useWavesurferStore.setState({
    ws: { isPlaying: () => false, getCurrentTime: () => 2 } as never,
    ledRegions: { r: { id: "r", startMs: 1000, endMs: 4000 } as Region },
    selectedRegion: null,
    livePreview: true,
    stripsOn: true,
    previewClock: { regionId: "r", atMs: 2000 }
  });
  render(<PreviewModeSwitch />);
  await userEvent.click(screen.getByText("Off"));
  expect(useWavesurferStore.getState().previewClock).toBeNull();
  await userEvent.click(screen.getByText("Stage + LEDs"));
  // the lights on first: the backend drops a frame while they are off
  expect(calls).toEqual(["enabled false", "enabled true", "preview 2000"]);
  expect(useWavesurferStore.getState().previewClock).toEqual({ regionId: "r", atMs: 2000 });
});
