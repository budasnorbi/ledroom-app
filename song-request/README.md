# Party Song Request

Guests point their phone camera at a QR code, paste a YouTube, Spotify, Apple Music or SoundCloud link, and LEDroom downloads the audio (m4a) into a folder rekordbox can see. Guests don't install anything, sign up or join any WiFi: the page is published on a public HTTPS address through Tailscale Funnel, so mobile data works.

## Supported links
- **YouTube**: `youtube.com/watch?v=…`, `youtu.be/…`, `music.youtube.com`, Shorts. Downloaded directly.
- **SoundCloud**: track links (`soundcloud.com/artist/track`, private `…/s-xxxx` links, `on.soundcloud.com/…` short links). Downloaded directly. Playlists (`/sets/`) and profiles are rejected.
- **Spotify**: song links (`open.spotify.com/track/…`, `spotify.link/…` short links). Spotify audio is DRM-protected and can't be downloaded, so the server reads the title, artist and length from Spotify's public embed page and downloads the best match on YouTube (see Downloads). The file gets Spotify's title and artist as tags. Albums, playlists and artists are rejected.
- **Apple Music**: song links (`music.apple.com/<country>/album/…?i=<trackId>` as shared from the app, or `…/song/…`). Same as Spotify: title, artist and length come from Apple's public iTunes Lookup API (no key needed) and the best-matching YouTube video is downloaded. Album links without a song (`?i=`) are rejected.

## The DJ's library
The guest page is one page with one box: a pasted song link goes to the link flow (preview, Send request), anything else typed searches the DJ's library. Inside LEDroom the box searches the whole rekordbox collection by artist and title (accents ignored) and guests tap Request; under the results the page explains how to request any other song by link. Guests see the song name and artist only. The songs that would follow the track playing now come first, scored by key (Camelot moves as in the Set Builder), tempo (within 3/6/10 %, half and double time count) and genre. The playing track comes from the rekordbox decks (StemMixer's deck reader): the playing deck with its fader furthest up, kept while paused. Tracks on the decks and tracks played tonight (audible, fader up, for 30 s in total; remembered for 12 h, also across restarts) are left out. Without a playing deck the list is sorted by artist.

A library request needs no download: it shows up in the request list as done, with the track's key, BPM and file path. The same song again that night gets "Already on the list!". "Songs per guest / 15 min" counts links and library picks together (default 1); "Library picks per guest / 15 min" caps library picks within it. Library picks also count toward the party limit. Without LEDroom's catalog (the server used on its own) `/api/catalog` is 404 and the page shows only the link form.

**Alert over rekordbox**: every new request shows a small card in the bottom right corner of the screen the mouse is on, always on top (over rekordbox in full screen), click-through and never focused. The card fades after 8 s; a pill with the unread count stays until LEDroom's Song Requests tab is looked at, or 1 minute without a new request. Settings: "Show new requests over rekordbox".

## Guests, limits and privacy
- Each phone gets a device cookie on its first visit; limits count per phone, so many phones behind one carrier IP (mobile data through the tunnel) don't share one limit. Without the cookie the IP counts, and one IP can't get more than 30 requests in through any number of phones per 15 min.
- A pasted link to a song already in the collection (title, artist, length within 15 %) becomes a library pick: no download, the once-a-night and played-tonight checks apply.
- Search lists exact title / artist matches first, then those that start with the words, then the rest; within each, what fits the mix.
- IPs and device IDs are dropped from requests older than 12 hours.
- **Pause requests** (Server card): the page stays up and says requests are paused; searches and sends get 423.
- The page is English only (texts in `web/src/lib/i18n.ts`).
- Requests whose song played tonight show "Played tonight" in the DJ list and sink to the bottom (library picks by track, downloads once imported into rekordbox).

## Into rekordbox: a StemMixer watch folder
Downloads reach rekordbox through a folder, library picks through StemMixer; LEDroom never writes rekordbox's database itself. Make the download folder a StemMixer watch folder: in the root `.env` set `WATCH_FOLDER_1=<download folder>` and `IMPORT_PLAYLIST=Party Requests` (a normal playlist you create in rekordbox once), then run `powershell rekordbox\install.ps1` with rekordbox closed. StemMixer then imports each finished download within a few seconds (rekordbox analyses it) and adds it to that playlist; downloads made while rekordbox was closed come in at its next start. Library picks are already in the collection: LEDroom adds them to the rekordbox playlist **Party Requests** (a normal playlist you create once) through StemMixer's request pipe (`\\.\pipe\StemMixerRequests`, macOS `requests.sock`), which runs rekordbox's own import inside rekordbox, so the track keeps its cues and is not copied. While rekordbox is closed the picks wait and go in once StemMixer answers (LEDroom asks every 10 s). Outcomes are in LEDroom's log (`[rekordbox]` lines).

## Downloads
One at a time: the rest wait in the queue (up to **Songs waiting to download**). YouTube and SoundCloud links download that exact upload. Spotify and Apple Music audio is DRM-protected, so the server searches YouTube for "Artist - Title": the song's extended mix first, else the upload about as long as the store's version (the radio edit); the video title must have the song's title words, and live, sped-up, slowed, nightcore, karaoke, cover and similar versions are skipped unless the requested title names them (`searchArgs` in `src/backend/nest/features/song-request/sources.ts`).

## In LEDroom

The server runs inside LEDroom: open the **Song Requests** tab (next to Set Builder).

- **Server**: Start / Stop. With "Public address: Tailscale Funnel" a start publishes the guest page on `https://<laptop>.<tailnet>.ts.net` (mobile data works) and Stop, or closing LEDroom, turns Funnel off again. The first time, Tailscale may need Funnel enabled once: the tab shows the `login.tailscale.com` link. Without Tailscale, guests must be on the laptop's WiFi (allow Windows Firewall on Private networks).
- **QR code**: the code guests scan, **Show** puts it over the whole window for a screen or projector, **New** makes a new key. The address buttons switch between the public address and a WiFi-only code per network card.
- **Requests**: live list with status, Retry for failed downloads, hide, open the download folder.
- **Settings**: party name, download folder, public address (Tailscale Funnel, or none for WiFi only), guest port, WiFi IP, every limit (songs / submits / previews per guest and per party per 15 min, queue size, longest song, download timeout) and the yt-dlp command. The server starts only with **Start**. Saving restarts a running server.

Settings, the QR key and the request list live in LEDroom's user data (`song-request.json`, `song-requests.json`). On a machine's first start they come from the `SONG_REQUEST_*` values in LEDroom's root `.env` (see `.env.sample`) and, if still there, the old standalone server's `song-request/.env` and `requests.json`; after that the tab owns them.

Tools: yt-dlp (`python -m pip install --user -U yt-dlp`, no admin needed; the tab shows its version and updates it) and ffmpeg on PATH. Tailscale is optional.

## Layout

- The server lives in LEDroom: `src/backend/nest/features/song-request/server.ts` (`createSongRequestServer` and its types: guest page + API, rate limits, download queue) and `sources.ts` (link handling, metadata, the YouTube search), run by `song-request.service.ts`; the tab is `src/frontend/components/song-requests/`.
- `web/`: the guest page (Vite + React + TypeScript, Tailwind, shadcn/ui, TanStack Query). `pnpm --filter song-request-web build` builds it into `web/dist`, which LEDroom serves (packaged: `resources/song-request-web`); LEDroom's `pnpm build` does this. `pnpm --filter song-request-web dev` runs Vite with `/api` proxied to the guest port of a running server.

## Without StemMixer
Downloads can be played from rekordbox's Explorer; library picks are not added to a playlist.
1. Preferences → View → Layout → tick **Explorer**.
2. In the left tree, open **Explorer** and browse to the download folder.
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
