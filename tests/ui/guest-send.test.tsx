// @vitest-environment jsdom
import * as query from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import path from "path";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import type { ComponentType } from "react";
import { build, type Rollup } from "vite";
import { expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn() };

/** The real guest page: bundled in memory with its own "@/" alias, axios replaced by `http`. */
async function guestPage(): Promise<ComponentType> {
  const src = path.resolve("song-request/web/src");
  const mods: Record<string, unknown> = {
    react: React,
    "react/jsx-runtime": jsx,
    "@tanstack/react-query": query,
    axios: { create: () => http, isAxiosError: (e: unknown) => !!e }
  };
  const out = (await build({
    configFile: false,
    logLevel: "silent",
    publicDir: false,
    resolve: { alias: { "@": src }, dedupe: ["react", "react-dom"] },
    build: {
      write: false,
      minify: false,
      lib: { entry: path.join(src, "guest/GuestApp.tsx"), formats: ["cjs"] },
      rollupOptions: { external: [...Object.keys(mods), "react-dom"] }
    }
  })) as Rollup.RollupOutput[];
  const mod = { exports: {} as { GuestApp: ComponentType } };
  const reactDom = await import("react-dom");
  new Function("require", "module", "exports", out[0].output[0].code)(
    (id: string) => (id === "react-dom" ? reactDom : mods[id]),
    mod,
    mod.exports
  );
  return mod.exports.GuestApp;
}

it("keeps the link pasted while the one before is still being sent", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = () => undefined;
      disconnect = () => undefined;
    }
  );
  const GuestApp = await guestPage();
  http.get.mockImplementation(async (url: string, o: { params?: { url: string } }) => {
    if (url === "/api/info") return { data: { paused: false, perGuest: 3, windowMin: 15 } };
    if (url === "/api/catalog") throw { response: { status: 404 } };
    return {
      data: {
        source: "youtube",
        url: o.params!.url,
        title: `Song ${o.params!.url.slice(-1)}`,
        author: "A",
        thumb: null,
        tooLong: false,
        alreadyRequested: false
      }
    };
  });
  let answer!: (v: unknown) => void;
  http.post.mockReturnValue(new Promise((r) => (answer = r)));

  render(
    <query.QueryClientProvider client={new query.QueryClient()}>
      <GuestApp />
    </query.QueryClientProvider>
  );
  const box = await screen.findByRole<HTMLInputElement>("textbox");
  fireEvent.change(box, { target: { value: "https://youtu.be/aaaaaaaaaa1" } });
  await screen.findByText("Song 1");
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  await waitFor(() => expect(http.post).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.change(box, { target: { value: "https://youtu.be/aaaaaaaaaa2" } });
  await screen.findByText("Song 2");
  expect(box.value).toBe("https://youtu.be/aaaaaaaaaa2");

  await act(async () => answer({ data: { ok: true, message: "Got it! The DJ has your song." } }));
  await screen.findByText("Got it! The DJ has your song.");
  expect(http.post).toHaveBeenCalledTimes(1); // only the first song was sent
  expect(box.value).toBe("https://youtu.be/aaaaaaaaaa2");
}, 30_000);

it.each([
  [429, true], // too many previews asked for: says nothing about the song
  [400, false] // a playlist
])(
  "a preview refused with %i: can be sent %s",
  async (status, sendable) => {
    const GuestApp = await guestPage();
    http.get.mockImplementation(async (url: string) => {
      if (url === "/api/info") return { data: { paused: false, perGuest: 1, windowMin: 15 } };
      if (url === "/api/catalog") throw { response: { status: 404 } };
      throw { response: { status, data: { error: "No preview" } } };
    });
    render(
      <query.QueryClientProvider
        client={new query.QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <GuestApp />
      </query.QueryClientProvider>
    );
    const box = await screen.findByRole<HTMLInputElement>("textbox");
    fireEvent.change(box, { target: { value: "https://youtu.be/aaaaaaaaaa3" } });
    await screen.findByText("No preview");
    const send = screen.queryByRole<HTMLButtonElement>("button", { name: "Send request" });
    expect(!!send && !send.disabled).toBe(sendable);
  },
  30_000
);

const linksOnly = async (url: string, o: { params?: { url: string } }) => {
  if (url === "/api/info") return { data: { paused: false, perGuest: 3, windowMin: 15 } };
  if (url === "/api/catalog") throw { response: { status: 404 } };
  return { data: { source: "youtube", url: o.params!.url, title: "Song", author: "A" } };
};
const show = (GuestApp: ComponentType) => {
  const client = new query.QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <query.QueryClientProvider client={client}>
      <GuestApp />
    </query.QueryClientProvider>
  );
  return client;
};

it("a song sent without a connection says so at once, and is not sent later", async () => {
  const GuestApp = await guestPage();
  http.get.mockImplementation(linksOnly);
  http.post.mockReset().mockRejectedValue({ message: "Network Error" });
  show(GuestApp);
  const box = await screen.findByRole<HTMLInputElement>("textbox");
  fireEvent.change(box, { target: { value: "https://youtu.be/aaaaaaaaaa4" } });
  await screen.findByText("Song");
  try {
    query.onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    await screen.findByText(/^Could not reach the DJ/);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    http.post.mockClear();
  } finally {
    query.onlineManager.setOnline(true);
  }
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(http.post).not.toHaveBeenCalled();
}, 30_000);

it("a link already used is not taken from the clipboard again when the phone wakes up", async () => {
  let clip = "https://youtu.be/aaaaaaaaaa5";
  vi.stubGlobal("isSecureContext", true);
  Object.assign(navigator, {
    clipboard: { readText: async () => clip },
    permissions: { query: async () => ({ state: "granted" }) }
  });
  const GuestApp = await guestPage();
  http.get.mockImplementation(linksOnly);
  show(GuestApp);
  const box = await screen.findByRole<HTMLInputElement>("textbox");
  const wake = async () => {
    fireEvent(document, new Event("visibilitychange"));
    await act(() => new Promise((r) => setTimeout(r, 50)));
  };
  await wake();
  expect(box.value).toBe(clip);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await wake();
  expect(box.value).toBe("");
  clip = "https://youtu.be/aaaaaaaaaa6"; // copied since
  await wake();
  expect(box.value).toBe(clip);
}, 30_000);

it("search results listed twice as the ranking changed between pages are gone after a refresh", async () => {
  let more!: (e: unknown[]) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (e: unknown[]) => void) {
        more = cb;
      }
      observe = () => undefined;
      disconnect = () => undefined;
    }
  );
  const songs = Array.from({ length: 40 }, (_, i) => ({
    ...{ id: `${i}`, title: `Love ${i}`, artist: null, art: false }
  }));
  let order = songs;
  const GuestApp = await guestPage();
  http.get.mockImplementation(async (url: string, o: { params: Record<string, number> }) => {
    if (url === "/api/info") return { data: { paused: false, perGuest: 3, windowMin: 15 } };
    const { offset, limit } = o.params;
    return { data: { ranked: true, total: 40, tracks: order.slice(offset, offset + limit) } };
  });
  const client = show(GuestApp);
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "love" } });
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^Request/ })).toHaveLength(30));
  order = [...songs].reverse(); // another song plays now
  await act(async () => more([{ isIntersecting: true }]));
  await act(() => new Promise((r) => setTimeout(r, 50)));
  const rows = () => screen.getAllByRole("button", { name: /^Request/ }).map((b) => b.textContent);
  expect(new Set(rows()).size).toBe(rows().length);
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(rows()).toEqual(order.map((s) => s.title)));
}, 30_000);
