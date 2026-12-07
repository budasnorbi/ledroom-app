import type {
  FeedGroup,
  FeedResponse,
  FeedSort,
  VersionSort,
  Rating
} from "@backend/nest/features/remix-digest/digest.schemas";
import { queryClient, trpc } from "@render/utils/trpc";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CamelotPicker, expandKeys } from "../../set-builder/CamelotPicker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { GroupCard } from "../components/GroupCard";

/** Radix select items can't have an empty value: "" (tracks without a genre) travels as this. */
const NO_GENRE = "__none__";
const ALL_GENRES = "__all__";

const feedFilter = () => trpc.digestFeed.queryFilter();

const without = (groups: FeedGroup[], id: string) =>
  groups
    .map((g) => ({ ...g, items: g.items.filter((t) => t.id !== id) }))
    .filter((g) => g.items.length > 0);

/** Removes a rated track but keeps every group in its place, so the song's next version shows up where it was. */
const dropTrack = (old: FeedResponse, id: string): FeedResponse => {
  const inFeed = old.groups.some((g) => g.items.some((t) => t.id === id));
  const groups = without(old.groups, id);
  return {
    ...old,
    groups,
    tracks: old.tracks - (inFeed ? 1 : 0),
    total: old.total - (old.groups.length - groups.length)
  };
};

/** Drop tracks from every cached feed now, before the server answers. */
async function dropFromFeed(ids: string[]) {
  await queryClient.cancelQueries(feedFilter());
  queryClient.setQueriesData<FeedResponse>(feedFilter(), (old) =>
    old ? ids.reduce(dropTrack, old) : old
  );
}

/** A sort choice remembered in this browser (falls back to the default when storage is unavailable). */
function useSavedSort<T extends string>(key: string, fallback: T, allowed: readonly T[]) {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key) as T | null;
      return v !== null && allowed.includes(v) ? v : fallback;
    } catch {
      return fallback;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private mode: keep it for this visit only */
    }
  }, [key, value]);
  return [value, setValue] as const;
}

function SortSelect<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  label: string;
  options: { value: T; label: string }[];
}) {
  return (
    <Select value={props.value} onValueChange={(v) => props.onChange(v as T)}>
      <SelectTrigger aria-label={props.label} className="w-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {props.options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function FeedPage() {
  // Songs shown: null = the server's page size; "Show more" adds a page.
  const [limit, setLimit] = useState<number | null>(null);
  // Search box: typed text is applied after a short pause, or at once on Enter / the Search button.
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(t);
  }, [input]);
  // Genre filter: null = all genres, "" = tracks without a genre.
  const [genre, setGenre] = useState<string | null>(null);
  // Song order in the feed, and version order inside each song.
  const [order, setOrder] = useSavedSort<FeedSort>("feedSongOrder", "best", ["best", "newest"]);
  const [versions, setVersions] = useSavedSort<VersionSort>("feedVersionSort", "plays", [
    "plays",
    "best",
    "newest"
  ]);
  // Camelot key filter: picked keys, optionally widened to mixable / energy-move keys.
  const [keysOpen, setKeysOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [compatible, setCompatible] = useState(true);
  const [energy, setEnergy] = useState(false);
  const keys = [...expandKeys(picked, compatible, energy)].sort();
  const keysLabel = keys.join(",");
  useEffect(() => setLimit(null), [q, genre, order, keysLabel]);

  const lookupKeys = useMutation(
    trpc.digestLookupFeedKeys.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries(feedFilter())
    })
  );

  const feed = useQuery(
    trpc.digestFeed.queryOptions(
      {
        q,
        genre: genre ?? undefined,
        order,
        versions,
        keys: keys.length ? keys : undefined,
        limit: limit ?? undefined
      },
      { placeholderData: (prev) => prev }
    )
  );
  const size = feed.data?.feedSize ?? 15;

  const refreshAfterRating = (undo: boolean) => {
    // Keep the current order on screen after like/skip (no refetch); the new ranking shows on the next load.
    // Undo needs a refetch to bring the track back.
    void queryClient.invalidateQueries({ ...feedFilter(), refetchType: undo ? "active" : "none" });
    void queryClient.invalidateQueries(trpc.digestStatus.queryFilter());
  };

  const rate = useMutation(
    trpc.digestRate.mutationOptions({
      onMutate: async ({ id, rating }) => {
        const title = feedTitle(feed.data, id); // before the track leaves the cache
        if (rating !== "new") await dropFromFeed([id]);
        return { title };
      },
      onSuccess: (data, { id, rating }, ctx) => {
        if (rating === "new") return;
        const title = ctx?.title ?? "";
        // Enough liked versions: the whole song leaves the feed (whether its group was open or not).
        if (data.hiddenTrackIds.length) void dropFromFeed(data.hiddenTrackIds);
        toast(rating === "like" ? "👍 Liked" : "👎 Skipped", {
          description: data.hiddenTrackIds.length
            ? `${title} · enough liked versions, the song leaves the feed`
            : title,
          action: { label: "Undo", onClick: () => rate.mutate({ id, rating: "new" }) }
        });
      },
      onError: (e) => toast.error(`Rating failed: ${e.message}`),
      onSettled: (_d, _e, { rating }) => refreshAfterRating(rating === "new")
    })
  );

  const restore = useMutation(
    trpc.digestRestoreSong.mutationOptions({
      onError: (e) => toast.error(`Undo failed: ${e.message}`),
      onSettled: () => refreshAfterRating(true)
    })
  );
  const remove = useMutation(
    trpc.digestRemoveSong.mutationOptions({
      onMutate: ({ trackIds }) => dropFromFeed(trackIds),
      onSuccess: (_d, { key, label }) =>
        toast("✕ Removed", {
          description: label,
          action: { label: "Undo", onClick: () => restore.mutate({ key }) }
        }),
      onError: (e) => toast.error(`Remove failed: ${e.message}`),
      onSettled: () => refreshAfterRating(false)
    })
  );

  if (feed.isError)
    return <p className="text-destructive">Could not load feed: {feed.error.message}</p>;
  if (!feed.data) return <p className="text-muted-foreground">Loading…</p>;
  const { groups, total, tracks, genres } = feed.data;

  return (
    <div className="space-y-6">
      <form
        role="search"
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(input.trim());
        }}
      >
        <input
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Search song, artist, remixer, genre…"
          className="min-w-[10rem] flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-ring"
        />
        <Select
          value={genre === null ? ALL_GENRES : genre || NO_GENRE}
          onValueChange={(v) => setGenre(v === ALL_GENRES ? null : v === NO_GENRE ? "" : v)}
        >
          <SelectTrigger
            aria-label="Filter by genre"
            className={`max-w-[14rem] ${genre === null ? "" : "border-primary"}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_GENRES}>All genres</SelectItem>
            {genre !== null && !genres.some((g) => g.key === genre) && (
              <SelectItem value={genre || NO_GENRE}>{genre || "No genre"} (0)</SelectItem>
            )}
            {genres.map((g) => (
              <SelectItem key={g.key} value={g.key || NO_GENRE}>
                {g.label} ({g.count})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <SortSelect
          label="Song order"
          value={order}
          onChange={setOrder}
          options={[
            { value: "best", label: "Songs: Best first" },
            { value: "newest", label: "Songs: Newest remix first" }
          ]}
        />
        <SortSelect
          label="Order of versions inside a song"
          value={versions}
          onChange={setVersions}
          options={[
            { value: "plays", label: "Versions: Most played first" },
            { value: "newest", label: "Versions: Newest first" },
            { value: "best", label: "Versions: Best first" }
          ]}
        />
        <button
          type="button"
          onClick={() => setKeysOpen((o) => !o)}
          aria-expanded={keysOpen}
          title="Filter by key on the Camelot wheel (key in the title, else the original song's key)"
          className={`shrink-0 rounded-lg border px-3 py-2 text-sm ${picked.length ? "border-primary text-primary" : "border-border text-foreground"} bg-card hover:bg-muted`}
        >
          {picked.length
            ? `Key ${picked.join(" ")}${compatible ? " +" : ""}${energy ? " ±" : ""}`
            : "Key"}{" "}
          {keysOpen ? "▲" : "▼"}
        </button>
        <button
          type="submit"
          className="shrink-0 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Search
        </button>
        {(q || genre !== null || picked.length > 0) && (
          <button
            type="button"
            onClick={() => {
              setInput("");
              setQ("");
              setGenre(null);
              setPicked([]);
            }}
            className="shrink-0 rounded-lg bg-muted px-3 py-2 text-sm hover:bg-accent"
          >
            Clear
          </button>
        )}
        {keysOpen && (
          <div className="w-full rounded-lg border border-border bg-card p-2 text-sm">
            <CamelotPicker
              picked={picked}
              onChange={setPicked}
              compatible={compatible}
              onCompatibleChange={setCompatible}
              energy={energy}
              onEnergyChange={setEnergy}
            />
            <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-border pt-2 text-xs text-muted-foreground">
              <button
                type="button"
                disabled={lookupKeys.isPending}
                onClick={() => lookupKeys.mutate()}
                title="Ask FreqBlog for the original key of every song in the feed. No SoundCloud requests."
                className="rounded-lg bg-muted px-3 py-1.5 text-sm text-foreground hover:bg-accent disabled:opacity-50"
              >
                {lookupKeys.isPending ? "Looking up keys…" : "Look up missing keys"}
              </button>
              {lookupKeys.isPending && <span>About 1–20 s per song.</span>}
              {lookupKeys.error && (
                <span className="text-destructive">{lookupKeys.error.message}</span>
              )}
              {lookupKeys.data &&
                !lookupKeys.isPending &&
                (lookupKeys.data.enabled ? (
                  <span>
                    Found {lookupKeys.data.found} of {lookupKeys.data.checked} songs
                    {lookupKeys.data.checked === 0 && " (nothing left to look up)"}.
                  </span>
                ) : (
                  <span className="text-warning">Set FREQBLOG_API_KEY in .env first.</span>
                ))}
            </div>
          </div>
        )}
      </form>
      <section className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {total} songs · {tracks} unrated tracks ·{" "}
          {order === "newest" ? "newest remix first" : "ranked by plays/day and your taste"}
        </p>
        {groups.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {q || genre !== null || keys.length
              ? "No unrated tracks match the search, genre or key filter."
              : "Nothing here yet. Press Run now to search SoundCloud."}
          </p>
        )}
        {groups.map((group) => (
          <GroupCard
            key={group.key}
            group={group}
            onRate={(id: string, rating: Rating) => rate.mutate({ id, rating })}
            onRemove={() =>
              remove.mutate({
                key: group.key,
                label: group.label,
                trackIds: group.items.map((i) => i.id)
              })
            }
          />
        ))}
        {total > groups.length && (
          <button
            className="w-full rounded-lg bg-card py-2 text-sm text-foreground hover:bg-muted"
            onClick={() => setLimit((l) => (l ?? size) + size)}
          >
            Show more ({total - groups.length} songs left)
          </button>
        )}
      </section>
    </div>
  );
}

const feedTitle = (data: FeedResponse | undefined, id: string) =>
  data?.groups.flatMap((g) => g.items).find((t) => t.id === id)?.title ?? "";
