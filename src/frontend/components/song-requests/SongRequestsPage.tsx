import { useQuery, useMutation } from "@tanstack/react-query";
import type { AppRouter } from "@backend/trpc-server";
import type { inferRouterOutputs } from "@trpc/server";
import {
  LucideDownload,
  LucideEyeOff,
  LucideFolderOpen,
  LucideGlobe,
  LucideMaximize2,
  LucidePlay,
  LucideRefreshCw,
  LucideRotateCcw,
  LucideSettings,
  LucideSquare,
  LucideWifi
} from "lucide-react";
import QRCode from "qrcode";
import { FC, ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "../../utils/cn";
import { queryClient, trpc } from "../../utils/trpc";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "../ui/dialog";
import { LoadError } from "../ui/loading";
import { DependencyList } from "../setup/Dependencies";
import { SongRequestSettingsForm } from "./SongRequestSettingsForm";
import { Switch } from "../ui/switch";

type Outputs = inferRouterOutputs<AppRouter>;
type Status = Outputs["songRequestStatus"];
type Request = Outputs["songRequestList"]["requests"][number];

const SOURCE_LABELS: Record<Request["source"], string> = {
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  spotify: "Spotify",
  apple: "Apple Music",
  library: "Your library"
};

const STATUS_STYLE: Record<Request["status"], string> = {
  queued: "bg-muted text-muted-foreground",
  downloading: "bg-warning/15 text-warning",
  done: "bg-success/15 text-success",
  failed: "bg-destructive/15 text-destructive"
};

const Card: FC<{
  title: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}> = ({ title, actions, className, children }) => (
  <section
    className={cn(
      "flex flex-col min-h-0 border rounded-xl bg-card text-card-foreground overflow-hidden",
      className
    )}
  >
    <header className="flex items-center gap-2 px-3 py-2 border-b min-h-10">
      <span className="text-xs font-semibold tracking-wide uppercase text-muted-foreground">
        {title}
      </span>
      <div className="flex-1" />
      {actions}
    </header>
    <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
  </section>
);

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Party song requests: guests scan a QR code and send YouTube / SoundCloud /
 * Spotify / Apple Music links; the songs download into a folder rekordbox's
 * Explorer shows. This page is the DJ side: server, QR code, requests, settings.
 */
export const SongRequestsPage: FC = () => {
  const status = useQuery(
    trpc.songRequestStatus.queryOptions(undefined, { refetchInterval: 5000 })
  );
  const running = !!status.data?.running;
  const list = useQuery(
    trpc.songRequestList.queryOptions(undefined, {
      refetchInterval: running ? 3000 : false
    })
  );

  const refresh = () => {
    void queryClient.invalidateQueries(trpc.songRequestStatus.queryFilter());
    void queryClient.invalidateQueries(trpc.songRequestList.queryFilter());
    void queryClient.invalidateQueries(trpc.songRequestQr.queryFilter());
  };
  const onError = (err: unknown) => toast.error(errorText(err));
  const start = useMutation(
    trpc.songRequestStart.mutationOptions({
      onError,
      // also after a failed start: its error shows in the status
      onSettled: refresh
    })
  );
  const stop = useMutation(trpc.songRequestStop.mutationOptions({ onSuccess: refresh, onError }));
  const hide = useMutation(trpc.songRequestHide.mutationOptions({ onSuccess: refresh, onError }));
  const retry = useMutation(trpc.songRequestRetry.mutationOptions({ onSuccess: refresh, onError }));
  const openFolder = useMutation(trpc.songRequestOpenFolder.mutationOptions({ onError }));
  const rotate = useMutation(
    trpc.songRequestRotateKey.mutationOptions({
      onSuccess: () => {
        refresh();
        toast.success("New QR code ready", {
          description: "Old QR codes and shared links no longer work."
        });
      },
      onError
    })
  );

  // Requests that arrive while the page is open: a toast and a highlight for 15 seconds.
  const seen = useRef<Set<number> | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(() => new Set());
  useEffect(() => {
    if (!list.data) return;
    const prev = seen.current;
    seen.current = new Set(list.data.requests.map((r) => r.id));
    if (!prev) return;
    const added = list.data.requests.filter((r) => !prev.has(r.id));
    if (!added.length) return;
    for (const r of added) toast(`New song request #${r.id}`, { description: r.title || r.url });
    const ids = added.map((r) => r.id);
    setFresh((s) => new Set([...s, ...ids]));
    const t = setTimeout(
      () => setFresh((s) => new Set([...s].filter((id) => !ids.includes(id)))),
      15_000
    );
    return () => clearTimeout(t);
  }, [list.data]);

  // The DJ is looking at the list: clear the unread count of the overlay shown over rekordbox.
  const markSeen = useMutation(trpc.songRequestSeen.mutationOptions());
  const markSeenRef = useRef(markSeen.mutate);
  markSeenRef.current = markSeen.mutate;
  useEffect(() => {
    if (list.data && document.hasFocus()) markSeenRef.current();
  }, [list.data]);
  useEffect(() => {
    const onFocus = () => markSeenRef.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  if (status.isError && !status.data) {
    return (
      <LoadError
        title="Song requests unavailable"
        detail={status.error.message}
        onRetry={() => void status.refetch()}
      />
    );
  }

  const requests = list.data?.requests ?? [];
  // Newest first; played songs sink to the bottom.
  const shown = [...requests].sort((a, b) => Number(!!a.played) - Number(!!b.played));

  return (
    <main className="grid flex-1 min-h-0 gap-3 p-3 grid-cols-[minmax(400px,32%)_1fr]">
      {/* the column scrolls as a whole: cards keep their full height instead of scrolling inside */}
      <div className="flex flex-col min-h-0 gap-3 overflow-y-auto [&>section]:shrink-0">
        <Card
          title="Server"
          actions={
            <>
              {status.data && <SettingsDialog status={status.data} onSaved={refresh} />}
              {running ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => stop.mutate()}
                  disabled={stop.isPending}
                >
                  <LucideSquare /> Stop
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => start.mutate()}
                  disabled={start.isPending || !status.data}
                >
                  <LucidePlay /> {start.isPending ? "Starting…" : "Start"}
                </Button>
              )}
            </>
          }
        >
          {status.data && <ServerStatus s={status.data} />}
        </Card>
        <Card
          title="QR code"
          // fills the column's remaining height (the code grows with it); below that the column scrolls
          className="flex-1 min-h-80"
          actions={
            <>
              {running && <QrFullscreen />}
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button size="sm" variant="ghost" disabled={rotate.isPending} title="New QR key">
                    <LucideRefreshCw /> New
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Make a new QR code?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Old QR codes, shared links and guests&apos; saved access stop working. Guests
                      must scan the new code.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={() => rotate.mutate()}>
                      Make new QR code
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          }
        >
          {running ? (
            <QrPanel />
          ) : (
            <p className="p-4 text-sm text-muted-foreground">
              Start the server to show the QR code.
            </p>
          )}
        </Card>
      </div>

      <Card
        title={`Requests${requests.length ? ` (${requests.length})` : ""}`}
        actions={
          <Button size="sm" variant="ghost" onClick={() => openFolder.mutate()}>
            <LucideFolderOpen /> Open folder
          </Button>
        }
      >
        {list.data && (
          <p className="px-3 pt-2 text-xs truncate text-muted-foreground" title={list.data.outDir}>
            Folder: {list.data.outDir} · in rekordbox: Explorer → this folder
          </p>
        )}
        {requests.length === 0 ? (
          <p className="p-10 text-center text-muted-foreground">
            {list.isPending ? "Loading…" : "No requests yet."}
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {shown.map((r) => (
              <RequestRow
                key={r.id}
                r={r}
                isNew={fresh.has(r.id)}
                canAct={running}
                onHide={() => hide.mutate({ id: r.id })}
                onRetry={() => retry.mutate({ id: r.id })}
              />
            ))}
          </ul>
        )}
      </Card>
    </main>
  );
};

function ServerStatus({ s }: { s: Status }) {
  const update = useMutation(
    trpc.songRequestUpdateYtdlp.mutationOptions({
      onSuccess: (r) =>
        r.ok
          ? toast.success(r.output.split("\n").at(-1) ?? "yt-dlp updated")
          : toast.error(r.output),
      onError: (err) => toast.error(errorText(err))
    })
  );
  const pause = useMutation(
    trpc.songRequestSetPaused.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries(trpc.songRequestStatus.queryFilter()),
      onError: (err) => toast.error(errorText(err))
    })
  );
  return (
    <div className="flex flex-col gap-2 p-3 text-sm">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "size-2.5 rounded-full",
            s.running ? "bg-success" : "bg-muted-foreground/40"
          )}
        />
        <span className="font-medium">
          {s.running ? (s.paused ? "Running · requests paused" : "Running") : "Stopped"}
        </span>
      </div>
      <Switch
        checked={s.paused}
        onChange={(paused) => pause.mutate({ paused })}
        label="Pause requests (the page stays up)"
      />
      {s.error && <p className="text-destructive">{s.error}</p>}
      {!s.guestPageBuilt && (
        <p className="text-destructive">
          Guest page not built: guests get an error after scanning. Run{" "}
          <code>pnpm --filter song-request-web build</code>.
        </p>
      )}
      {s.running && (
        <>
          {s.tunnel.publicUrl && (
            <p className="flex items-center gap-1.5 break-all">
              <LucideGlobe className="size-4 shrink-0 text-success" /> {s.tunnel.publicUrl}
            </p>
          )}
          {s.lanUrl && (
            <p className="flex items-center gap-1.5 break-all text-muted-foreground">
              <LucideWifi className="size-4 shrink-0" /> {s.lanUrl}
            </p>
          )}
        </>
      )}
      {s.tunnel.message && <p className="text-warning break-words">{s.tunnel.message}</p>}
      <div className="flex flex-col gap-1 pt-1 text-xs text-muted-foreground">
        <span className={cn(!s.ytdlp.path && "text-destructive")}>
          yt-dlp: {s.ytdlp.path ? `${s.ytdlp.version ?? "?"}` : "not found"}
          {s.ytdlp.path && update.data?.ok && " · up to date"}
          {s.ytdlp.path && !update.data?.ok && (
            <Button
              size="xs"
              variant="link"
              className="h-auto px-1 text-xs"
              onClick={() => update.mutate()}
              disabled={update.isPending}
            >
              {update.isPending ? "updating…" : "update"}
            </Button>
          )}
        </span>
        <span className={cn(!s.ffmpeg && "text-destructive")}>
          ffmpeg: {s.ffmpeg ? "found" : "not found (yt-dlp needs it)"}
        </span>
        <span>Tailscale: {s.tailscale ? "installed" : "not installed (guests need the WiFi)"}</span>
      </div>
      <DependencyList only={["yt-dlp", "ffmpeg", "deno"]} missingOnly />
    </div>
  );
}

/** The QR code with the address choices (public, or one WiFi card). */
function QrPanel({ big = false }: { big?: boolean }) {
  const [ip, setIp] = useState<string | null>(null);
  // picks up a new key without a reload
  const qr = useQuery(trpc.songRequestQr.queryOptions({ ip }, { refetchInterval: 10_000 }));
  if (qr.isPending) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
  if (qr.isError || !qr.data) {
    return <p className="p-4 text-sm text-destructive">{qr.error?.message ?? "No QR code."}</p>;
  }
  const d = qr.data;
  const code = (
    <div
      className={cn(
        "rounded-xl bg-white p-2 [&_svg]:block [&_svg]:h-auto [&_svg]:w-full",
        // in the card: the biggest square the space left over fits (container query units)
        big ? "w-[min(65vh,80vw)]" : "w-[min(100cqw,100cqh)]"
      )}
      // SVG made by the server's qrcode library, not user input
      dangerouslySetInnerHTML={{ __html: d.svg }}
    />
  );
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 p-3 text-center",
        big ? "gap-[3vh]" : "h-full"
      )}
    >
      {big && <h1 className="text-[clamp(24px,4vw,56px)] font-bold">🎵 Scan to request a song</h1>}
      {big ? (
        code
      ) : (
        <div className="flex items-center justify-center flex-1 w-full min-h-0 [container-type:size]">
          {code}
        </div>
      )}
      <p className={cn("break-all", big ? "text-[clamp(14px,1.8vw,28px)]" : "text-xs")}>{d.url}</p>
      {!big && (
        <Button size="xs" variant="outline" onClick={() => void saveQrPng(d.link)}>
          <LucideDownload /> Save as PNG
        </Button>
      )}
      <p className={cn("text-xs", big ? "text-white/60" : "text-muted-foreground")}>
        {d.isPublic
          ? "Works on mobile data or any WiFi."
          : "Guests must be on the same WiFi as this laptop."}
      </p>
      {d.options.length > 1 && (
        <div className="flex flex-wrap justify-center gap-1.5">
          {d.options.map((o) => (
            <Button
              key={o.label}
              size="xs"
              variant={o.ip === d.selectedIp ? "default" : "outline"}
              // the full-screen view is always black (also in light mode): light-mode outline
              // buttons are white there with inherited white text, so they get a dark style
              className={cn(
                big &&
                  o.ip !== d.selectedIp &&
                  "border-white/25 bg-white/10 text-white hover:bg-white/20 hover:text-white"
              )}
              onClick={() => setIp(o.ip)}
            >
              {o.ip ? <LucideWifi /> : <LucideGlobe />} {o.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Downloads the QR code as a PNG sized for A4 at 300 dpi (Electron asks where to save it). */
// link, not url: without the ?k= key a printed code only opens the locked page
async function saveQrPng(link: string) {
  const a = document.createElement("a");
  a.href = await QRCode.toDataURL(link, { width: 2480, margin: 2 });
  a.download = "song-request-qr.png";
  a.click();
}

/** Settings in a dialog: set up once, so they don't push the QR code off a laptop screen. */
function SettingsDialog({ status, onSaved }: { status: Status; onSaved: () => void }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          title="Song request settings"
          aria-label="Song request settings"
        >
          <LucideSettings /> Settings
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-xl">
        <DialogHeader className="px-4 pt-4">
          <DialogTitle>Song request settings</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <SongRequestSettingsForm status={status} onSaved={onSaved} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The QR code over the whole window, for a screen or projector. */
function QrFullscreen() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" title="Show the QR code over the whole window">
          <LucideMaximize2 /> Show
        </Button>
      </DialogTrigger>
      <DialogContent className="flex items-center justify-center w-screen h-screen max-w-none sm:max-w-none rounded-none bg-neutral-950 text-white">
        <QrPanel big />
      </DialogContent>
    </Dialog>
  );
}

function RequestRow({
  r,
  isNew,
  canAct,
  onHide,
  onRetry
}: {
  r: Request;
  isNew: boolean;
  canAct: boolean;
  onHide: () => void;
  onRetry: () => void;
}) {
  const time = new Date(r.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <li
      className={cn(
        "flex items-start gap-3 px-3 py-2.5",
        isNew && "bg-success/10",
        r.played && "opacity-60"
      )}
    >
      <span className="w-8 pt-0.5 text-xs tabular-nums text-muted-foreground">#{r.id}</span>
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="break-words">
            {r.source === "library" && r.artists?.length ? `${r.artists.join(", ")} - ` : ""}
            {r.title || r.url}
          </span>
          {r.source !== "youtube" && (
            <span className="px-1.5 py-0.5 text-[11px] font-normal border rounded-md text-muted-foreground">
              {r.source === "spotify" || r.source === "apple"
                ? `from ${SOURCE_LABELS[r.source]}`
                : SOURCE_LABELS[r.source]}
            </span>
          )}
          {r.source === "library" && (r.key || r.bpm) && (
            <span className="text-xs font-normal tabular-nums text-muted-foreground">
              {[r.key, r.bpm && `${r.bpm} BPM`].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
        <div className="mt-0.5 text-xs break-all text-muted-foreground">{r.file ?? r.url}</div>
        {r.error && <div className="mt-0.5 text-xs text-destructive break-words">{r.error}</div>}
        {r.skipped && <div className="mt-0.5 text-xs text-muted-foreground">already in folder</div>}
        {r.played && (
          <div className="mt-0.5 text-xs font-medium text-success">Played tonight ✓</div>
        )}
      </div>
      <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">{time}</span>
      <span
        className={cn(
          "px-2 py-0.5 text-xs font-medium capitalize rounded-md shrink-0",
          STATUS_STYLE[r.status]
        )}
      >
        {r.status}
      </span>
      <div className="flex gap-1 shrink-0">
        {r.status === "failed" && (
          <Button
            size="xs"
            variant="outline"
            onClick={onRetry}
            disabled={!canAct}
            title="Download again"
          >
            <LucideRotateCcw /> Retry
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          onClick={onHide}
          disabled={!canAct}
          title="Remove from the list"
        >
          <LucideEyeOff />
        </Button>
      </div>
    </li>
  );
}
