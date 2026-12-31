/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  resolve: { mutate: vi.fn(), isPending: false }
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    nasSyncStatus: { useQuery: () => ({ data: backend.status }) },
    getSongsList: { useQuery: () => ({ data: [{ ID: "s", Title: "Whistle" }] }) },
    nasSyncResolve: { useMutation: () => backend.resolve }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { ShowConflicts } from "@render/components/ShowConflicts";

const conflict = { songId: "s", rev: 5, mine: 1, theirs: 12 };
const status = { state: "synced", error: null, conflicts: [conflict] };
const dialog = () => screen.queryByRole("alertdialog");

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  backend.status = status;
});
afterEach(() => vi.useRealTimers());

it("names the song and both versions, and sends the pick", () => {
  backend.status = { ...status, conflicts: [conflict, { ...conflict, songId: "t" }] };
  render(<ShowConflicts />);
  expect(dialog()?.textContent).toContain('"Whistle" was changed here (1 region)');
  expect(dialog()?.textContent).toContain("another computer (12 regions)");
  expect(dialog()?.textContent).toContain("1 more after this one");
  fireEvent.click(screen.getByRole("button", { name: "Take the other one" }));
  expect(backend.resolve.mutate).toHaveBeenLastCalledWith({ songId: "s", keep: "theirs" });
  fireEvent.click(screen.getByRole("button", { name: "Keep this computer's" }));
  expect(backend.resolve.mutate).toHaveBeenLastCalledWith({ songId: "s", keep: "mine" });
});

it("'Later' picks nothing and asks again after a while", () => {
  render(<ShowConflicts />);
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  expect(dialog()).toBeNull();
  expect(backend.resolve.mutate).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(10 * 60_000));
  expect(dialog()).not.toBeNull();
});

it.each([
  ["while music plays or in DJ mode", { ...status, state: "paused" }],
  ["when no show was changed on both", { ...status, conflicts: [] }]
])("stays away %s", (_, now) => {
  backend.status = now;
  render(<ShowConflicts />);
  expect(dialog()).toBeNull();
});
