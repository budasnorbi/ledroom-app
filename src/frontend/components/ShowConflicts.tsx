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

/** "Later" asks again after this: until then the song is not synced. */
const LATER_MS = 10 * 60_000;

const regions = (n: number) => `${n} ${n === 1 ? "region" : "regions"}`;

/** Asks which version stays of a show that was changed on two computers. */
export const ShowConflicts: FC = () => {
  // OutOfSync asks for it regularly
  const { data: status } = useQuery(trpc.nasSyncStatus.queryOptions());
  const conflict = status?.conflicts[0];
  const songs = useQuery(trpc.getSongsList.queryOptions(undefined, { enabled: !!conflict }));
  const resolve = useMutation(
    trpc.nasSyncResolve.mutationOptions({
      onSettled: () => queryClient.invalidateQueries(trpc.nasSyncStatus.queryFilter())
    })
  );
  const [later, setLater] = useState(false);
  useEffect(() => {
    if (!later) return;
    const timer = setTimeout(() => setLater(false), LATER_MS);
    return () => clearTimeout(timer);
  }, [later]);

  // never over a running show
  if (!status || !conflict || later || status.state === "paused") return null;
  const { songId, mine, theirs } = conflict;
  const more = status.conflicts.length - 1;
  const title = songs.data?.find((s) => s.ID === songId)?.Title ?? "A song";
  const problem = resolve.error?.message ?? status.error;
  const keep = (keep: "mine" | "theirs") => resolve.mutate({ songId, keep });
  return (
    <AlertDialog open onOpenChange={(open) => !open && setLater(true)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Two computers changed the same show</AlertDialogTitle>
          <AlertDialogDescription>
            &quot;{title}&quot; was changed here ({regions(mine)}) and on another computer (
            {regions(theirs)}). Only one version can stay, on every computer. Until you pick, each
            keeps its own.{more > 0 && ` ${more} more after this one.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem && !resolve.isPending && (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Later</AlertDialogCancel>
          {/* not AlertDialogAction: it stays open until the pick is synced */}
          <Button variant="outline" disabled={resolve.isPending} onClick={() => keep("theirs")}>
            Take the other one
          </Button>
          <Button disabled={resolve.isPending} onClick={() => keep("mine")}>
            Keep this computer&apos;s
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
