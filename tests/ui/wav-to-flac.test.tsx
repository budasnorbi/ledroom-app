/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({ convert: vi.fn() }));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    wavSongs: {
      useQuery: () => ({
        data: [
          { id: "1", title: "One", artist: null, path: "D:/a/one.wav" },
          { id: "2", title: "", artist: null, path: "D:/a/two.wav" }
        ]
      })
    },
    pickWavs: {
      useMutation: (o: { onSuccess: (paths: string[]) => void }) => ({
        mutate: () => o.onSuccess(["D:/new.wav", "D:/a/two.wav"])
      })
    },
    convertWavs: {
      useMutation: () => ({
        mutate: backend.convert,
        data: [
          { path: "D:/a/x.wav", error: null, energy: 7, loweredDb: 1.5, inRekordbox: true },
          {
            path: "D:/a/y.wav",
            error: "Close rekordbox first",
            energy: null,
            loweredDb: 0,
            inRekordbox: false
          }
        ]
      })
    }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { WavToFlac } from "@render/plugins/WavToFlac";

it("converts only the ticked songs, picked files included once", async () => {
  render(<WavToFlac />);
  const button = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Convert/ });
  expect(button().disabled).toBe(true);
  await userEvent.click(screen.getByRole("checkbox", { name: "One" }));
  await userEvent.click(screen.getByRole("button", { name: /^Add WAV/ }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  await userEvent.click(button());
  expect(backend.convert).toHaveBeenCalledWith({
    paths: ["D:/a/one.wav", "D:/a/two.wav", "D:/new.wav"]
  });
  expect(screen.getByText(/x\.wav: converted, energy 7; 1\.5 dB quieter/)).toBeTruthy();
  expect(screen.getByText(/y\.wav: Close rekordbox first/)).toBeTruthy();
});
