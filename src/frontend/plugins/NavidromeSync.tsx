import type { NavidromeServerInput } from "@backend/nest/features/set-builder/navidrome-sync.service";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  LucideCheck,
  LucidePlus,
  LucideRefreshCw,
  LucideServer,
  LucideTrash2,
  LucideTriangleAlert
} from "lucide-react";
import { FC, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "../utils/cn";
import { queryClient, trpc } from "../utils/trpc";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";

const LABEL = {
  off: "Navidrome",
  synced: "Synced to Navidrome",
  pending: "Navidrome soon…",
  syncing: "Syncing Navidrome…",
  error: "Navidrome failed"
} as const;

type Row = NavidromeServerInput & { hasPassword: boolean };

/**
 * The Navidrome playlist sync: its state, and a click to set up the servers that
 * mirror the sets (one playlist each), save, and sync now.
 */
export const NavidromeSyncButton: FC = () => {
  const status = useQuery(
    trpc.navidromeSyncStatus.queryOptions(undefined, { refetchInterval: 1000 })
  );
  const state = status.data?.state ?? "off";
  const [open, setOpen] = useState(false);

  // a toast for each failure and each sync that left tracks out, not every poll
  const last = useRef(status.data);
  useEffect(() => {
    const prev = last.current;
    const now = status.data;
    last.current = now;
    if (!now || !prev || prev.state === now.state) return;
    if (now.state === "error") toast.error(`Syncing the sets to Navidrome failed: ${now.error}`);
    if (now.state === "synced" && now.skipped)
      toast.warning(`${now.skipped} set tracks were not found in Navidrome's library`);
  }, [status.data]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          title={`Navidrome servers mirror these sets as playlists “LedRoom Sets / name”. Click to set them up.${status.data?.error ? `\n${status.data.error}` : ""}`}
          className={cn(
            "flex shrink-0 items-center gap-1 px-2 py-1 rounded-md border text-foreground whitespace-nowrap",
            state === "error" && "border-destructive text-destructive"
          )}
        >
          {state === "synced" ? (
            <LucideCheck className="size-3.5" />
          ) : state === "error" ? (
            <LucideTriangleAlert className="size-3.5" />
          ) : state === "off" ? (
            <LucideServer className="size-3.5" />
          ) : (
            <LucideRefreshCw className="size-3.5 animate-spin" />
          )}
          {LABEL[state]}
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        {open && <ServersForm onDone={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
};

const ServersForm: FC<{ onDone: () => void }> = ({ onDone }) => {
  const saved = useQuery(trpc.navidromeServers.queryOptions());
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => {
    if (saved.data && !rows) setRows(saved.data.map((s) => ({ ...s, password: "" })));
  }, [saved.data, rows]);
  const save = useMutation(
    trpc.navidromeSaveServers.mutationOptions({
      onSuccess: (servers) => {
        queryClient.setQueryData(trpc.navidromeServers.queryKey(), servers);
        toast.success("Navidrome servers saved, syncing");
        onDone();
      },
      onError: (error) => toast.error(`Saving failed: ${error.message}`)
    })
  );
  const set = (i: number, patch: Partial<Row>) =>
    setRows((r) => r!.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        // the setup card's folder form is this dialog's React parent: don't submit it too
        e.stopPropagation();
        save.mutate({
          servers: (rows ?? []).map(({ id, url, username, password }) => ({
            id,
            url,
            username,
            password
          }))
        });
      }}
    >
      <DialogHeader>
        <DialogTitle>Navidrome servers</DialogTitle>
        <DialogDescription>
          Each server gets one playlist per set, named “LedRoom Sets / set name”, kept in step with
          the sets (edits made there are overwritten). Tracks are found by file name and folder, so
          the server must scan the same music files. Tracks it has not scanned yet start a scan,
          which needs an admin account.
        </DialogDescription>
      </DialogHeader>
      <div className="my-4 flex flex-col gap-3">
        {rows?.map((row, i) => (
          <fieldset key={row.id ?? i} className="flex flex-col gap-2 rounded-md border p-3">
            <legend className="sr-only">Server {i + 1}</legend>
            <div className="flex gap-2">
              <Input
                aria-label="Server address"
                placeholder="https://music.example.com"
                type="url"
                required
                value={row.url}
                onChange={(e) => set(i, { url: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Remove server"
                onClick={() => setRows((r) => r!.filter((_, j) => j !== i))}
              >
                <LucideTrash2 />
              </Button>
            </div>
            <div className="flex gap-2">
              <Input
                aria-label="Username"
                placeholder="Username"
                autoComplete="off"
                required
                value={row.username}
                onChange={(e) => set(i, { username: e.target.value })}
              />
              <Input
                aria-label="Password"
                type="password"
                autoComplete="new-password"
                placeholder={row.hasPassword ? "Saved (type to change)" : "Password"}
                required={!row.hasPassword}
                value={row.password}
                onChange={(e) => set(i, { password: e.target.value })}
              />
            </div>
          </fieldset>
        ))}
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            setRows((r) => [
              ...(r ?? []),
              { url: "", username: "", password: "", hasPassword: false }
            ])
          }
        >
          <LucidePlus /> Add server
        </Button>
      </div>
      <DialogFooter>
        <Button type="submit" disabled={!rows || save.isPending}>
          Save and sync
        </Button>
      </DialogFooter>
    </form>
  );
};
