import type { FollowingResponseDto } from "@backend/nest/features/remix-digest/digest.schemas";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { queryClient, trpc } from "../../../utils/trpc";
import { GroupCard } from "../components/GroupCard";

// The last load survives tab switches; loading again costs SoundCloud requests.
let lastLoad: FollowingResponseDto | null = null;

const note = "rounded-lg border px-3 py-2 text-sm";

/** Remixes posted or reposted by the people you follow on SoundCloud, minus your likes and reposts. */
export function FollowingPage() {
  const [data, setData] = useState(lastLoad);
  const load = useMutation(
    trpc.digestFollowing.mutationOptions({
      onSuccess: (d) => {
        lastLoad = d;
        setData(d);
      },
      onSettled: () => void queryClient.invalidateQueries(trpc.digestStatus.queryFilter())
    })
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          Remixes the people you follow posted or reposted in the last 7 days, with the feed&apos;s
          filters. Tracks you liked or reposted on SoundCloud are left out. About 16 SoundCloud
          requests per load.
        </p>
        <button
          onClick={() => load.mutate()}
          disabled={load.isPending}
          className="shrink-0 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {load.isPending ? "Loading…" : data ? "Refresh" : "Load"}
        </button>
      </div>

      {load.error && (
        <p className={`${note} border-destructive/40 bg-destructive/10 text-destructive`}>
          {load.error.message}
        </p>
      )}

      {data && !data.enabled && (
        <p className={`${note} border-warning/40 bg-warning/10 text-warning`}>
          Set SC_OAUTH_TOKEN in .env first (see .env.sample), then press Load again.
        </p>
      )}

      {data?.enabled && (
        <>
          {[
            ...data.warnings,
            ...(data.budgetExhausted ? ["Daily SoundCloud request cap reached."] : [])
          ].map((w) => (
            <p key={w} className={`${note} border-warning/40 bg-warning/10 text-warning`}>
              {w}
            </p>
          ))}
          <p className="text-xs text-muted-foreground">
            {data.groups.length} songs from {data.scanned} posts
            {data.oldestPost && ` since ${new Date(data.oldestPost).toLocaleString()}`} ·{" "}
            {data.hiddenOwn} already liked, reposted or yours
          </p>
          <div className="space-y-3">
            {data.groups.map((g) => (
              <GroupCard key={g.key} group={g} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
