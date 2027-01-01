import { useMutation, useQuery } from "@tanstack/react-query";
import { LucideCheck, LucideExternalLink, LucideFolderOpen, LucideX } from "lucide-react";
import { FC } from "react";
import { cn } from "../../utils/cn";
import { trpc } from "../../utils/trpc";
import { Button } from "../ui/button";

type ToolId = "yt-dlp" | "ffmpeg" | "deno" | "tailscale";

/**
 * What LEDroom needs besides itself and rekordbox: found or missing, with where
 * to download it. `only` limits the list; `missingOnly` hides it once all are found.
 */
export const DependencyList: FC<{ only?: ToolId[]; missingOnly?: boolean }> = ({
  only,
  missingOnly
}) => {
  const status = useQuery(trpc.dependenciesStatus.queryOptions());
  if (!status.data) return null;
  const tools = status.data.tools.filter((t) => !only || only.includes(t.id));
  const missing = tools.filter((t) => !t.path && !t.optional);
  if (missingOnly && !missing.length) return null;

  return (
    <div className="flex flex-col gap-1.5 text-sm" data-dependencies>
      <ul className="flex flex-col gap-1">
        {tools.map((t) => (
          <li key={t.id} className="flex items-center gap-2">
            {t.path ? (
              <LucideCheck className="size-4 shrink-0 text-success" aria-hidden />
            ) : (
              <LucideX
                className={cn(
                  "size-4 shrink-0",
                  t.optional ? "text-muted-foreground" : "text-destructive"
                )}
                aria-hidden
              />
            )}
            <span className="min-w-0 flex-1">
              <span className="font-medium">{t.id}</span>{" "}
              <span className="text-muted-foreground">
                {t.path ? "found" : t.optional ? "not installed (optional)" : "missing"} ·{" "}
                {t.purpose}
              </span>
            </span>
            {!t.path && (
              <a
                href={t.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-1 text-primary underline-offset-2 hover:underline"
              >
                Download <span className="sr-only">{t.id}</span>
                <LucideExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
          </li>
        ))}
      </ul>
      {tools.some((t) => !t.path) && (
        <span className="text-xs text-muted-foreground">
          Put the files in {status.data.binDir} and check again, or install them and restart
          LEDroom.
        </span>
      )}
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="self-start"
        disabled={status.isFetching}
        onClick={() => void status.refetch()}
      >
        Check again
      </Button>
    </div>
  );
};

/** StemMixer in rekordbox (installed by hand from the rekordbox folder of the repo). */
export const StemMixerCheck: FC = () => {
  const status = useQuery(trpc.dependenciesStatus.queryOptions());
  const open = useMutation(trpc.openStemMixerKit.mutationOptions());
  const s = status.data?.stemMixer;
  if (!s?.available) return null;
  const mac = !!s.installPath?.endsWith(".app");
  // an installed LEDroom ships the kit; in the repo the scripts are under rekordbox/
  const howTo = s.kit
    ? mac
      ? "open the StemMixer folder and run sh mac/install.sh in Terminal"
      : "open the StemMixer folder and double-click Install StemMixer"
    : mac
      ? "run rekordbox/mac/install.sh"
      : "run rekordbox/install.ps1";
  let line: string;
  let ok = false;
  if (!s.rekordbox) line = "rekordbox was not found.";
  else if (!s.supported)
    line = `rekordbox ${s.rekordbox.version ?? "?"} found: LEDroom only works with ${s.requiredVersion}.`;
  else if (s.stale) line = `Made from another rekordbox version: ${howTo} again.`;
  else if (s.installed) {
    line = `Installed in rekordbox ${s.rekordbox.version}.`;
    ok = true;
  } else
    line = `Not installed in rekordbox ${s.rekordbox.version}: close rekordbox, then ${howTo}.`;
  return (
    <div className="flex flex-col gap-1.5" data-stemmixer>
      <div className="flex items-start gap-2 text-sm">
        {ok ? (
          <LucideCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
        ) : (
          <LucideX className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span>
          <span className="font-medium">StemMixer</span>{" "}
          <span className="text-muted-foreground">
            (optional: stem knobs, DJ mode deck reading, request playlist import) · {line}
          </span>
        </span>
      </div>
      {s.kit && s.supported && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="ml-6 self-start"
          onClick={() => open.mutate()}
        >
          <LucideFolderOpen /> Open StemMixer folder
        </Button>
      )}
      {open.error && (
        <p role="alert" className="ml-6 text-xs text-destructive">
          {open.error.message}
        </p>
      )}
    </div>
  );
};

/** LEDroom's own firmware for the strips' controllers: the files and how to put them on. */
export const StripFirmware: FC = () => {
  const open = useMutation(trpc.openFirmwareFolder.mutationOptions());
  return (
    <div className="flex flex-col items-start gap-1.5" data-firmware>
      <span>
        <span className="font-medium">Strip firmware</span>{" "}
        <span className="text-muted-foreground">
          (optional: WLED with LEDroom&apos;s effects and exact timing) · the README in the folder
          says how to put it on a controller.
        </span>
      </span>
      <Button type="button" size="xs" variant="outline" onClick={() => open.mutate()}>
        <LucideFolderOpen /> Open firmware folder
      </Button>
      {open.error && (
        <p role="alert" className="text-xs text-destructive">
          {open.error.message}
        </p>
      )}
    </div>
  );
};
