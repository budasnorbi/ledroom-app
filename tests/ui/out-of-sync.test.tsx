/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  sync: { mutate: vi.fn(), reset: vi.fn(), isSuccess: false, isPending: false }
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    nasSyncStatus: { useQuery: () => ({ data: backend.status }) },
    nasSyncNow: { useMutation: () => backend.sync }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { OutOfSync } from "@render/components/OutOfSync";

const inStep = { state: "synced", error: null, waiting: 0, rekordbox: null };
const behind = { ...inStep, rekordbox: { role: "both", behind: true, waiting: true, error: null } };
const unsent = { ...inStep, state: "error", error: "The NAS does not answer", waiting: 2 };
const dialog = () => screen.queryByRole("alertdialog");

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.assign(backend.sync, { isSuccess: false, isPending: false });
});
afterEach(() => vi.useRealTimers());

/** The dialog, with the status to change to later. */
function show(first: Record<string, unknown>) {
  backend.status = first;
  const { rerender } = render(<OutOfSync />);
  return (next: Record<string, unknown>) => {
    backend.status = next;
    rerender(<OutOfSync />);
  };
}

it("asks to close rekordbox for a newer library, syncs, and goes once in step", () => {
  const change = show(behind);
  expect(dialog()?.textContent).toContain("Close rekordbox here");
  fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
  expect(backend.sync.mutate).toHaveBeenCalledOnce();
  backend.sync.isSuccess = true;
  change({ ...behind });
  expect(screen.getByRole("alert").textContent).toBe("rekordbox is still open.");
  change(inStep);
  expect(dialog()).toBeNull();
});

it("'Later' lasts until it was in step again, also over a song played meanwhile", () => {
  const change = show(behind);
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  expect(dialog()).toBeNull();
  change({ ...behind, state: "paused" });
  change(behind);
  expect(dialog()).toBeNull();
  change(inStep);
  change(behind);
  expect(dialog()).not.toBeNull();
});

it("changes that can't be sent show after a minute, not for a hiccup", () => {
  show(unsent);
  act(() => void vi.advanceTimersByTime(59_000));
  expect(dialog()).toBeNull();
  act(() => void vi.advanceTimersByTime(2_000));
  expect(dialog()?.textContent).toContain("2 changes made here could not be sent");
  expect(screen.getByRole("alert").textContent).toBe("The NAS does not answer");
});

it.each([
  ["while music plays or in DJ mode", { ...behind, state: "paused" }],
  ["without a NAS sync", { ...inStep, state: "off" }],
  ["when the NAS is away and nothing waits", { ...unsent, waiting: 0 }],
  ["when it only has something to send", { ...behind, rekordbox: { waiting: true, behind: false } }] // prettier-ignore
])("stays away %s", (_, status) => {
  show(status);
  act(() => void vi.advanceTimersByTime(120_000));
  expect(dialog()).toBeNull();
});
