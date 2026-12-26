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
