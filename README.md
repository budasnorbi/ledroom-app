# Party Song Request

Guests point their phone camera at a QR code, paste a YouTube, Spotify, Apple Music or SoundCloud link, and the laptop downloads the audio (m4a) into a folder rekordbox can see. Guests don't install anything, sign up or join any WiFi: the page is published on a public HTTPS address through Tailscale Funnel, so mobile data works.

## Supported links
- **YouTube**: `youtube.com/watch?v=…`, `youtu.be/…`, `music.youtube.com`, Shorts. Downloaded directly.
- **SoundCloud**: track links (`soundcloud.com/artist/track`, private `…/s-xxxx` links, `on.soundcloud.com/…` short links). Downloaded directly. Playlists (`/sets/`) and profiles are rejected.
- **Spotify**: song links (`open.spotify.com/track/…`, `spotify.link/…` short links). Spotify audio is DRM-protected and can't be downloaded, so the server reads the title, artist and length from Spotify's public embed page and downloads the first YouTube search result for "Artist - Title" whose length is within about 15% of the Spotify track. The file gets Spotify's title and artist as tags. Albums, playlists and artists are rejected.
- **Apple Music**: song links (`music.apple.com/<country>/album/…?i=<trackId>` as shared from the app, or `…/song/…`). Same as Spotify: title, artist and length come from Apple's public iTunes Lookup API (no key needed) and the best-matching YouTube video is downloaded. Album links without a song (`?i=`) are rejected.

## One-time setup

Node.js and ffmpeg are required (both already installed on this machine).

```powershell
npm install
python -m pip install --user -U yt-dlp   # no admin needed
copy .env.example .env                   # optional: the server creates .env on first start
```

### Public HTTPS address (Tailscale Funnel)
Free, no domain needed, and the address never changes, so a printed QR code keeps working.
1. Install Tailscale and log in (already done on this laptop).
2. The first time you run `start.ps1`, Tailscale may print a `login.tailscale.com` link: open it and enable **Funnel** (and HTTPS certificates if asked). That's a one-time switch.

The address looks like `https://<laptop-name>.<tailnet>.ts.net`. Only the guest page (port 3000) is published; the DJ panel stays reachable from the laptop only. Funnel is turned off again when the server stops with Ctrl+C. If the window is closed or killed instead, Funnel stays on (visitors get an error page since nothing answers); turn it off with `tailscale funnel --https=443 off`, or it is reused on the next start. Funnel passes each guest's real IP (`X-Forwarded-For`), so per-guest rate limits work; set `DEBUG_TUNNEL=1` to log every request that comes through it. Without Tailscale (or with `TUNNEL=none`) everything works over WiFi as before. Using a Cloudflare Tunnel or similar instead: set `TUNNEL=none` and `PUBLIC_URL=https://your.address`, and point the tunnel at `http://localhost:3000`.

### rekordbox
1. Preferences → View → Layout → tick **Explorer**.
2. In the left tree, open **Explorer** and browse to `D:\Music\PartyRequests`.
3. New requests show up there (click the folder again to refresh). Drag a track onto a deck; it gets analyzed when it loads.
4. After the party you can drag the folder into Collection to keep the tracks.

## At the party

1. Make sure the laptop has internet (venue WiFi, cable or a phone hotspot). Guests don't need to be on the same network.
2. Run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File start.ps1
   ```
   This updates yt-dlp, publishes the guest page with Tailscale Funnel, starts the server and opens two browser tabs:
   - **DJ panel** at http://localhost:3001: live list of requests and their status. Only reachable from the laptop.
   - **QR code** at http://localhost:3001/qr: show it on a screen or print it. It points at the public `https://…ts.net` address, so guests just point their camera at it. If Funnel isn't available it falls back to a WiFi QR code; the links under the code switch between them.
3. WiFi-only mode (no Funnel): guests must join the laptop's WiFi. The first time, Windows Firewall asks about Node.js: allow it on **Private** networks, and set the WiFi to Private in Windows settings if guests can't open the page.

## Access protection
With Funnel the page is on the public internet, so this key is what keeps strangers out. The QR code contains a secret key (`/?k=...`). The first scan stores it in a cookie and redirects to a clean URL. Opening the page without the key shows a "Scan the QR code" page, and the API returns 403. If the link leaks, click **New QR code** on the DJ panel: old QR codes and cookies stop working and guests scan the new one. The key is kept as `PARTY_KEY` in `.env`.

## Pasting links
Over the public HTTPS address the **Paste link** button reads the clipboard directly (the browser asks once). In WiFi-only mode the page is plain http, where browsers block clipboard reads, so guests long-press the input box and tap **Paste**. Shared text like "Check this out https://youtu.be/... via YouTube" or "… on Spotify" is fine: the link is extracted and a preview (thumbnail + title) is shown before sending.

## Config (`.env`)

Settings and the secret QR key live in `.env`, which is git-ignored. `.env.example` lists every option. Real environment variables override `.env`.

| Var | Default |
|---|---|
| `PARTY_KEY` | generated on first start |
| `OUT_DIR` | `D:\Music\PartyRequests` |
| `GUEST_PORT` / `DJ_PORT` | `3000` / `3001` |
| `TUNNEL` | `tailscale` (publish with Funnel) or `none` (WiFi only) |
| `PUBLIC_URL` | filled in by `start.ps1` from Tailscale; set it yourself for another tunnel |
| `GUEST_HOST` | auto-detected laptop IP used in the WiFi QR code |
| `MAX_DURATION_SEC` | `600` (rejects videos longer than 10 min) |
| `RATE_MAX` | `5` new songs per guest per 10 min |
| `RATE_ATTEMPTS` | `15` submits of any kind per guest per 10 min |
| `RATE_GLOBAL` | `40` new songs for the whole party per 10 min |
| `RATE_PREVIEW` | `40` link previews per guest per 10 min |
| `RATE_PREVIEW_GLOBAL` | `200` previews for the whole party per 10 min |
| `DOWNLOAD_TIMEOUT_SEC` | `300` kill a single download if it hangs this long |
| `MAX_QUEUED` | `20` songs waiting to download |

## Notes
- Songs already requested, or already in the download folder, are never downloaded again. Guests just see "The DJ already has this one!". The file name ends with a tag that identifies the song: `Title [videoId].m4a` (YouTube), `Title [sc-<hash>].m4a` (SoundCloud), `Artist - Title [sp-<trackId>].m4a` (Spotify), `Artist - Title [am-<trackId>].m4a` (Apple Music). The same song shared from different services counts as different requests.
- The laptop needs internet for downloads (venue WiFi or a phone hotspot).
- YouTube audio is about 128 kbps AAC, SoundCloud 128 kbps: fine for a house party.
- A Spotify or Apple Music request can pick the wrong YouTube version (cover, remix). The DJ panel shows the file name; hide the request and grab the track another way if it's off. "no matching song found on YouTube" means no result had the right length.
- Spotify metadata comes from its undocumented embed page. If Spotify changes it, Spotify links fail with "Couldn't reach Spotify" while YouTube and SoundCloud keep working.
- Downloading from YouTube or SoundCloud is against their Terms of Service. Use this only for a private party.
