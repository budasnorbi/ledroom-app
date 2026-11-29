[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","Machine") + ";C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin", "Machine")

## Repository layout

- `src/`: LEDroom (Electron + NestJS backend + React frontend): LED Show, Set Builder and Song Requests tabs.
- `rekordbox/`: StemMixer (rekordbox stem faders, proxy `version.dll`) and its deck-state reader `rekordbox/node` (workspace package `rekordbox-reader`, which LEDroom's DJ mode reads). Merged from custom-rekordbox with history; see `rekordbox/AGENTS.md` and run its tools from `rekordbox/`.
- `song-request/`: the party song request server (`song-request`) and its guest page (`song-request/web`, `song-request-web`), run by the Song Requests tab. Merged from request-song with history; see `song-request/README.md`.
