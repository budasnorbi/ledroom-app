import { useState, type ReactNode } from "react"
import { Loader2, Music2, RotateCw } from "lucide-react"

import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"

/** A frosted panel over the blurred artwork (iOS grouped list look). */
export function Glass({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[22px] bg-white/[0.08] ring-1 ring-white/10 ring-inset",
        className
      )}
    >
      {children}
    </div>
  )
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-2 px-4 text-[13px] font-medium tracking-wide text-white/55 uppercase">
      {children}
    </h2>
  )
}

export function ErrorNote({
  children,
  onRetry,
  retrying = false,
}: {
  children: ReactNode
  /** Shows a "Try again" button. */
  onRetry?: () => void
  retrying?: boolean
}) {
  return (
    <div
      role="alert"
      className="flex items-center gap-3 rounded-[18px] bg-red-500/15 px-4 py-3 text-[15px] text-red-100 ring-1 ring-red-300/25 ring-inset"
    >
      <div className="min-w-0 flex-1">{children}</div>
      {onRetry && (
        <button
          type="button"
          disabled={retrying}
          onClick={onRetry}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-[14px] font-semibold text-white transition active:scale-95 active:bg-white/25 disabled:opacity-60"
        >
          {retrying ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RotateCw className="size-4" />
          )}
          {t.retry}
        </button>
      )}
    </div>
  )
}

/** Cover art, or a soft tile with a note when there is none (or it fails to load). */
export function Artwork({
  src,
  className,
}: {
  src: string | null | undefined
  className?: string
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const show = src && failed !== src
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden bg-white/10",
        className
      )}
    >
      {show ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(src)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <Music2 className="size-1/2 max-h-6 max-w-6 text-white/50" />
      )}
    </span>
  )
}
