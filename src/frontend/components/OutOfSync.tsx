import type { NasSyncStatus } from "@backend/nest/features/nas-sync/nas-sync.service";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FC, useEffect, useState } from "react";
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

/** The NAS sync tries again by itself: a short hiccup is not worth a dialog. */
const HICCUP_MS = 60_000;

type Reason = "library" | "libraryError" | "unsent";

/** What keeps this computer out of step until the DJ does something; null: nothing. */
function reasonOf({ state, error, waiting, rekordbox }: NasSyncStatus): Reason | null {
  // never over a running show; "choose" is asked in Settings
  if (state === "off" || state === "choose" || state === "paused") return null;
  if (error) return waiting ? "unsent" : null;
  if (rekordbox?.behind) return "library";
  return rekordbox?.error ? "libraryError" : null;
}

/** Says that this computer is out of step with the others, with a button to sync now. */
export const OutOfSync: FC = () => {
  const { data: status } = useQuery(
    trpc.nasSyncStatus.queryOptions(undefined, {
      // connecting in Settings asks again
      refetchInterval: (query) => (query.state.data?.state === "off" ? false : 5000)
    })
  );
  const sync = useMutation(
    trpc.nasSyncNow.mutationOptions({
      onSettled: () => queryClient.invalidateQueries(trpc.nasSyncStatus.queryFilter())
    })
  );
  const reason = status ? reasonOf(status) : null;
  const paused = status?.state === "paused";
  /** Closed with "Later": stays so until this computer was in step again. */
  const [later, setLater] = useState<Reason | null>(null);
  useEffect(() => {
    if (reason || paused) return;
    setLater(null);
    sync.reset();
  }, [reason, paused]);
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    setLasting(false);
    if (reason !== "unsent") return;
    const timer = setTimeout(() => setLasting(true), HICCUP_MS);
    return () => clearTimeout(timer);
  }, [reason]);

  if (!status || !reason || reason === later || (reason === "unsent" && !lasting)) return null;
  const { waiting, rekordbox } = status;
  const problem =
    sync.error?.message ??
    (reason === "unsent" ? status.error : reason === "libraryError" ? rekordbox?.error : null) ??
    (sync.isSuccess ? "rekordbox is still open." : null);
  return (
    <AlertDialog open onOpenChange={(open) => !open && setLater(reason)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>This computer is out of sync</AlertDialogTitle>
          <AlertDialogDescription>
            {reason === "library"
              ? "Another computer sent a newer rekordbox library. Close rekordbox here, then sync."
              : reason === "libraryError"
                ? "The rekordbox library could not be synced."
                : `${waiting} ${waiting === 1 ? "change" : "changes"} made here could not be sent to the NAS.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem && !sync.isPending && (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Later</AlertDialogCancel>
          {/* not AlertDialogAction: it stays open until the sync is through */}
          <Button disabled={sync.isPending} onClick={() => sync.mutate()}>
            {sync.isPending ? "Syncing…" : "Sync now"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
