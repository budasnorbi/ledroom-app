# Party Song Request

Guests point their phone camera at a QR code, paste a YouTube, Spotify, Apple Music or SoundCloud link, and LEDroom downloads the audio (m4a) into a folder rekordbox can see. Guests don't install anything, sign up or join any WiFi: the page is published on a public HTTPS address through Tailscale Funnel, so mobile data works.

## Supported links
- **YouTube**: `youtube.com/watch?v=…`, `youtu.be/…`, `music.youtube.com`, Shorts. Downloaded directly.
- **SoundCloud**: track links (`soundcloud.com/artist/track`, private `…/s-xxxx` links, `on.soundcloud.com/…` short links). Downloaded directly. Playlists (`/sets/`) and profiles are rejected.
- **Spotify**: song links (`open.spotify.com/track/…`, `spotify.link/…` short links). Spotify audio is DRM-protected and can't be downloaded, so the server reads the title, artist and length from Spotify's public embed page and downloads the first YouTube search result for "Artist - Title" whose length is within about 15% of the Spotify track. The file gets Spotify's title and artist as tags. Albums, playlists and artists are rejected.
- **Apple Music**: song links (`music.apple.com/<country>/album/…?i=<trackId>` as shared from the app, or `…/song/…`). Same as Spotify: title, artist and length come from Apple's public iTunes Lookup API (no key needed) and the best-matching YouTube video is downloaded. Album links without a song (`?i=`) are rejected.

## In LEDroom

The server runs inside LEDroom: open the **Song Requests** tab (next to Set Builder).

- **Server**: Start / Stop. With "Public address: Tailscale Funnel" a start publishes the guest page on `https://<laptop>.<tailnet>.ts.net` (mobile data works) and Stop, or closing LEDroom, turns Funnel off again. The first time, Tailscale may need Funnel enabled once: the tab shows the `login.tailscale.com` link. Without Tailscale, guests must be on the laptop's WiFi (allow Windows Firewall on Private networks).
- **QR code**: the code guests scan, **Show** puts it over the whole window for a screen or projector, **New** makes a new key. The address buttons switch between the public address and a WiFi-only code per network card.
- **Requests**: live list with status, Retry for failed downloads, hide, open the download folder.
- **Settings**: download folder, public address (Tailscale, none, or another tunnel's https address such as a Cloudflare Tunnel pointed at the guest port), guest port, WiFi IP, every limit (songs / submits / previews per guest and per party per 10 min, queue size, longest song, download timeout) and the yt-dlp command; "Start with LEDroom". Saving restarts a running server.

Settings, the QR key and the request list live in LEDroom's user data (`song-request.json`, `song-requests.json`). On a machine's first start they come from the `SONG_REQUEST_*` values in LEDroom's root `.env` (see `.env.sample`) and, if still there, the old standalone server's `song-request/.env` and `requests.json`; after that the tab owns them.

Tools: yt-dlp (`python -m pip install --user -U yt-dlp`, no admin needed; the tab shows its version and updates it) and ffmpeg on PATH. Tailscale is optional.

## Layout

- `server.js`, `sources.js`: the server as a library (`createSongRequestServer`, types in `index.d.ts`): guest page + API, rate limits, download queue, link handling. LEDroom's `src/backend/nest/features/song-request/` runs it; the tab is `src/frontend/components/song-requests/`.
- `web/`: the guest page (Vite + React + TypeScript, Tailwind, shadcn/ui, TanStack Query). `pnpm --filter song-request-web build` builds it into `web/dist`, which LEDroom serves (packaged: `resources/song-request-web`); LEDroom's `pnpm build` does this. `pnpm --filter song-request-web dev` runs Vite with `/api` proxied to the guest port of a running server.

## rekordbox
1. Preferences → View → Layout → tick **Explorer**.
2. In the left tree, open **Explorer** and browse to `D:\Music\PartyRequests`.
3. New requests show up there (click the folder again to refresh). Drag a track onto a deck; it gets analyzed when it loads.
4. After the party you can drag the folder into Collection to keep the tracks.

## Access protection
With Funnel the page is on the public internet, so this key is what keeps strangers out. The QR code contains a secret key (`/?k=...`). The first scan stores it in a cookie and redirects to a clean URL. Opening the page without the key shows a "Scan the QR code" page, and the API returns 403. If the link leaks, click **New** on the QR code card: old QR codes and cookies stop working and guests scan the new one. The QR code in LEDroom picks up the new key by itself. LEDroom keeps the key in its user data (`song-request.json`).

## Pasting links
Over the public HTTPS address the **Paste link** button reads the clipboard directly (the browser asks once). In WiFi-only mode the page is plain http, where browsers block clipboard reads, so guests long-press the input box and tap **Paste**. Shared text like "Check this out https://youtu.be/... via YouTube" or "… on Spotify" is fine: the link is extracted and a preview (thumbnail + title) is shown before sending.

## Notes
- Songs already requested, or already in the download folder, are never downloaded again. Guests just see "The DJ already has this one!". The file name ends with a tag that identifies the song: `Title [videoId].m4a` (YouTube), `Title [sc-<hash>].m4a` (SoundCloud), `Artist - Title [sp-<trackId>].m4a` (Spotify), `Artist - Title [am-<trackId>].m4a` (Apple Music). The same song shared from different services counts as different requests.
- The laptop needs internet for downloads (venue WiFi or a phone hotspot).
- YouTube audio is about 128 kbps AAC, SoundCloud 128 kbps: fine for a house party.
- A Spotify or Apple Music request can pick the wrong YouTube version (cover, remix). The Song Requests tab shows the file name; hide the request and grab the track another way if it's off. "no matching song found on YouTube" means no result had the right length.
- Spotify metadata comes from its undocumented embed page. If Spotify changes it, Spotify links fail with "Couldn't reach Spotify" while YouTube and SoundCloud keep working.
- Downloading from YouTube or SoundCloud is against their Terms of Service. Use this only for a private party.
