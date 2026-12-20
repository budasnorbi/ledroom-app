/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  status: {
    rekordbox: false,
    requests: false,
    firstLaunch: true,
    folders: { rekordboxDir: "C:\\rb", analysisDir: "C:\\analysis" }
  },
  saveFolders: vi.fn(),
  saveRequests: vi.fn(),
  pick: vi.fn(),
  deps: {
    tools: [
      {
        id: "yt-dlp",
        path: "C:\\bin\\yt-dlp.exe",
        optional: false,
        purpose: "downloads",
        url: "https://yt"
      },
      { id: "ffmpeg", path: null, optional: false, purpose: "converts", url: "https://ff" },
      { id: "deno", path: null, optional: false, purpose: "YouTube", url: "https://deno" }
    ],
    stemMixer: { available: false },
    binDir: "C:\\LEDroom\\bin"
  },
  saveError: null as Error | null
}));

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    appConfigStatus: { useQuery: () => ({ data: backend.status }) },
    appConfigSave: {
      useMutation: () => ({
        mutate: backend.saveFolders,
        isPending: false,
        error: backend.saveError
      })
    },
    pickFolder: { useMutation: () => ({ mutate: backend.pick, isPending: false }) },
    songRequestStatus: { useQuery: () => ({ data: { settings: { outDir: "~/Music/Party" } } }) },
    songRequestSaveSettings: {
      useMutation: () => ({ mutate: backend.saveRequests, isPending: false, error: null })
    },
    dependenciesStatus: { useQuery: () => ({ data: backend.deps, refetch: vi.fn() }) },
    navidromeSyncStatus: {
      useQuery: () => ({ data: { state: "off", error: null, skipped: 0, servers: 0 } })
    }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

import { SetupCard, WelcomeScreen } from "@render/components/setup/Setup";

beforeEach(() => {
  backend.status = { ...backend.status, rekordbox: false, requests: false };
  backend.saveFolders.mockReset();
  backend.saveRequests.mockReset();
  backend.pick.mockReset();
  backend.saveError = null;
});

describe("WelcomeScreen", () => {
  it("lists the tabs with their setup state and opens the one picked", async () => {
    backend.status = { ...backend.status, rekordbox: true };
    const onPick = vi.fn();
    render(<WelcomeScreen onPick={onPick} />);
    expect(screen.getByRole("button", { name: /LED Show.*Ready/s })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Song Requests.*Set up/s })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /Set Builder/ }));
    expect(onPick).toHaveBeenCalledWith("sets");
  });
});

describe("SetupCard", () => {
  it("LED Show: prefilled folders, Browse picks one, Save sends both", async () => {
    const user = userEvent.setup();
    backend.pick.mockImplementation((_input, { onSuccess }) => onSuccess("D:\\Pioneer\\rekordbox"));
    render(<SetupCard tab="show" />);
    expect(screen.getByRole("textbox", { name: "Analysis folder" })).toHaveValue("C:\\analysis");
    await user.click(screen.getByRole("button", { name: "Browse for the rekordbox folder" }));
    expect(screen.getByRole("textbox", { name: "rekordbox folder" })).toHaveValue(
      "D:\\Pioneer\\rekordbox"
    );
    await user.click(screen.getByRole("button", { name: "Save and open LED Show" }));
    expect(backend.saveFolders).toHaveBeenCalledWith(
      { rekordboxDir: "D:\\Pioneer\\rekordbox", analysisDir: "C:\\analysis" },
      expect.anything()
    );
  });

  it("Set Builder: only the rekordbox folder, Navidrome optional", async () => {
    render(<SetupCard tab="sets" />);
    expect(screen.queryByRole("textbox", { name: "Analysis folder" })).not.toBeInTheDocument();
    expect(screen.getByText(/Optional: mirror your sets/)).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Save and open Set Builder" }));
    expect(backend.saveFolders).toHaveBeenCalledWith({ rekordboxDir: "C:\\rb" }, expect.anything());
  });

  it("shows why a folder was refused", () => {
    backend.saveError = new Error("No rekordbox library in C:\\rb");
    render(<SetupCard tab="show" />);
    expect(screen.getByRole("alert")).toHaveTextContent("No rekordbox library in C:\\rb");
  });

  it("Song Requests: saves the download folder", async () => {
    const user = userEvent.setup();
    render(<SetupCard tab="requests" />);
    const field = screen.getByRole("textbox", { name: "Download folder" });
    await user.clear(field);
    await user.type(field, "D:\\Requests");
    await user.click(screen.getByRole("button", { name: "Save and open Song Requests" }));
    expect(backend.saveRequests).toHaveBeenCalledWith(
      { settings: { outDir: "D:\\Requests" } },
      expect.anything()
    );
  });

  it("Song Requests: lists the missing tools with where to download them", () => {
    render(<SetupCard tab="requests" />);
    expect(screen.getByRole("link", { name: /Download ffmpeg/ })).toHaveAttribute(
      "href",
      "https://ff"
    );
    expect(screen.getByRole("link", { name: /Download deno/ })).toHaveAttribute(
      "href",
      "https://deno"
    );
    expect(screen.queryByRole("link", { name: /Download yt-dlp/ })).not.toBeInTheDocument();
    expect(screen.getByText(/C:\\LEDroom\\bin/)).toBeInTheDocument();
  });
});
