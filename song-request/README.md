# Party Song Request

Guests point their phone camera at a QR code, paste a YouTube, Spotify, Apple Music or SoundCloud link, and LEDroom downloads the audio (m4a) into a folder rekordbox can see. Guests don't install anything, sign up or join any WiFi: the page is published on a public HTTPS address through Tailscale Funnel, so mobile data works.

## Supported links
- **YouTube**: `youtube.com/watch?v=…`, `youtu.be/…`, `music.youtube.com`, Shorts. Downloaded directly.
- **SoundCloud**: track links (`soundcloud.com/artist/track`, private `…/s-xxxx` links, `on.soundcloud.com/…` short links). Downloaded directly. Playlists (`/sets/`) and profiles are rejected.
- **Spotify**: song links (`open.spotify.com/track/…`, `spotify.link/…` short links). Spotify audio is DRM-protected and can't be downloaded, so the server reads the title, artist and length from Spotify's public embed page and downloads the first YouTube search result for "Artist - Title" whose length is within about 15% of the Spotify track. The file gets Spotify's title and artist as tags. Albums, playlists and artists are rejected.
- **Apple Music**: song links (`music.apple.com/<country>/album/…?i=<trackId>` as shared from the app, or `…/song/…`). Same as Spotify: title, artist and length come from Apple's public iTunes Lookup API (no key needed) and the best-matching YouTube video is downloaded. Album links without a song (`?i=`) are rejected.

## The DJ's library
The guest page is one page with one box: a pasted song link goes to the link flow (preview, Send request), anything else typed searches the DJ's library. Inside LEDroom the box searches the whole rekordbox collection by artist and title (accents ignored) and guests tap Request; under the results the page explains how to request any other song by link. Guests see the song name and artist only. The songs that would follow the track playing now come first, scored by key (Camelot moves as in the Set Builder), tempo (within 3/6/10 %, half and double time count) and genre. The playing track comes from the rekordbox decks (StemMixer's deck reader): the playing deck with its fader furthest up, kept while paused. Tracks on the decks and tracks played tonight (audible, fader up, for 30 s in total; remembered for 12 h, also across restarts) are left out. Without a playing deck the list is sorted by artist.

A library request needs no download: it shows up in the request list as done, with the track's key, BPM and file path. When another guest asks for the same song that night it gets a vote instead (once per guest): the list shows "×3" and sorts by **Most wanted**. Library picks have their own per-guest limit ("Library picks per guest / 10 min"); they also count toward the party limit. Without LEDroom's catalog (the server used on its own) `/api/catalog` is 404 and the page shows only the link form.

**Alert over rekordbox**: every new request or vote shows a small card in the bottom right corner of the screen the mouse is on, always on top (over rekordbox in full screen), click-through and never focused. The card fades after 8 s; a pill with the unread count stays until LEDroom's Song Requests tab is looked at, or 20 minutes without a new request. Settings: "Show new requests over rekordbox".

## Guests, limits and privacy
- Each phone gets a device cookie on its first visit; limits and votes count per phone, so many phones behind one carrier IP (mobile data through the tunnel) don't share one limit. Without the cookie the IP counts, and one IP can't get more than 30 requests in through any number of phones per 10 min.
- A pasted link to a song already in the collection (title, artist, length within 15 %) becomes a library pick: no download, votes and the played-tonight check apply.
- Search lists exact title / artist matches first, then those that start with the words, then the rest; within each, what fits the mix.
- IPs, device IDs and voter lists are dropped from requests older than 12 hours.
- **Pause requests** (Server card): the page stays up and says requests are paused; searches and sends get 423.
- The header shows the party / venue name from the Spotify card. Phones whose first language is Hungarian get the page and the server's messages in Hungarian (`web/src/lib/i18n.ts`, `i18n.js`); everyone else English.
- Votes don't pop the overlay (only new requests do). Requests whose song played tonight show "Played tonight" in the DJ list and sink to the bottom (library picks by track, downloads once imported into rekordbox).

## rekordbox playlist (StemMixer)
Every request's audio file goes into one rekordbox playlist while rekordbox runs: a library pick's own file at once, a download when it has finished. LEDroom never writes master.db: it sends `ADD <playlist>\t<file>` to StemMixer (`\\.\pipe\StemMixerRequests`, macOS `requests.sock`), which runs rekordbox's own import inside rekordbox, so downloads are imported and analysed and tracks already in the collection keep their cues. Create the playlist (a normal one) in rekordbox once and enter its name in the **rekordbox playlist** card. Creating a playlist per night, removing hidden requests and ordering by key and votes need rekordbox functions StemMixer doesn't call yet (`rekordbox/.hermes/plans/2026-12-01_request-playlist.md`). Don't make the download folder a StemMixer watch folder with the same playlist.

## Spotify playlist (rekordbox)
rekordbox (with Spotify Premium) shows your Spotify playlists in its Spotify folder. LEDroom puts every request into tonight's playlist on your Spotify, "<party / venue> <date>" (a party past midnight stays on its evening; a new name or a new night makes a new playlist): Spotify links as they are, Apple Music links and library picks by artist and title, YouTube / SoundCloud links after the download by the video's artist and title. A search result counts only when the title and an artist match and the length is within 15 %; otherwise the request shows "Not found on Spotify". Each track goes in once per playlist; hiding its request takes it out again. The playlist keeps songs in key with what's playing first (same, ±1, relative), unknown keys (Spotify gives no keys; only library picks have one) in the middle, the rest last, and more votes first within each; it reorders after each change and whenever a new track has played for 30 s. Downloads (the YouTube copy) keep running: Spotify tracks only stream, so the copy is the offline backup.

Setup once, in the **Spotify playlist** card of the Song Requests tab: create an app at developer.spotify.com/dashboard (Web API, Redirect URI `http://127.0.0.1:43827/callback`), paste its Client ID, Save, Connect Spotify (log in in the browser). Spotify's Development Mode needs the app owner to have Premium and allows up to 5 users, which is fine for your own account. The refresh token is kept encrypted with Windows' key store (Electron safeStorage). How fast rekordbox shows a newly added track depends on rekordbox refreshing its Spotify folder.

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
