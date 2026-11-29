/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "ledroom.setBuilder";
/** The store as a fresh app start reads it from the saved prefs. */
async function freshStore() {
  vi.resetModules();
  const { useSetBuilderStore } = await import("../../src/frontend/store/set-builder.store");
  return useSetBuilderStore.getState();
}

beforeEach(() => localStorage.clear());

describe("set builder prefs", () => {
  it("sorts the library by key by default", async () => {
    expect((await freshStore()).librarySort).toEqual({ by: "key", desc: false });
  });

  it("moves prefs saved before key was the default over to key once", async () => {
    localStorage.setItem(KEY, JSON.stringify({ librarySort: { by: "default", desc: false } }));
    expect((await freshStore()).librarySort).toEqual({ by: "key", desc: false });
  });

  it("keeps a sort the user picked, and the library order once picked again", async () => {
    localStorage.setItem(KEY, JSON.stringify({ librarySort: { by: "bpm", desc: true } }));
    expect((await freshStore()).librarySort).toEqual({ by: "bpm", desc: true });

    const store = await freshStore();
    store.set({ librarySort: { by: "default", desc: false } });
    expect(JSON.parse(localStorage.getItem(KEY)!).v).toBe(2);
    expect((await freshStore()).librarySort).toEqual({ by: "default", desc: false });
  });

  it("drops the old title sort", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        v: 2,
        librarySort: { by: "title", desc: false },
        recommendSort: { by: "title", desc: true }
      })
    );
    const s = await freshStore();
    expect(s.librarySort).toEqual({ by: "key", desc: false });
    expect(s.recommendSort).toEqual({ by: "default", desc: false });
  });
});
