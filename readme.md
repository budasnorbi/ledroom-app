# LEDroom

LED light shows synced to rekordbox. An Electron app for a DJ's laptop: it reads your
rekordbox collection, plans and lights LED strips (WLED) in time with the music, plans
DJ sets, and lets party guests request songs from their phones.

Three tabs (bottom of the window):

- **LED Show**: a show per song, laid out as regions on the song's waveform. Pick a song,
  build its show on the timeline (looks saved in the effect bank go on other regions with
  one key), play it out to your WLED strips. Every show is logged with the music under
  its regions, as training data for a future model of your looks. A show can be saved to a
  `.ledshow` file and loaded by another DJ who has the same song.
- **Set Builder**: build DJ sets from the rekordbox collection with track-by-track
  recommendations (Camelot key, BPM, MIK energy), an energy/BPM curve, a preview player,
  and an XML export that brings the sets back into rekordbox.
- **Song Requests**: a guest page behind a QR code. Guests paste a YouTube / Spotify /
  Apple Music / SoundCloud link; LEDroom downloads the audio into a folder that StemMixer
  imports into rekordbox.

**DJ mode** (top bar) drives the lights from the rekordbox decks themselves instead of the
in-app player: it follows both decks (fader, EQ, stems, Color FX, position) through the
StemMixer reader, so deck 2's show mixes over deck 1's on the same LEDs. Songs without a
show get a generic look in their own colors that follows rekordbox's phrases. When the music
stops the last look stays, frozen; Home Assistant gets its strips back once DJ mode is off.

## Requirements

- **Node 22** (`.nvmrc`) and **pnpm** (workspace repo).
- **rekordbox 7.2.20**, this version only, installed for this user: the app opens its
  `master.db` (SQLCipher) read-only. `rekordbox/README.md` covers StemMixer, the
  `version.dll` proxy that adds per-stem faders and exposes deck state to LEDroom
  (required for DJ mode and for library picks in Song Requests). LEDroom warns at the top
  of its window when 7.2.20 is not installed or another version is open (Windows).
- **WLED** on ESP32 strips, ideally with LEDroom's own firmware (the `festival_fx` usermod
  and a UDP state stream; standard WLED also works over HTTP/WebSocket with less
  precision). It ships with the app: Settings > Dependencies > Open firmware folder. How to
  put it on a controller: `firmware/README.md`.
- Song Requests needs `yt-dlp` and `ffmpeg` on PATH; Tailscale is optional (public
  guest page over mobile data through Tailscale Funnel).
- **Laptop** for playing shows with rekordbox open beside it: Windows 10/11 64-bit, 4 cores,
  8 GB of memory (16 GB is better: rekordbox and LEDroom took about 2.6 GB together). This is
  an estimate: LEDroom stayed at 55-60 fps on one core of a Ryzen 9 with rekordbox open but
  not playing; no slow laptop or old graphics chip has been tried. Making new shows
  (`tools/show-gen`) is much heavier: do it beforehand, on a PC with a good graphics card.

## Setup

```
pnpm install
copy .env.sample .env   # then fill in at least the rekordbox DB decrypt key
pnpm dev                # electron-vite dev with reload
```

One `.env` serves the whole repo (LEDroom and StemMixer's tools; song request settings live in
the app's Song Requests tab);
`.env.sample` documents every key. Never commit it. The rekordbox decrypt key
(`MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY`) is the one required setting for the library.

On Windows, native modules (sqlcipher, the deck reader addon) build with MSVC; if
`pnpm install` can't find MSBuild, add it to the machine PATH once:

```powershell
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","Machine") + ";C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin", "Machine")
```

## Commands

| Command                                        | What it does                                                                                                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                     | dev app with hot reload                                                                                                                               |
| `pnpm build`                                   | web guest page + typecheck + app bundles (`out/`)                                                                                                     |
| `pnpm build:win` / `build:mac` / `build:linux` | installers via electron-builder                                                                                                                       |
| `pnpm release:win`                             | builds the Windows installer and publishes it as a GitHub release (see Releases)                                                                      |
| `pnpm firmware`                                | builds the strip firmware into `firmware/dist/` (needs git and PlatformIO)                                                                            |
| `pnpm test`                                    | vitest: `tests/unit`, `tests/ui` (jsdom), `tests/integration`                                                                                         |
| `pnpm test:watch`                              | vitest watch mode                                                                                                                                     |
| `pnpm test:live`                               | vitest against real strips: `tests/live`                                                                                                              |
| `pnpm typecheck`                               | node + web tsconfigs                                                                                                                                  |
| `pnpm lint` / `pnpm format`                    | eslint / prettier                                                                                                                                     |
| `pnpm exec playwright test`                    | e2e: the built app (`pnpm exec electron-vite build` first) driven through Electron against a fake WLED device; needs this machine's rekordbox library |

Tests cover a lot of the hard parts (WLED timing, region editing, firmware parity
between the app's effect tables and `firmware/WLED`, set builder scoring, request
matching). Run `pnpm test` after changes.

## Releases (for friends)

- Bump `version` in `package.json`, then run `pnpm release:win` with `GH_TOKEN` set to
  a token that may write releases. It builds StemMixer (`rekordbox/src/build.bat`, needs
  MSVC), the app and the installer, and publishes them as a release of this repo.
- Installed Windows apps update themselves from those releases: downloaded in the
  background, installed on quit. The repo is private, so the build carries
  `MAIN_VITE_UPDATE_TOKEN` from `.env`. Anyone with the installer can read that token:
  make it a fine-grained token for this repo only, Contents: Read-only, with an expiry,
  and build a new release before it expires. Without it the app doesn't check.
- macOS: `pnpm build:mac` on a Mac with rekordbox (it builds StemMixer first) gives a
  dmg to send yourself; unsigned apps can't update themselves.
- The apps are unsigned. Windows: SmartScreen "More info > Run anyway". macOS:
  right-click the app > Open the first time.
- Each install carries a StemMixer folder (Settings > Dependencies > Open StemMixer
  folder): Windows "Install StemMixer.cmd" (asks for admin rights for Program Files),
  macOS `sh mac/install.sh` in Terminal (needs Apple's command line tools).

## Plugins

Features not every DJ needs, each with its own switch in Settings > Plugins: off on a new
install, on where LEDroom was already in use. They are part of the app; LEDroom loads no
plugins from elsewhere.

| Plugin         | What it does                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Show generator | a show for every newly analysed song and every library song a guest asks for; only from the project folder (`tools/show-gen`) |
| Show feedback  | `M` marks moments that feel off, versions of each part to pick from, with a note on each                                      |
| Show log       | keeps finished shows as training data                                                                                         |
| WAV to FLAC    | converts WAV songs, keeping their rekordbox entry                                                                             |
| Navidrome sync | mirrors the DJ sets as playlists on a Navidrome server                                                                        |
| Set phases     | songs in the rekordbox playlists Warmup, Building, Peak and Hard                                                              |

To add one: list it in `src/backend/nest/features/plugins/plugins.ts`, put its UI in
`src/frontend/plugins/` and name its place in the `VIEWS` there; backend work it does by
itself asks `pluginEnabled()` first.

## Architecture

- **Electron main** (`src/backend/index.ts`): window, `audio:`/`image:` protocols for
  local playback and covers, file drag-out to rekordbox, and it boots the backend
  in-process.
- **NestJS backend** (`src/backend/nest/`): feature services wired through
  `app.module.ts`, reached from the UI over **tRPC** bridged onto Electron IPC
  (`trpc-bridge.ts`, `features/trpc/`). The song request server is the only
  one guests can reach; in development `dev-control.ts` also listens, on 127.0.0.1 only.
  - `features/led/`: the show engine. A main-process transport clock ticks a 10 ms
    region scheduler; commands go to devices over a persistent WLED WebSocket, or over
    UDP binary frames (25 ms cadence) to devices with the custom firmware. Discovery via
    mDNS + a /24 sweep tracks devices by MAC; a UDP ping measures each device's delay so
    light changes land on the beat (plus a per-device ms offset for long runs).
  - `features/rekordbox-db/`: opens `master.db` with the decrypt key (Windows
    `%APPDATA%\Pioneer\rekordbox`, macOS `~/Library/Pioneer/rekordbox`), cached and
    refreshed on demand.
  - `features/set-builder/`: sets in SQLite, recommendation scoring, rekordbox XML export.
  - `features/song-request/`: the guest server and its rekordbox/catalog glue
    (see `song-request/README.md`).
- **React frontend** (`src/frontend/`): Zustand stores, TanStack Query over tRPC,
  Tailwind, wavesurfer.js timeline, Konva stage editor.
- App state lives in Electron's user data folder (SQLite + JSON settings); an installed
  app reads `.env` and data from there, during development from the repo.
- Shows, strips, settings and DJ sets are backed up to `backups/` in that folder, at start and
  every hour they changed; Settings > Backups puts one back.

## Repository layout

- `src/`: LEDroom (Electron + NestJS backend + React frontend): LED Show, Set Builder and Song Requests tabs.
- `rekordbox/`: StemMixer (rekordbox stem faders, proxy `version.dll`) and its deck-state reader `rekordbox/node` (workspace package `rekordbox-reader`, which LEDroom's DJ mode reads). Merged from custom-rekordbox with history; see `rekordbox/README.md`, `rekordbox/AGENTS.md` and run its tools from `rekordbox/`.
- `song-request/`: the party song request server (`song-request`) and its guest page (`song-request/web`, `song-request-web`), run by the Song Requests tab. Merged from request-song with history; see `song-request/README.md`.
- `firmware/`: the strip firmware as it ships: `ledroom.patch` on top of official WLED, built by `build.mjs` (`pnpm firmware`, needs PlatformIO; the installer builds run it).
- `firmware/WLED/`: where the firmware is developed: a local clone of a WLED fork with the `festival_fx` usermod (custom "Fest" effects and the UDP stream). Gitignored, its own repo; `tests/unit/firmware-parity.test.ts` keeps the app's effect tables in sync with it.
- `hardware/tube-and-box/`: the LED tube and box: hardware plan and 3D model source files (copies, see its README).
- `tools/`: the show generator (`tools/show-gen`, see its README) and helper scripts (icon build).
- `tests/`: `unit/`, `ui/`, `integration/` (vitest) and `e2e/` (Playwright, with a fake WLED device that records what the app would send to the strips).
