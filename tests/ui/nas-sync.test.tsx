/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  has: undefined as unknown,
  connect: vi.fn(),
  reset: vi.fn(),
  disconnect: vi.fn(),
  role: vi.fn()
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    nasSyncStatus: { useQuery: () => ({ data: backend.status }) },
    nasSyncConnect: {
      useMutation: () => ({
        mutate: backend.connect,
        reset: backend.reset,
        data: { has: backend.has }
      })
    },
    nasSyncRekordbox: { useMutation: () => ({ mutate: backend.role }) },
    nasSyncDisconnect: { useMutation: () => ({ mutate: backend.disconnect }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { NasSync } from "@render/components/NasSync";

const status = {
  state: "off",
  url: null,
  error: null,
  waiting: 0,
  syncedAt: null,
  conflicts: [],
  rekordbox: null
};
beforeEach(() => {
  vi.clearAllMocks();
  backend.status = status;
  backend.has = null;
});

describe("NasSync", () => {
  it("connects with the address and password typed in", async () => {
    render(<NasSync />);
    await userEvent.type(screen.getByLabelText("Address of the NAS sync"), "http://nas:8787");
    await userEvent.type(screen.getByLabelText("Password of the NAS sync"), "secret");
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(backend.connect.mock.calls[0][0]).toEqual({
      url: "http://nas:8787",
      password: "secret",
      keep: undefined
    });
  });

  it("asks whose shows count when the NAS has some", async () => {
    backend.has = { songs: 12, at: 1_798_000_000_000, source: "WINDOWS" };
    render(<NasSync />);
    expect(screen.getByRole("alertdialog").textContent).toMatch(/12 songs.*by WINDOWS/);
    await userEvent.click(screen.getByRole("button", { name: "Keep the NAS's" }));
    expect(backend.connect.mock.calls[0][0]).toMatchObject({ keep: "nas" });
    expect(backend.reset).not.toHaveBeenCalled();
  });

  it("says what waits and what went wrong", () => {
    backend.status = {
      ...status,
      state: "error",
      url: "http://nas",
      error: "No answer",
      waiting: 3
    };
    render(<NasSync />);
    expect(screen.getByRole("alert").textContent).toBe("No answer");
    expect(screen.getByText(/3 changes to send/)).toBeTruthy();
  });

  it("sets what this computer does with its rekordbox library, and says what it waits for", async () => {
    const rekordbox = {
      role: "lead",
      waiting: true,
      at: null,
      source: null,
      missing: 0,
      doubles: 0,
      error: null
    };
    backend.status = { ...status, state: "synced", url: "http://nas", rekordbox };
    render(<NasSync />);
    expect(screen.getByText("Not sent yet. Waiting for rekordbox to close.")).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: "Follows the NAS" }));
    expect(backend.role.mock.calls[0][0]).toEqual({ role: "follow" });
    await userEvent.click(screen.getByRole("radio", { name: "Not synced" }));
    expect(backend.role.mock.calls[1][0]).toEqual({ role: null });
    await userEvent.click(screen.getByRole("radio", { name: "Both ways" }));
    expect(backend.role.mock.calls[2][0]).toEqual({ role: "both" });
  });
});
