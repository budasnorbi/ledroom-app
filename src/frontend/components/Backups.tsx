import { useMutation, useQuery } from "@tanstack/react-query";
import { FC, useState } from "react";
import { queryClient, trpc } from "../utils/trpc";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The automatic backups of LEDroom's own data: make one now, or put one back. */
export const Backups: FC = () => {
  const status = useQuery(trpc.backupStatus.queryOptions());
  const refresh = () => queryClient.invalidateQueries(trpc.backupStatus.queryFilter());
  const now = useMutation(trpc.backupNow.mutationOptions({ onSettled: refresh }));
  const restore = useMutation(trpc.restoreBackup.mutationOptions({ onError: refresh }));
  const [picked, setPicked] = useState<{ name: string; at: number } | null>(null);
  const [sets, setSets] = useState(false);
  if (!status.data) return null;
  const { backups, reopens } = status.data;
  const error = restore.error
    ? `The backup was not restored: ${restore.error.message}`
    : status.data.error && `The last backup failed: ${status.data.error}`;
  const busy = now.isPending || restore.isPending || restore.isSuccess;

  return (
    <div className="flex flex-col gap-1.5" data-backups>
      <span className="font-medium">Backups</span>
      <span className="text-muted-foreground">
        Shows, strips, settings and DJ sets are backed up on this computer when LEDroom starts, and
        every hour they changed.
      </span>
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
      {backups.length ? (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          {backups.map((b) => (
            <li key={b.name} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 tabular-nums">
                {when(b.at)}{" "}
                <span className="text-muted-foreground">
                  · {count(b.songs, "song with a show", "songs with a show")},{" "}
                  {count(b.sets, "DJ set", "DJ sets")}
                </span>
              </span>
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Restore the backup of ${when(b.at)}`}
                disabled={busy}
                onClick={() => {
                  setSets(false);
                  setPicked(b);
                }}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-xs text-muted-foreground">No backup yet.</span>
      )}
      <Button
        size="xs"
        variant="ghost"
        className="self-start"
        disabled={busy}
        onClick={() => now.mutate()}
      >
        {now.isPending ? "Backing up…" : "Back up now"}
      </Button>

      <AlertDialog open={!!picked} onOpenChange={(open) => !open && setPicked(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore the backup of {picked && when(picked.at)}?</AlertDialogTitle>
            <AlertDialogDescription>
              All shows, strips and settings go back to that time. What you have now is backed up
              first. LEDroom closes and the lights stop;{" "}
              {reopens ? "it opens again by itself." : "open it again yourself."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex items-start gap-2 text-sm">
            <Checkbox
              id="restore-sets"
              checked={sets}
              onCheckedChange={(on) => setSets(on === true)}
            />
            <label htmlFor="restore-sets">
              The DJ sets too
              <span className="block text-xs text-muted-foreground">
                This also changes their playlists in rekordbox: deleted sets come back, names go
                back.
              </span>
            </label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => picked && restore.mutate({ name: picked.name, sets })}
            >
              Restore
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
