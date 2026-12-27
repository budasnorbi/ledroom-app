/** @vitest-environment jsdom */
import { PLUGINS } from "@backend/nest/features/plugins/plugins";
import { PluginList } from "@render/components/PluginList";
import { PluginSlot } from "@render/plugins";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";

/** Real query cache and tRPC client, fake backend. */
let on: Set<string>;
const list = () => PLUGINS.map((p) => ({ ...p, enabled: on.has(p.id), missing: null }));

beforeEach(() => {
  queryClient.clear();
  on = new Set();
  window.electron = {
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data: string }) => {
      if (procedureName === "plugins") return list();
      if (procedureName === "setPlugin") {
        const { id, enabled } = JSON.parse(data);
        if (enabled) on.add(id);
        else on.delete(id);
        return list();
      }
      return procedureName === "wavSongs" ? [] : null;
    }
  } as never;
});
afterEach(cleanup);

it("a plugin's part of the app shows only while it is switched on", async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <PluginList />
      <div data-testid="slot">
        <PluginSlot slot="settings" props={{}} />
      </div>
    </QueryClientProvider>
  );
  const flac = await screen.findByRole("switch", { name: /WAV to FLAC/ });
  const slot = screen.getByTestId("slot");
  expect(screen.getAllByRole("switch")).toHaveLength(PLUGINS.length);
  expect(slot).toBeEmptyDOMElement();
  await userEvent.click(flac);
  await expect.poll(() => slot.childElementCount).toBe(1);
  await userEvent.click(flac);
  await expect.poll(() => slot.childElementCount).toBe(0);
});

it("a failure reads as the backend said it, without Electron's own words before it", async () => {
  const send = window.electron.sendTrpcEvent;
  window.electron.sendTrpcEvent = (event) =>
    event.procedureName === "setPlugin"
      ? Promise.reject(
          new Error("Error invoking remote method 'trpc': TRPCError: database or disk is full")
        )
      : send(event);
  render(
    <QueryClientProvider client={queryClient}>
      <PluginList />
    </QueryClientProvider>
  );
  await userEvent.click(await screen.findByRole("switch", { name: /WAV to FLAC/ }));
  expect((await screen.findByRole("alert")).textContent).toBe("database or disk is full");
});

it("a note not sent yet is still there after another region was selected", async () => {
  const region = (id: string) => ({ id, songId: "s", label: id, startMs: 0, endMs: 1 }) as never;
  const ui = (id: string) => (
    <QueryClientProvider client={queryClient}>
      <PluginSlot key={id} slot="region" props={{ region: region(id) }} />
    </QueryClientProvider>
  );
  on.add("show-feedback");
  const { rerender } = render(ui("a"));
  await userEvent.type(await screen.findByRole("textbox"), "too bright");
  rerender(ui("b"));
  expect(await screen.findByRole("textbox")).toHaveValue("");
  rerender(ui("a"));
  expect(await screen.findByRole("textbox")).toHaveValue("too bright");
});
