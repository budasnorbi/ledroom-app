import { queryClient, trpc } from "@render/utils/trpc";
import { useMutation, useQuery } from "@tanstack/react-query";
import { fmtDate } from "../format";

const statusOptions = () => trpc.digestStatus.queryOptions(undefined, { refetchInterval: 5_000 });

/** Feed header: Run now, today's SoundCloud budget and the last run. */
export function RunControls() {
  const { data: s } = useQuery(statusOptions());
  const runNow = useMutation(
    trpc.digestRunNow.mutationOptions({
      onSettled: () => void queryClient.invalidateQueries(trpc.digestStatus.queryFilter())
    })
  );
  const running = !!s?.running || runNow.isPending;
  return (
    <div className="flex items-center gap-3 text-sm">
      {s && (
        <span className="text-muted-foreground" title="SoundCloud requests used today">
          {s.budget.used}/{s.budget.limit} requests
          {s.lastRun && !running && (
            <span className="text-muted-foreground">
              {" "}
              · last run {fmtDate(s.lastRun.finishedAt)}, {s.lastRun.tracksAdded} new
            </span>
          )}
        </span>
      )}
      <button
        className="rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        disabled={running}
        onClick={() => runNow.mutate()}
        title="Search SoundCloud with what is left of today's request budget"
      >
        {running ? "Running…" : "Run now"}
      </button>
      {runNow.error && <span className="text-destructive">{runNow.error.message}</span>}
    </div>
  );
}

export function StatusBanner() {
  const { data } = useQuery(statusOptions());
  const clear = useMutation(
    trpc.digestClearBackoff.mutationOptions({
      onSettled: () => void queryClient.invalidateQueries(trpc.digestStatus.queryFilter())
    })
  );
  if (!data) return null;
  return (
    <div className="mb-4 space-y-2">
      {data.failing && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <strong>
            Last {data.failing.count > 1 ? `${data.failing.count} runs` : "run"} failed
          </strong>{" "}
          ({fmtDate(data.failing.at)}): {data.failing.error ?? "unknown error"}
        </div>
      )}
      {data.backoffUntil && (
        <div className="flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning">
          <span className="flex-1">
            Paused until {fmtDate(data.backoffUntil)} after a SoundCloud error.
          </span>
          <button
            className="rounded-lg bg-warning/20 px-3 py-1 hover:bg-warning/25"
            onClick={() => clear.mutate()}
          >
            Clear pause
          </button>
        </div>
      )}
    </div>
  );
}
