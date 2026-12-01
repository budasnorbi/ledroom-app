# Request playlist: LEDroom controls a rekordbox playlist through StemMixer

Written 2026-12-01 on Windows. Goal: every party song request (LEDroom's
`song-request` feature) lands in **one rekordbox playlist** while rekordbox is
running, with rekordbox itself doing every write. master.db is never written
from outside the process: StemMixer receives commands and calls rekordbox's own
functions on its message thread, so the browser, the in-memory model and the
sync columns (`rb_local_usn`, `rb_data_status`, `UUID`, ...) stay consistent.

## Context for a fresh session (read first)

- Read `AGENTS.md` (Evidence rules, Patching rules, Git) and this plan only.
- The user plays live on the **MacBook** and preps on Windows: both ports get the
  feature. Windows tasks run here; Mac tasks (marked MAC) need a session on the
  MacBook (see the 2026-11-29 macOS parity plan for the Mac rules).
- LEDroom side is done (ledroom-app `src/backend/nest/features/song-request/
  rekordbox-playlist.ts`): it connects to `\\.\pipe\StemMixerRequests` (Windows) or
  `~/Library/Application Support/StemMixer/requests.sock` (Mac), sends one UTF-8
  line per command and reads one reply line. Each request's file is sent once it
  exists: a library pick's own file at once, a download when it has finished.
- Protocol (keep it stable, LEDroom depends on it):

  | Command | Reply |
  |---|---|
  | `PING` | `OK StemMixer <table version>` |
  | `ADD <playlist>\t<file path>` | `OK <playlist id> <import result>` / `OK <playlist id> already` / `ERR <reason>` |
  | `CREATE <name>` (task P2) | `OK <playlist id>` (existing one with that name: its id) |
  | `REMOVE <playlist>\t<file path>` (task P3) | `OK` / `ERR <reason>` |
  | `ORDER <playlist>\t<path 1>\t<path 2>...` (task P4) | `OK` / `ERR <reason>` (paths not in the playlist are skipped) |

  LEDroom's matching client code for P2-P4 (`CREATE` per night "<party> <date>",
  `REMOVE` on hide, `ORDER` by key fit then votes, same rules as the Spotify
  playlist in `spotify-requests.ts` `playlistOrder()`) is written when the
  command exists here; until then LEDroom uses one fixed playlist the DJ made.

## Done (2026-12-01, Windows, not live-tested)

- [x] W1 `src/stemmixer.cpp` section "request playlist (command pipe)":
  `[Requests] Pipe=1` (default) starts `RequestPipeThread` on
  `\\.\pipe\StemMixerRequests` (duplex, byte mode, `PIPE_REJECT_REMOTE_CLIENTS`,
  one client at a time). `ADD` posts a `RequestJob` (shared_ptr, outlives a 60 s
  timeout) to the main window as `StemMixerRequest`; `OwnerProc` runs
  `RunAddToPlaylist` on the message thread: file exists + audio extension,
  `LibraryProtected()`, `PlaylistIdByName()`, then `CallImport([path], id)` - the
  same importer call the watch folders use. No new offsets. Builds clean at /W4.
  `StemMixer.ini` documents `[Requests] Pipe`.

- [x] L1 (2026-12-01, 7.2.20, `work/live/request-20261201-123620.txt`): 19/19
  PASS. A collection track with 6 hot cues joined "Party Requests" through the
  importer with no second collection entry and its cues kept, so **P1 is not
  needed**. Found and fixed on the way:
  - Playlist IDs are unsigned 32-bit (3011791867); `QueryFirstInt` used
    `juce::String::getIntValue`, which saturates at 2147483647, so the import went to
    a playlist that does not exist (this also broke `[Import] Playlist` of the watch
    folders for such IDs). Now parsed from the juce::String's UTF-8 text (64-bit) and
    passed as `uint32_t`: 7.2.20 `0x1fbf917: mov dword ptr [rax - 0x44], r8d` keeps
    the playlist ID as a dword. `kRvaStringToInt` is no longer called.
  - Importing a track that is already in the target playlist opens rekordbox's modal
    "There are duplicates being added to the playlist - Add / Skip", which blocks the
    message thread (every later command times out, WM_CLOSE does nothing). `ADD` now
    checks `djmdSongPlaylist` first and answers `OK <id> already` without importing.

## Tasks

- [x] L1 LIVE (Windows), kept for reference: install (`tools\live.ps1 deploy`), start rekordbox,
  create a normal playlist "Party Requests", then run
  `py tools/request_check.py --playlist "Party Requests"` (automated: pipe +
  read-only master.db + log; `--protocol-only` touches nothing; exit 0 = green).
  It covers:
  1. `PING` answers `OK StemMixer 7.2.20`.
  2. `ADD Party Requests\t<new mp3 not in the collection>`: the track appears in
     the collection and in the playlist **without a restart**, analysis runs.
  3. `ADD` of a file **already in the collection** (with hot cues): it appears in
     the playlist and keeps its cues, no duplicate collection entry. This is the
     open question of phase 1: if rekordbox skips existing tracks entirely (not
     added to the playlist), record it here and do P1 before LEDroom relies on it.
  4. `ADD` with an unknown playlist -> `ERR playlist not found`; with Library
     Protection on -> `ERR library protection is on`.
  5. Log has `requests: pipe ... ready` and one `requests: added ...` line per ADD,
     no `unexpected`/`failed`.
- [x] P1 not needed (L1.3 passed). Notes kept in case a later build changes it:
  add an existing collection track to a playlist.
  Leads in 7.2.20 (`work/playlist-re/sql_7220.txt`, from `find_sql.py`): the DB
  layer's `insert into djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo, UUID,
  rb_data_status, ...)` is used only by `0x21c86d0`; `select max(TrackNo) as
  maxTrackNo from djmdSongPlaylist` by `0x21c24a0`. Do **not** call the DB layer
  directly: find its caller that also updates the browser model (the code that
  runs for "drag a collection track onto a playlist" / context menu "Add to
  Playlist"; follow `call_refs(0x21c86d0)` upwards until a function that also
  notifies the UI or is reached from a menu/drag handler), pin it with evidence
  (two clues), add `kRva...` to both tables (7.2.19 via `sigport.py`), and make
  `ADD` call it with the content ID (`select ID from djmdContent where
  FolderPath = '...' and rb_local_deleted = 0`) when the file is already in the
  collection.
- [ ] P2 `CREATE <name>`: rekordbox's "Create Playlist" (root level, normal
  playlist). Leads: `select max(Seq) as maxSeq from djmdPlaylist where
  rb_local_deleted = 0` is used by `0x21e1050` and `0x240dde0`; `select Name from
  djmdPlaylist` by `0x240dde0` (likely the unique-name helper of the create
  dialog). Again find the controller-level function (the one the browser's "+" /
  context menu calls), not the DB insert. Reply with the new ID; an existing
  playlist with that name answers its ID (no second playlist).
- [ ] P3 `REMOVE <playlist>\t<path>`: rekordbox's "Remove from Playlist" for one
  track. Leads: `0x21dbb40` holds `update djmdSongPlaylist set rb_local_deleted = 1,
  rb_data_status = ...` and `delete from djmdSongPlaylist where rb_data_status = 0
  and rb_local_synced = 0 and ContentID = %lu` - that one is keyed by ContentID
  only (removing a track from **every** playlist / collection delete?), so check
  what calls it before using anything near it. Find the per-playlist removal
  behind the browser's Delete key in a playlist view.
- [ ] P4 `ORDER <playlist>\t<paths...>`: rekordbox's track reorder inside a
  playlist (drag within the list). Lead: `0x21ae5c0` builds `update
  djmdSongPlaylist set ...` (probably `TrackNo`). Find the controller call for a
  drag-reorder and use it per moved track; the playlist view must refresh.
- [ ] L2 LIVE (Windows): P1-P4 each tried in a running rekordbox with the
  playlist open in the browser: the view updates on its own, nothing is lost
  after a rekordbox restart, rekordbox's cloud sync (if on) shows no conflict.
- [ ] M1 MAC: port the channel to `mac/stemmixer.mm`: Unix socket
  `requests.sock` next to the ini (like `midi.sock`, mode 0600), same protocol,
  commands run on the main thread (`dispatch_sync(dispatch_get_main_queue())`
  or the existing main-thread hop of the watch folders). `ADD` uses the Mac watch
  folders' import call. Build with `sh tools/live.sh cycle`.
- [ ] M2 MAC: P1-P4 on the Mac binary by symbol (`tools/rbmac.py sym
  'Playlist'`, `dis`), evidence as `<symbol>+0x<off>: <insn>`. The Windows RVAs
  only point at what to look for.
- [ ] M3 MAC LIVE: L1 + L2 on the MacBook with the StemMixer copy; leave it
  installed and working.
- [ ] D1 Docs: README (user-facing: what the request playlist does, `[Requests]`),
  AGENTS.md (thread rule: request commands run on the message thread like the
  watch folders; protocol table), ledroom-app `song-request/README.md`.

## Notes

- Do not set the LEDroom download folder as a watch folder with the same
  `[Import] Playlist`: both paths would add the downloads (rekordbox skips the
  second collection import, but the playlist may get the track twice).
- rekordbox replaces its main window a few seconds after start (AGENTS.md
  Gotchas): a command posted to the old window is lost; `RunRequestLine` then
  times out after 60 s and LEDroom retries the file on its next attempt.
