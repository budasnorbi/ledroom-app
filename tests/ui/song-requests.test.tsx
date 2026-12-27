/** @vitest-environment jsdom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = {
  outDir: "D:\\Music\\PartyRequests",
  guestPort: 3000,
  tunnel: "tailscale" as const,
  publicUrl: "",
  guestHost: "",
  maxDurationSec: 600,
  rateMax: 5,
  rateAttempts: 15,
  rateGlobal: 40,
  ratePreview: 40,
  ratePreviewGlobal: 200,
  maxQueued: 20,
  downloadTimeoutSec: 300,
  ytdlp: "yt-dlp"
};

// tRPC hooks of the page, replaced by fakes (no backend in tests)
const m = vi.hoisted(() => ({
  status: null as unknown,
  list: null as unknown,
  qr: null as unknown,
  deps: undefined as unknown,
  start: vi.fn(),
  stop: vi.fn(),
  hide: vi.fn(),
  retry: vi.fn(),
  rotate: vi.fn(),
  openFolder: vi.fn(),
  save: vi.fn(),
  update: vi.fn()
}));
const mutation = (fn: (...a: unknown[]) => void) => () => ({ mutate: fn, isPending: false });
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    useUtils: () => ({
      songRequestStatus: { invalidate: vi.fn() },
      songRequestList: { invalidate: vi.fn() },
      songRequestQr: { invalidate: vi.fn() }
    }),
    songRequestStatus: { useQuery: () => ({ data: m.status, isError: false }) },
    dependenciesStatus: { useQuery: () => ({ data: m.deps, refetch: vi.fn() }) },
    songRequestList: { useQuery: () => ({ data: m.list, isPending: false }) },
    songRequestQr: { useQuery: () => ({ data: m.qr, isPending: false, isError: false }) },
    songRequestStart: { useMutation: mutation(m.start) },
    songRequestStop: { useMutation: mutation(m.stop) },
    songRequestHide: { useMutation: mutation(m.hide) },
    songRequestRetry: { useMutation: mutation(m.retry) },
    songRequestRotateKey: { useMutation: mutation(m.rotate) },
    songRequestOpenFolder: { useMutation: mutation(m.openFolder) },
    songRequestSaveSettings: { useMutation: mutation(m.save) },
    songRequestUpdateYtdlp: { useMutation: mutation(m.update) },
    songRequestSeen: { useMutation: mutation(vi.fn()) },
    songRequestSetPaused: { useMutation: mutation(vi.fn()) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { SongRequestsPage } = await import("@render/components/song-requests/SongRequestsPage");

const status = (over: Record<string, unknown> = {}) => ({
  running: false,
  error: null,
  lanUrl: null,
  tunnel: { mode: "tailscale", funnelOn: false, publicUrl: null, message: null },
  ytdlp: { path: "C:\\py\\yt-dlp.exe", version: "2026.11.01" },
  guestPageBuilt: true,
  settings,
  ...over
});

describe("SongRequestsPage", () => {
  beforeEach(() => {
    for (const f of [m.start, m.stop, m.hide, m.retry, m.rotate, m.openFolder, m.save, m.update])
      f.mockReset();
    m.status = status();
    m.list = { outDir: settings.outDir, requests: [] };
    m.qr = null;
    m.deps = undefined;
  });

  it("starts a stopped server and shows no QR code yet", async () => {
    render(<SongRequestsPage />);
    expect(screen.getByText("Stopped")).toBeTruthy();
    expect(screen.getByText("Start the server to show the QR code.")).toBeTruthy();
    expect(screen.getByText("No requests yet.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /start/i }));
    expect(m.start).toHaveBeenCalled();
  });

  it("shows the addresses, the QR code and the tool problems of a running server", () => {
    m.status = status({
      running: true,
      lanUrl: "http://192.168.1.5:3000",
      tunnel: { mode: "tailscale", funnelOn: true, publicUrl: "https://dj.ts.net", message: null },
      guestPageBuilt: false
    });
    m.deps = {
      tools: [
        { id: "ffmpeg", path: null, optional: false, purpose: "converts", url: "https://ff" }
      ],
      stemMixer: { available: false },
      binDir: "C:\\bin"
    };
    m.qr = {
      url: "https://dj.ts.net",
      svg: "<svg data-testid='qr'></svg>",
      isPublic: true,
      selectedIp: null,
      options: [
        { label: "Internet (no WiFi needed)", ip: null },
        { label: "WiFi 192.168.1.5", ip: "192.168.1.5" }
      ]
    };
    render(<SongRequestsPage />);
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getAllByText("https://dj.ts.net").length).toBeGreaterThan(0);
    expect(screen.getByText("http://192.168.1.5:3000")).toBeTruthy();
    expect(screen.getByText("Works on mobile data or any WiFi.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Download ffmpeg/ })).toBeTruthy();
    expect(screen.getByText(/Guest page not built/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /stop/i }));
    expect(m.stop).toHaveBeenCalled();
  });

  it("lists requests with retry for failed ones and hide", async () => {
    m.status = status({ running: true });
    m.list = {
      outDir: settings.outDir,
      requests: [
        {
          id: 2,
          source: "spotify",
          tag: "sp-1",
          url: "https://open.spotify.com/track/1",
          createdAt: "2026-11-29T20:00:00Z",
          status: "failed",
          title: "Song B",
          error: "no matching song found on YouTube"
        },
        {
          id: 1,
          source: "youtube",
          tag: "abc",
          url: "https://youtu.be/abc",
          createdAt: "2026-11-29T19:00:00Z",
          status: "done",
          title: "Song A",
          file: "D:\\Music\\PartyRequests\\Song A [abc].m4a"
        }
      ]
    };
    render(<SongRequestsPage />);
    expect(screen.getByText("Requests (2)")).toBeTruthy();
    expect(screen.getByText("from Spotify")).toBeTruthy();
    expect(screen.getByText("no matching song found on YouTube")).toBeTruthy();
    const rowB = screen.getByText("Song B").closest("li")!;
    await userEvent.click(within(rowB).getByRole("button", { name: /retry/i }));
    expect(m.retry).toHaveBeenCalledWith({ id: 2 });
    const rowA = screen.getByText("Song A").closest("li")!;
    expect(within(rowA).queryByRole("button", { name: /retry/i })).toBeNull();
    await userEvent.click(within(rowA).getByTitle("Remove from the list"));
    expect(m.hide).toHaveBeenCalledWith({ id: 1 });
  });

  it("disables request actions while the server is stopped", () => {
    m.list = {
      outDir: settings.outDir,
      requests: [
        {
          id: 1,
          source: "youtube",
          tag: "abc",
          url: "https://youtu.be/abc",
          createdAt: "2026-11-29T19:00:00Z",
          status: "failed",
          error: "x"
        }
      ]
    };
    render(<SongRequestsPage />);
    expect((screen.getByRole("button", { name: /retry/i }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it("saves changed settings only", async () => {
    render(<SongRequestsPage />);
    await userEvent.click(screen.getByRole("button", { name: "Song request settings" }));
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const folder = screen.getByDisplayValue(settings.outDir);
    await userEvent.clear(folder);
    await userEvent.type(folder, "E:\\Requests");
    expect(save.disabled).toBe(false);
    await userEvent.click(save);
    expect(m.save).toHaveBeenCalledWith({
      settings: { ...settings, outDir: "E:\\Requests" }
    });
  });

  it("a setting typed while the save before restarts the server is kept", async () => {
    const page = render(<SongRequestsPage />);
    await userEvent.click(screen.getByRole("button", { name: "Song request settings" }));
    const folder = screen.getByDisplayValue(settings.outDir);
    await userEvent.clear(folder);
    await userEvent.type(folder, "E:\\Requests ");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const ip = screen.getByPlaceholderText("auto");
    await userEvent.type(ip, "10.0.0.5");
    m.status = status({ settings: { ...settings, outDir: "E:\\Requests" } }); // the next poll
    page.rerender(<SongRequestsPage />);
    expect((ip as HTMLInputElement).value).toBe("10.0.0.5");
    expect((folder as HTMLInputElement).value).toBe("E:\\Requests");
  });
});
