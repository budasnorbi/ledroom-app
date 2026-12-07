import type {
  PlaylistDto,
  PlaylistMatchDto
} from "@backend/nest/features/remix-digest/digest.schemas";
import { useState } from "react";
import { trpcClient } from "../../../utils/trpc";
import { GroupCard } from "../components/GroupCard";

type Row = PlaylistDto["tracks"][number] & { items: PlaylistMatchDto["items"] };

const BATCH = 5;

export function PlaylistPage() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playlist, setPlaylist] = useState<PlaylistDto | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [offset, setOffset] = useState(0);
  const [matching, setMatching] = useState(false);
  const [budgetExhausted, setBudgetExhausted] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const pl = await trpcClient.digestLoadPlaylist.mutate({ url });
      setPlaylist(pl);
      setRows(pl.tracks.map((t) => ({ ...t, items: [] })));
      setOffset(0);
      setBudgetExhausted(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const findMatches = async () => {
    if (!playlist) return;
    setMatching(true);
    setError(null);
    let next = offset;
    try {
      while (next < playlist.tracks.length) {
        const res = await trpcClient.digestMatchPlaylist.mutate({
          tracks: playlist.tracks,
          offset: next,
          limit: BATCH
        });
        setRows((prev) => {
          const copy = [...prev];
          for (const m of res.matches)
            copy[m.trackIndex] = { ...copy[m.trackIndex], items: m.items };
          return copy;
        });
        next = res.nextOffset;
        setOffset(next);
        if (res.error) {
          setError(
            `${res.error} — track ${next + 1} was not searched; press Continue to retry it.`
          );
          break;
        }
        if (res.budgetExhausted) {
          setBudgetExhausted(true);
          break;
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setMatching(false);
    }
  };

  const done = playlist !== null && offset >= playlist.tracks.length;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Paste a 1001tracklists tracklist URL. Each song is searched on SoundCloud and the closest
        versions above the feed&apos;s minimum play count are grouped under it, closest first. Every
        song costs 1 of the daily SoundCloud requests, so big sets resume where the cap stopped
        them.
      </p>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!loading) void load();
        }}
      >
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://www.1001tracklists.com/tracklist/..."
          className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !url.trim()}
          className="shrink-0 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {loading ? "Loading…" : "Load"}
        </button>
      </form>

      {error && (
        <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {playlist && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2
              className="min-w-0 flex-1 truncate font-semibold text-foreground"
              title={playlist.title}
            >
              {playlist.title}
            </h2>
            <span className="text-xs text-muted-foreground">
              {Math.min(offset, playlist.tracks.length)}/{playlist.tracks.length} checked
            </span>
            <button
              onClick={() => void findMatches()}
              disabled={matching || done}
              className="rounded-lg bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {matching
                ? "Searching…"
                : done
                  ? "Done"
                  : offset > 0 || budgetExhausted
                    ? "Continue"
                    : "Find matches"}
            </button>
          </div>

          {budgetExhausted && !matching && (
            <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
              Daily SoundCloud request cap reached. Come back tomorrow and press Continue — it
              resumes at track {offset + 1}.
            </p>
          )}

          <ol className="space-y-3">
            {rows.map((r, i) => {
              const label = `${i + 1}. ${r.artist} – ${r.title}`;
              return (
                <li key={i}>
                  {r.items.length > 1 ? (
                    <GroupCard group={{ key: String(i), label, items: r.items }} />
                  ) : r.items.length === 1 ? (
                    // GroupCard shows no heading for a single version; keep the tracklist song visible.
                    <div className="space-y-1">
                      <h3 className="truncate px-2 text-sm font-semibold text-foreground">{label}</h3>
                      <GroupCard group={{ key: String(i), label, items: r.items }} />
                    </div>
                  ) : (
                    <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
                      <span className="text-foreground">{label}</span>
                      {i < offset && (
                        <span className="ml-3 text-xs text-muted-foreground">
                          no close match above the play minimum
                        </span>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
