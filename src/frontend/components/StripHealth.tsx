import { useQuery } from "@tanstack/react-query";
import { LucideTriangleAlert } from "lucide-react";
import { type FC, useRef } from "react";
import { cn } from "../utils/cn";
import { healthView, type HealthLevel } from "../utils/strip-health";
import { trpc } from "../utils/trpc";

/** How often the badges refresh (ms). */
const POLL_MS = 2000;
/** Delays kept per strip for its recent low: one minute at POLL_MS. */
const LOW_WINDOW = 30;

const DOT: Record<HealthLevel, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  down: "bg-destructive"
};

/**
 * One small badge per strip in the Stage panel's header: reachable, measured delay, and a warning
 * when something makes the LEDs late or wrong (delay spike, unknown firmware).
 */
export const StripHealth: FC = () => {
  const health = useQuery(trpc.wledHealth.queryOptions(undefined, { refetchInterval: POLL_MS }));
  /** Recent delays per strip id (newest last), for spotting spikes. */
  const recent = useRef(new Map<string, number[]>());
  const lastSeen = useRef(0);

  // record each poll once (renders between polls must not add samples)
  if (health.data && health.dataUpdatedAt !== lastSeen.current) {
    lastSeen.current = health.dataUpdatedAt;
    for (const h of health.data) {
      if (h.delayMs === null) continue;
      const list = recent.current.get(h.id) ?? [];
      list.push(h.delayMs);
      if (list.length > LOW_WINDOW) list.shift();
      recent.current.set(h.id, list);
    }
  }

  if (!health.data?.length) return null;
  const down = health.data.filter((h) => !h.connected && !h.streaming).length;
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      {health.data.map((h) => {
        const samples = recent.current.get(h.id);
        const view = healthView(h, samples?.length ? Math.min(...samples) : null);
        return (
          <span
            key={h.id}
            title={[`${h.name} · ${h.host}`, ...view.details].join("\n")}
            className={cn(
              "inline-flex items-center gap-1.5 h-6 text-xs tabular-nums",
              view.level === "ok" ? "text-muted-foreground" : "text-foreground"
            )}
          >
            <span className={cn("size-2 rounded-full shrink-0", DOT[view.level])} />
            <span className="max-w-28 truncate">{h.name}</span>
            <span className={cn(view.level === "warn" && "text-warning")}>{view.text}</span>
            {h.unknownEffectCount > 0 && (
              <LucideTriangleAlert className="size-3.5 text-destructive shrink-0" />
            )}
          </span>
        );
      })}
      {down > 0 && (
        <span className="text-xs text-muted-foreground">
          Check {down === 1 ? "its" : "their"} power and WiFi
        </span>
      )}
    </div>
  );
};
