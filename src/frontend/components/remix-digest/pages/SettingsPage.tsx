import {
  HARD_DAILY_CAP,
  settingsSchema,
  type Settings
} from "@backend/nest/features/remix-digest/digest.schemas";
import { queryClient, trpc } from "@render/utils/trpc";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { NumberField } from "../../ui/number-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { fmtDate } from "../format";

const input = "w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm";
const btn = "rounded-lg bg-muted px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50";

const QUOTAS: { key: keyof Settings["quotas"]; label: string }[] = [
  { key: "chart", label: "Charts" },
  { key: "liked", label: "Liked + similar + manual" },
  { key: "historic", label: "Historic hits" },
  { key: "genre", label: "Genre queries" }
];

const ALL_SOURCES = "__all__";
const SOURCES = ["apple", "lastfm", "billboard", "liked", "similar", "manual", "genre"];

function SettingsForm() {
  const { data } = useQuery(trpc.digestSettings.queryOptions());
  const [draft, setDraft] = useState<Settings | null>(null);
  const [genres, setGenres] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setDraft(data);
    setGenres(data.genreQueries.join("\n"));
  }, [data]);

  const save = useMutation(
    trpc.digestSaveSettings.mutationOptions({
      onSuccess: (s) => {
        queryClient.setQueryData(trpc.digestSettings.queryKey(), s);
        void queryClient.invalidateQueries(trpc.digestFeed.queryFilter());
        void queryClient.invalidateQueries(trpc.digestSeeds.queryFilter());
        void queryClient.invalidateQueries(trpc.digestStatus.queryFilter());
        setMsg("Saved.");
      },
      onError: (e) => setMsg(e.message)
    })
  );

  if (!draft) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const genreQueries = genres
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
    const parsed = settingsSchema.safeParse({ ...draft, genreQueries });
    if (!parsed.success) {
      setMsg(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      return;
    }
    save.mutate(parsed.data);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex flex-wrap gap-6">
        <label className="space-y-1 text-sm text-muted-foreground">
          <div>Minimum plays</div>
          <NumberField
            aria-label="Minimum plays"
            value={draft.minPlays}
            onChange={(minPlays) => setDraft({ ...draft, minPlays })}
            min={0}
            step={1000}
            inputClassName="w-20"
          />
        </label>
        <label className="space-y-1 text-sm text-muted-foreground">
          <div>SoundCloud requests a day</div>
          <NumberField
            aria-label="SoundCloud requests a day"
            value={draft.dailyBudget}
            onChange={(dailyBudget) => setDraft({ ...draft, dailyBudget })}
            min={1}
            max={HARD_DAILY_CAP}
            inputClassName="w-14"
          />
        </label>
      </div>
      <div>
        <div className="mb-1 text-sm text-muted-foreground">Searches per run, per seed bucket</div>
        <div className="flex flex-wrap gap-6">
          {QUOTAS.map((q) => (
            <label key={q.key} className="space-y-1 text-sm text-muted-foreground">
              <div>{q.label}</div>
              <NumberField
                aria-label={`${q.label} searches per run`}
                value={draft.quotas[q.key]}
                onChange={(v) => setDraft({ ...draft, quotas: { ...draft.quotas, [q.key]: v } })}
                min={0}
                max={HARD_DAILY_CAP}
                inputClassName="w-14"
              />
            </label>
          ))}
        </div>
      </div>
      <label className="block max-w-md text-sm text-muted-foreground">
        Genre queries, one per line (searched with the &ldquo;last month&rdquo; filter)
        <textarea
          rows={6}
          className={`${input} font-mono`}
          value={genres}
          onChange={(e) => setGenres(e.target.value)}
        />
      </label>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          className={`${btn} bg-primary text-primary-foreground hover:bg-primary/90`}
          disabled={save.isPending}
        >
          Save settings
        </button>
        {msg && <span className="text-sm text-muted-foreground">{msg}</span>}
      </div>
    </form>
  );
}

/** Where seeds come from: chart and Billboard refresh, API keys, library counts. */
function Sources() {
  const status = useQuery(trpc.digestStatus.queryOptions(undefined, { refetchInterval: 5_000 }));
  const refresh = () => {
    void queryClient.invalidateQueries(trpc.digestStatus.queryFilter());
    void queryClient.invalidateQueries(trpc.digestSeeds.queryFilter());
  };
  const charts = useMutation(trpc.digestRefreshCharts.mutationOptions({ onSettled: refresh }));
  const historic = useMutation(trpc.digestBuildHistoric.mutationOptions({ onSettled: refresh }));
  const s = status.data;
  const error = charts.error ?? historic.error;

  return (
    <div className="space-y-3 text-sm">
      {s && (
        <div className="space-y-1 text-muted-foreground">
          <div>
            {s.counts.seeds} seeds · {s.counts.tracks} tracks · {s.counts.unrated} unrated ·{" "}
            {s.counts.visible} above the play minimum
          </div>
          <div>
            Charts refreshed {fmtDate(s.chartsRefreshedAt)} · Historic list{" "}
            {s.historic.running
              ? `building: ${s.historic.phase}${s.historic.total ? ` ${s.historic.done}/${s.historic.total}` : ""}`
              : s.historic.builtAt
                ? `built ${fmtDate(s.historic.builtAt)}`
                : "not built"}
            {s.historic.error && <span className="text-destructive"> ({s.historic.error})</span>}
          </div>
          <div className="text-muted-foreground">
            client_id: {s.clientIdSource} · Last.fm: {s.lastfmEnabled ? "on" : "off (no key)"}
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={charts.isPending} onClick={() => charts.mutate()}>
          {charts.isPending ? "Refreshing charts…" : "Refresh charts"}
        </button>
        <button className={btn} disabled={s?.historic.running} onClick={() => historic.mutate()}>
          Rebuild historic list
        </button>
      </div>
      {error && <p className="text-destructive">{error.message}</p>}
    </div>
  );
}

function Seeds() {
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [artist, setArtist] = useState("");
  const [title, setTitle] = useState("");
  const seeds = useQuery(
    trpc.digestSeeds.queryOptions({ q: q || undefined, source: source || undefined })
  );
  const invalidate = () => void queryClient.invalidateQueries(trpc.digestSeeds.queryFilter());
  const add = useMutation(
    trpc.digestAddSeed.mutationOptions({
      onSuccess: () => {
        setArtist("");
        setTitle("");
        invalidate();
      }
    })
  );
  const del = useMutation(trpc.digestRemoveSeed.mutationOptions({ onSuccess: invalidate }));

  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (artist && title) add.mutate({ artist, title });
        }}
      >
        <input
          className={`${input} max-w-48`}
          placeholder="Artist"
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
        />
        <input
          className={`${input} max-w-64`}
          placeholder="Song title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <button className={btn} disabled={!artist || !title || add.isPending}>
          Add song seed
        </button>
      </form>
      {add.error && <p className="text-sm text-destructive">{add.error.message}</p>}
      <div className="flex flex-wrap gap-2">
        <input
          className={`${input} max-w-64`}
          placeholder="Search seeds"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Select
          value={source || ALL_SOURCES}
          onValueChange={(v) => setSource(v === ALL_SOURCES ? "" : v)}
        >
          <SelectTrigger aria-label="Seed source" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SOURCES}>All sources</SelectItem>
            {SOURCES.map((s) => (
              <SelectItem key={s} value={s}>
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 pr-3">Seed</th>
              <th className="pr-3">Source</th>
              <th className="pr-3">Prio</th>
              <th className="pr-3">Next search</th>
              <th className="pr-3">Found</th>
              <th className="pr-3">👍/👎</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {seeds.data?.map((s) => (
              <tr key={s.id} className="border-t border-border">
                <td className="py-1 pr-3">{s.query}</td>
                <td className="pr-3 text-muted-foreground">{s.source}</td>
                <td className="pr-3 text-muted-foreground">{s.priority}</td>
                <td className="pr-3 whitespace-nowrap text-muted-foreground">{fmtDate(s.nextSearchAt)}</td>
                <td className="pr-3 text-muted-foreground">
                  {s.hitCount}
                  {s.emptyStreak > 0 && (
                    <span className="text-warning"> ({s.emptyStreak}× empty)</span>
                  )}
                </td>
                <td className="pr-3 text-muted-foreground">
                  {s.likes}/{s.skips}
                </td>
                <td>
                  <button
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => del.mutate({ id: s.id })}
                    title="Remove seed"
                    aria-label={`Remove seed ${s.query}`}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">Showing up to 200 active seeds.</p>
    </div>
  );
}

function Weights() {
  const weights = useQuery(trpc.digestWeights.queryOptions());
  const reset = useMutation(
    trpc.digestResetWeights.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries(trpc.digestWeights.queryFilter());
        void queryClient.invalidateQueries(trpc.digestFeed.queryFilter());
      }
    })
  );
  const [confirm, setConfirm] = useState(false);

  return (
    <div className="space-y-2">
      {weights.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No taste weights yet. Like or skip tracks in the feed.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {weights.data?.map((w) => (
          <span
            key={`${w.kind}:${w.key}`}
            className={`rounded-full px-2.5 py-1 text-xs ${w.weight > 0 ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive"}`}
          >
            {w.kind}: {w.label} {w.weight > 0 ? "+" : ""}
            {w.weight}
          </span>
        ))}
      </div>
      {!!weights.data?.length &&
        (confirm ? (
          <div className="flex items-center gap-2 text-sm">
            Reset all taste weights?
            <button
              className={`${btn} bg-destructive text-white hover:bg-destructive/90`}
              onClick={() => {
                reset.mutate();
                setConfirm(false);
              }}
            >
              Yes, reset
            </button>
            <button className={btn} onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button className={btn} onClick={() => setConfirm(true)}>
            Reset weights
          </button>
        ))}
    </div>
  );
}

export function SettingsPage() {
  return (
    <div className="space-y-10">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Search & budget</h2>
        <SettingsForm />
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Seed sources</h2>
        <Sources />
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Taste weights</h2>
        <Weights />
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Seeds</h2>
        <Seeds />
      </section>
    </div>
  );
}
