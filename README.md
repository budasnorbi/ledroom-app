# Party Song Request

Guests on the party WiFi scan a QR code, paste a YouTube link, and the laptop downloads the audio (m4a) into a folder rekordbox can see. Guests don't install anything or sign up.

## One-time setup

Node.js and ffmpeg are required (both already installed on this machine).

```powershell
npm install
python -m pip install --user -U yt-dlp   # no admin needed
copy .env.example .env                   # optional: the server creates .env on first start
```

### rekordbox
1. Preferences → View → Layout → tick **Explorer**.
2. In the left tree, open **Explorer** and browse to `D:\Music\PartyRequests`.
3. New requests show up there (click the folder again to refresh). Drag a track onto a deck; it gets analyzed when it loads.
4. After the party you can drag the folder into Collection to keep the tracks.

## At the party

1. Connect the laptop to the party WiFi. Guests must be on the **same** WiFi. No WiFi at the venue? Turn on Windows **Mobile hotspot** on the laptop and let guests join that.
2. Run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File start.ps1
   ```
   This updates yt-dlp, starts the server and opens two browser tabs:
   - **DJ panel** at http://localhost:3001: live list of requests and their status. Only reachable from the laptop.
   - **QR code** at http://localhost:3001/qr: show it on a screen or print it. If the laptop has several networks (WiFi, hotspot, VPN), pick the right one with the links under the QR code.
3. The first time, Windows Firewall asks about Node.js: allow it on **Private** networks. If guests can't open the page, set the WiFi to Private in Windows settings (Network → WiFi → network properties).

## Access protection
The QR code contains a secret key (`/?k=...`). The first scan stores it in a cookie and redirects to a clean URL. Opening the page without the key shows a "Scan the QR code" page, and the API returns 403. If the link leaks, click **New QR code** on the DJ panel: old QR codes and cookies stop working and guests scan the new one. The key is kept as `PARTY_KEY` in `.env`.

## Pasting links
The page runs over plain http on the local network, where browsers don't let a page read the clipboard. Guests long-press the input box and tap **Paste**. Shared text like "Check this out https://youtu.be/... via YouTube" is fine: the link is extracted and a preview (thumbnail + title) is shown before sending.

## Config (`.env`)

Settings and the secret QR key live in `.env`, which is git-ignored. `.env.example` lists every option. Real environment variables override `.env`.

| Var | Default |
|---|---|
| `PARTY_KEY` | generated on first start |
| `OUT_DIR` | `D:\Music\PartyRequests` |
| `GUEST_PORT` / `DJ_PORT` | `3000` / `3001` |
| `GUEST_HOST` | auto-detected laptop IP used in the QR code |
| `MAX_DURATION_SEC` | `600` (rejects videos longer than 10 min) |
| `RATE_MAX` | `5` new songs per guest per 10 min |
| `RATE_ATTEMPTS` | `15` submits of any kind per guest per 10 min |
| `RATE_GLOBAL` | `40` new songs for the whole party per 10 min |
| `MAX_QUEUED` | `20` songs waiting to download |

## Notes
- Songs already requested, or already in the download folder (matched by the video ID in the file name, `Title [videoId].m4a`), are never downloaded again. Guests just see "The DJ already has this one!".
- The laptop needs internet for downloads (venue WiFi or a phone hotspot).
- YouTube audio is about 128 kbps AAC: fine for a house party.
- Downloading from YouTube is against its Terms of Service. Use this only for a private party.
