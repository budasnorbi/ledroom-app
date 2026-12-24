import {
  rekordboxEdits,
  type SyncSet
} from "@backend/nest/features/set-builder/rekordbox-playlists";
import { describe, expect, it } from "vitest";

const set = (trackIds: string[]): SyncSet => ({ id: "s", name: "v2", trackIds, playlistId: "p" });
const folder = (trackIds: string[]) => [{ id: "p", name: "v2", trackIds }];
const library = new Set(["a", "b", "c", "d"]);

describe("rekordboxEdits", () => {
  it("takes a playlist edited in rekordbox when the set is unchanged since the last sync", () => {
    expect(
      rekordboxEdits([set(["a", "b"])], folder(["b", "a", "c"]), { s: ["a", "b"] }, library)
    ).toEqual({
      s: ["b", "a", "c"]
    });
  });

  it("keeps the app's set when it was edited in the app (rekordbox unchanged)", () => {
    expect(
      rekordboxEdits([set(["a", "b", "d"])], folder(["a", "b"]), { s: ["a", "b"] }, library)
    ).toEqual({});
  });

  it("takes rekordbox's version when both sides changed (rekordbox has priority)", () => {
    expect(
      rekordboxEdits([set(["a", "d"])], folder(["a", "c"]), { s: ["a", "b"] }, library)
    ).toEqual({
      s: ["a", "c"]
    });
  });

  it("takes rekordbox's version for a set synced before the record was kept", () => {
    expect(rekordboxEdits([set(["a", "b"])], folder(["a", "b", "c"]), {}, library)).toEqual({
      s: ["a", "b", "c"]
    });
  });

  it("ignores set tracks no longer in the collection when deciding the app is unchanged", () => {
    expect(
      rekordboxEdits([set(["a", "gone", "b"])], folder(["a", "c"]), { s: ["a", "b"] }, library)
    ).toEqual({ s: ["a", "c"] });
  });

  it("keeps the app's edits when a synced track was deleted from the collection", () => {
    const synced = { s: ["a", "gone", "b"] };
    const edited = set(["a", "gone", "b", "c", "d"]);
    // rekordbox takes it out of the playlist, or leaves the entry behind
    expect(rekordboxEdits([edited], folder(["a", "b"]), synced, library)).toEqual({});
    expect(rekordboxEdits([edited], folder(["a", "gone", "b"]), synced, library)).toEqual({});
  });

  it("leaves a set alone whose playlist was deleted in rekordbox, or never synced", () => {
    expect(rekordboxEdits([set(["a"])], [], { s: ["a"] }, library)).toEqual({});
    expect(
      rekordboxEdits([{ ...set(["a"]), playlistId: null }], folder(["b"]), {}, library)
    ).toEqual({});
  });
});
