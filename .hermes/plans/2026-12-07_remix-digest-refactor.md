# Remix Digest refactor

Decided with the user on 2026-12-07 after a review of `feat/remix-digest`
(about 7,300 lines, ported from a standalone app).

## One job

Find **downloadable SoundCloud remixes** of songs worth playing and rank them in one feed.
The Playlist (1001tracklists) matcher stays as a second way to find downloadable remixes.
Everything else is cut.

## Decisions

| Topic | Decision |
|---|---|
| Standalone app | Dead. Fully absorb it: no compatibility layers, LEDroom conventions only. |
| Tabs | Feed, Playlist and Settings stay. History, Liked songs and Runs are cut. |
| Seed sources | Charts (Apple/Last.fm), Billboard historic, Last.fm similar, genre queries and manual stay. SoundCloud likes and followed uploaders are cut. |
| SoundCloud likes | Cut completely: `ScLike`, `soundcloudProfile`, `LikesService`, `syncAppLikes`, `quotas.artist`. |
| Rating | In-app like/skip plus taste weights (artist/remixer/genre) stay, and are the only source of taste. |
| Feed | **One ranked list** (replaces Rising + Classics) with one score and a sort toggle. |
| Keys | Keep the key filter and FreqBlog lookup. Delete `lib/camelot.ts` and use `set-builder/camelot.ts`, adding anything it is missing. |
| Run trigger | Manual only. A "Run now" button plus budget/status in the feed header. Drop `Run.trigger`. |
| Backend API | Delete the `RemixDigestService` facade. The `digest*` procedures call the services directly. |
| Settings | UI shows genre queries, minPlays, budget and quotas. Everything else becomes code constants. |
| Frontend | Use `trpc.x.queryOptions()` and delete `api.ts`. Tests use `tests/ui/trpc-mock.ts`. Drop `NavContext`. |
| Old data | Start fresh. No import from `remix-digest/digest.db`. |
| Database | Will move into a **shared app DB** (later, see PR 2). |

## PR 1: clean up remix-digest (its own DB for now) — DONE 2026-12-07

Implemented as planned, with these deviations:
- No separate repository class: `DigestDb` (node:sqlite wrapper) is already the single storage
  seam, so PR 2 swaps it there. The schema is one `SCHEMA` block in `digest.db.ts`.
- `status()` lives on `CollectorService` (it owns runs, budget and the SoundCloud client).
- Tuning is the `TUNING` constant; `SettingsService.config()` merges it with the saved settings.
- `hideSongAfterLikes` (2) is kept as tuning and counts in-app likes only.
- The title key parser moved to `lib/title-key.ts` on top of `set-builder/camelot.ts`, which
  gained `shiftKey` and reads API names like "C#-Minor".

Backend:
- Fresh schema: one `CREATE TABLE IF NOT EXISTS` block in a repository class, following the
  `SqliteSetRepository` / `SqliteTimelineRepository` pattern. Delete `migrations.ts`, the
  `_digest_migrations` table and the DownloadJob/GateInfo history. Use a new file name
  (`ledroom-digest.db` in userData) so no old data is picked up.
- Storage goes through one repository, so PR 2 only swaps where it lives.
- Make methods synchronous where they only touch SQLite (better-sqlite3 is synchronous).
- Delete: `remix-digest.service.ts`, `seeds/likes.service.ts`, `ScLike`, `Run.trigger`,
  `ranking.likedSongs()`, `ranking.history()`, `lib/camelot.ts`.
- `ranking.service.ts`: one feed query plus one pure scoring function in `lib/ranking.ts`.
  Use object inputs, not 6 positional arguments.
- `seeds/`: keep chart, historic, similar, genre and manual. Move `songkey.service.ts` out of `seeds/`
  (it looks up keys and creates no seeds).
- Settings schema: only the UI fields. The keyword, host and blocklist lists, durations,
  weightStep, appleCountries, lastfmTags and historicSize become constants.
- tRPC: remove `digestLikedSongs`, `digestHistory`, `digestRuns`, `digestLikesStatus`,
  `digestImportLikes`. Keep `digestStatus` (it feeds the header). Inject the services
  into the controller.

Frontend:
- Tabs: Feed, Playlist and Settings. Delete `HistoryPage`, `LikedSongsPage`, `RunsPage` and `api.ts`.
- Feed header: Run now, budget used/limit, running and failing state (from `RunsPage` and `StatusBanner`).
- One list in `FeedPage` with a sort toggle.
- Settings page: shrink to the four fields above.

Tests: update `tests/unit/remix-digest/*`. Delete `likes.test.ts` and the remix-digest
`camelot.test.ts` (move any cases the set-builder Camelot module did not cover into its test).

## PR 2: shared app DB

Create one LEDroom SQLite file. Move sets (`ledroom-sets.db`), timeline (`ledroom-timeline.db`)
and digest into it, keeping existing set and timeline data (import, then `.bak` the old files).
`user-data-migration.ts` `DATA_MARKERS` must learn the new file name.

## Closed follow-ups

- Score = plays per day since upload × taste multiplier. Delete `TrackStats`, `snapshotRequests`,
  `CollectorService.snapshot()` and `lib/ranking.velocity()`. The requests this frees go to searches.
- Skips and removed songs get an **undo toast** (sonner, already used in the app) for a few seconds
  after the click, and are final once it closes. Undo calls `digestRate(id, "new")` for a skip and
  `digestRestoreSong(key)` for a removed song. Delete `digestRemovedSongs` and
  `RemovedSongsService.list()`, since no list UI is left. Keep `remove()` and `restore()`.
