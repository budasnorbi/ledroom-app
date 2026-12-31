import type { NasSyncStatus } from "@backend/nest/features/nas-sync/nas-sync.service";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FC, useState } from "react";
import { queryClient, trpc } from "../utils/trpc";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Segmented } from "./ui/segmented";

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function stateText({ state, waiting, syncedAt, conflicts }: NasSyncStatus): string {
  const left = waiting ? ` ${waiting} ${waiting === 1 ? "change" : "changes"} to send.` : "";
  if (state === "paused") return `Paused while music plays or DJ mode is on.${left}`;
  if (state === "syncing") return `Syncing…${left}`;
  if (state === "error") return `Tried again every half minute.${left}`;
  if (conflicts.length)
    return `Changed on two computers, waiting for you to pick a version: ${conflicts.length} ${conflicts.length === 1 ? "show" : "shows"}.`;
  return syncedAt
    ? `In step with the NAS, last checked ${when(syncedAt)}.${left}`
    : `Waiting.${left}`;
}

const ROLES = [
  { value: "off", label: "Not synced" },
  { value: "lead", label: "This one leads" },
  { value: "follow", label: "Follows the NAS" },
  { value: "both", label: "Both ways" }
] as const;

function libraryText({
  role,
  waiting,
  at,
  source,
  missing,
  doubles
}: NonNullable<NasSyncStatus["rekordbox"]>) {
  const last = at
    ? role === "lead"
      ? `Last sent ${when(at)}.`
      : role === "both"
        ? `Same as what ${source} sent ${when(at)}.`
        : `Has the library ${source} sent ${when(at)}.`
    : role === "lead"
      ? "Not sent yet."
      : "Nothing taken yet.";
  return [
    last,
    waiting && "Waiting for rekordbox to close.",
    doubles > 0 &&
      `${doubles} ${doubles === 1 ? "song is" : "songs are"} in both libraries as separate entries: each computer keeps its own.`,
    missing > 0 && `${missing} ${missing === 1 ? "song file is" : "song files are"} not here yet.`
  ]
    .filter(Boolean)
    .join(" ");
}

/** What this computer does with its rekordbox library. */
const RekordboxShare: FC<{ rekordbox: NasSyncStatus["rekordbox"]; onChange: () => void }> = ({
  rekordbox,
  onChange
}) => {
  const change = useMutation(trpc.nasSyncRekordbox.mutationOptions({ onSettled: onChange }));
  const problem = change.error?.message ?? rekordbox?.error;
  return (
    <div className="flex flex-col gap-1.5">
      <span>rekordbox library</span>
      <Segmented<(typeof ROLES)[number]["value"]>
        aria-label="rekordbox library"
        value={rekordbox?.role ?? "off"}
        onChange={(role) => change.mutate({ role: role === "off" ? null : role })}
        options={[...ROLES]}
      />
      <span className="text-muted-foreground">
        {rekordbox
          ? libraryText(rekordbox)
          : "One computer leads: its songs, beat grids, cues, tags and playlists replace those on the others, and songs only another computer has stay there. Both ways: changes and deletes on either go to the other; a song changed on both keeps the Windows version. The music files are not sent."}
      </span>
      {problem && (
        <span role="alert" className="text-destructive">
          {problem}
        </span>
      )}
    </div>
  );
};

/** The sync with the DJ's other computers through a hub on their NAS (sync-hub/). */
export const NasSync: FC = () => {
  const status = useQuery(trpc.nasSyncStatus.queryOptions(undefined, { refetchInterval: 2000 }));
  const refresh = () => queryClient.invalidateQueries(trpc.nasSyncStatus.queryFilter());
  const connect = useMutation(trpc.nasSyncConnect.mutationOptions({ onSettled: refresh }));
  const disconnect = useMutation(trpc.nasSyncDisconnect.mutationOptions({ onSettled: refresh }));
  // null: not edited, the saved address shows
  const [typed, setTyped] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  if (!status.data) return null;
  const { state, error } = status.data;
  const url = typed ?? status.data.url ?? "";
  const joined = state !== "off" && state !== "choose";
  const has = connect.data?.has;
  const join = (keep?: "nas" | "mine") =>
    connect.mutate(
      { url, password, keep },
      { onSuccess: (answer) => !answer.has && (setPassword(""), setTyped(null)) }
    );
  const problem = connect.error?.message ?? disconnect.error?.message ?? error;

  return (
    <div className="flex flex-col gap-1.5" data-nas-sync>
      <span className="font-medium">Sync between computers</span>
      <span className="text-muted-foreground">
        Shows, song colors, the effect bank, strips, stages and DJ sets stay the same on every
        computer connected to the LEDroom sync on your NAS. Stems are not synced.
      </span>
      {state === "choose" && (
        <span>A backup was restored: connect again to pick which shows to keep.</span>
      )}
      {problem && (
        <span role="alert" className="text-destructive">
          {problem}
        </span>
      )}
      {joined ? (
        <>
          <span>
            {status.data.url}
            <span className="block text-muted-foreground">{stateText(status.data)}</span>
          </span>
          <RekordboxShare rekordbox={status.data.rekordbox} onChange={refresh} />
          <Button
            size="xs"
            variant="ghost"
            className="self-start"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            Disconnect
          </Button>
        </>
      ) : (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            join();
          }}
        >
          <Input
            aria-label="Address of the NAS sync"
            placeholder="http://nas:8787"
            type="url"
            required
            value={url}
            onChange={(e) => setTyped(e.target.value)}
          />
          <Input
            aria-label="Password of the NAS sync"
            placeholder={state === "choose" ? "Saved (type to change)" : "Password"}
            type="password"
            autoComplete="new-password"
            required={state !== "choose"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" disabled={connect.isPending}>
            {connect.isPending ? "Connecting…" : "Connect"}
          </Button>
        </form>
      )}

      <AlertDialog open={!!has} onOpenChange={(open) => !open && connect.reset()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Which shows count?</AlertDialogTitle>
            <AlertDialogDescription>
              The NAS already has {has?.songs} {has?.songs === 1 ? "song" : "songs"}, last saved{" "}
              {has && when(has.at)} by {has?.source}. Pick whose version stays where both have one,
              for shows, strips, stages and DJ sets. What only one of them has is kept. This
              computer is backed up first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {/* not AlertDialogAction: closing by itself would reset the connect it just started */}
            <Button variant="outline" onClick={() => join("mine")}>
              Keep this computer&apos;s
            </Button>
            <Button onClick={() => join("nas")}>Keep the NAS&apos;s</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
