/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  status: { state: "off", error: null as string | null, skipped: 0, servers: 0 },
  servers: [] as { id: string; url: string; username: string; hasPassword: boolean }[],
  save: vi.fn()
}));

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    navidromeSyncStatus: { useQuery: () => ({ data: backend.status }) },
    navidromeServers: { useQuery: () => ({ data: backend.servers }) },
    navidromeSaveServers: {
      useMutation: () => ({ mutate: backend.save, isPending: false })
    }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { NavidromeSyncButton } from "@render/components/set-builder/NavidromeSync";

beforeEach(() => {
  backend.status = { state: "off", error: null, skipped: 0, servers: 0 };
  backend.servers = [];
});

describe("NavidromeSyncButton", () => {
  it("shows the sync state", () => {
    backend.status = { state: "synced", error: null, skipped: 0, servers: 1 };
    render(<NavidromeSyncButton />);
    expect(screen.getByRole("button", { name: /Synced to Navidrome/ })).toBeInTheDocument();
  });

  it("adds a server and saves it", async () => {
    const user = userEvent.setup();
    render(<NavidromeSyncButton />);
    await user.click(screen.getByRole("button", { name: /Navidrome/ }));
    await user.click(screen.getByRole("button", { name: /Add server/ }));
    await user.type(screen.getByLabelText("Server address"), "https://music.example.com");
    await user.type(screen.getByLabelText("Username"), "dj");
    await user.type(screen.getByLabelText("Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Save and sync" }));

    expect(backend.save).toHaveBeenCalledWith({
      servers: [
        { id: undefined, url: "https://music.example.com", username: "dj", password: "secret" }
      ]
    });
  });

  it("keeps a saved password unless retyped, and removes servers", async () => {
    backend.servers = [
      { id: "1", url: "http://a", username: "dj", hasPassword: true },
      { id: "2", url: "http://b", username: "dj", hasPassword: true }
    ];
    const user = userEvent.setup();
    render(<NavidromeSyncButton />);
    await user.click(screen.getByRole("button", { name: /Navidrome/ }));
    expect(screen.getAllByPlaceholderText("Saved (type to change)")).toHaveLength(2);
    await user.click(screen.getAllByRole("button", { name: "Remove server" })[1]);
    await user.click(screen.getByRole("button", { name: "Save and sync" }));

    expect(backend.save).toHaveBeenCalledWith({
      servers: [{ id: "1", url: "http://a", username: "dj", password: "" }]
    });
  });
});
