import { cn } from "@renderer/utils/cn";
import { LucideTriangleAlert } from "lucide-react";
import { FC } from "react";

/**
 * Shown in place of the waveform when a song or its audio could not be loaded:
 * what failed, why, and (when it may help) a way to try again.
 */
export const LoadError: FC<{
  title: string;
  detail?: string;
  onRetry?: () => void;
  className?: string;
}> = ({ title, detail, onRetry, className }) => (
  <div
    role="alert"
    className={cn("flex flex-col items-center justify-center h-40 gap-2 px-4 text-sm", className)}
  >
    <div className="flex items-center gap-2 font-medium text-destructive">
      <LucideTriangleAlert className="size-4 shrink-0" />
      {title}
    </div>
    {detail && (
      <div className="max-w-xl text-xs text-center break-words text-muted-foreground">{detail}</div>
    )}
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className="h-7 px-3 mt-1 text-xs border rounded-md cursor-pointer hover:bg-muted"
      >
        Try again
      </button>
    )}
  </div>
);

/** Bouncing level-meter bars: the app's loading indicator. */
export const EqualizerLoader: FC<{ bars?: number; className?: string }> = ({
  bars = 5,
  className
}) => (
  <div role="status" aria-label="Loading" className={cn("flex items-end gap-1 h-6", className)}>
    {Array.from({ length: bars }, (_, i) => (
      <span
        key={i}
        className="w-1 h-full origin-bottom rounded-full bg-primary animate-eq"
        // staggered so the bars move like a level meter, not in lockstep
        style={{ animationDelay: `${(i * 0.9) / bars - 0.9}s` }}
      />
    ))}
  </div>
);

/** Heights (0..1) of the placeholder waveform's bars: a fixed, music-like shape. */
const SKELETON_BARS = Array.from(
  { length: 96 },
  (_, i) =>
    0.25 + 0.45 * Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.11)) + (0.2 * ((i * 7) % 3)) / 3
);

/**
 * Placeholder for the waveform while a song loads: a shimmering waveform shape
 * with what is happening and, when known, how far it is.
 */
export const WaveformSkeleton: FC<{ label: string; percent?: number; className?: string }> = ({
  label,
  percent,
  className
}) => (
  <div className={cn("relative flex items-center overflow-hidden rounded-md h-40", className)}>
    <div className="flex items-center w-full h-24 gap-[3px] px-2">
      {SKELETON_BARS.map((h, i) => (
        <span key={i} className="flex-1 rounded-full bg-muted" style={{ height: `${h * 100}%` }} />
      ))}
    </div>
    {/* moving highlight over the bars */}
    <div className="absolute inset-0 animate-shimmer bg-[linear-gradient(100deg,transparent_30%,color-mix(in_oklab,var(--card)_70%,transparent)_50%,transparent_70%)] bg-size-[200%_100%]" />
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
      <div className="flex items-center gap-3 px-3 py-2 border rounded-lg shadow-sm bg-card/90">
        <EqualizerLoader className="h-5" />
        <span className="text-sm text-muted-foreground tabular-nums">
          {label}
          {percent !== undefined && ` ${Math.round(percent)} %`}
        </span>
      </div>
      {percent !== undefined && (
        <div className="w-48 h-1 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full transition-[width] duration-200 rounded-full bg-primary"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  </div>
);
