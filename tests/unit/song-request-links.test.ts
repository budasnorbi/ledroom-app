import { describe, expect, it } from "vitest";
import { parseInput } from "@backend/nest/features/song-request/sources";

const error = async (link: string) => ((await parseInput(link)) as { error?: string }).error;

describe("song links: playlists and albums are refused", () => {
  it.each([
    [
      "https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG",
      /YouTube video links/
    ],
    ["https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M", /Spotify song links/],
    ["https://open.spotify.com/album/4aawyAB9vmqN3uQ7FjRGTy", /Spotify song links/],
    ["https://soundcloud.com/user-1/sets/party-mix", /SoundCloud track links/],
    [
      "https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb",
      /Apple Music song links/
    ]
  ])("%s", async (link, message) => {
    expect(await error(link)).toMatch(message);
  });

  // Share -> Copy link on a song inside a playlist gives the song's own link (the playlist
  // rides along as a parameter): that one song is requested.
  it.each([
    [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4",
      "youtube",
      "https://youtu.be/dQw4w9WgXcQ"
    ],
    [
      "https://open.spotify.com/track/0bYg9bo50gSsH3LtXe2SQn?si=abc&context=spotify%3Aplaylist%3A37i9dQZF1DXcBWIGoYBM5M",
      "spotify",
      "https://open.spotify.com/track/0bYg9bo50gSsH3LtXe2SQn"
    ],
    [
      "https://soundcloud.com/avicii/levels?in=user-1/sets/party-mix",
      "soundcloud",
      "https://soundcloud.com/avicii/levels"
    ],
    ["https://music.apple.com/us/album/levels/1440837096?i=1440837100", "apple", undefined]
  ])("a song from a playlist: %s", async (link, source, url) => {
    const song = await parseInput(link);
    expect(song).toMatchObject({ source });
    if (url) expect(song).toMatchObject({ url });
  });
});

// a chat message copied whole: "try this (https://youtu.be/...)!"
it.each([
  "try this (https://youtu.be/dQw4w9WgXcQ)!",
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ.",
  "https://soundcloud.com/avicii/levels, please",
  "*https://music.apple.com/us/album/levels/1440837096?i=1440837100*"
])("a link inside a sentence: %s", async (text) => {
  expect(await parseInput(text)).not.toHaveProperty("error");
});
