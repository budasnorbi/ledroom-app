import { useEffect, useState } from "react"
import { useInfiniteQuery, useMutation } from "@tanstack/react-query"
import { Loader2, Music2 } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, guestApi } from "@/lib/api"
import { t as L } from "@/lib/i18n"
import type { CatalogTrack, RequestResult } from "@/lib/types"

const PAGE = 30
/** A search starts at this many characters ("U2" still works); shorter shows the default list. */
export const MIN_SEARCH_CHARS = 2
/** Wait this long after the last keystroke before searching. */
const SEARCH_DEBOUNCE_MS = 350

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/**
 * The DJ's rekordbox collection matching what the guest types in the one box
 * (`text`); songs that fit what's playing come first.
 */
export function LibraryPanel({
  text,
  onDone,
}: {
  text: string
  onDone: (d: RequestResult) => void
}) {
  const typed = text.trim()
  const tooShort = typed.length > 0 && typed.length < MIN_SEARCH_CHARS
  // Too short: the default list (what fits now), no search per keystroke.
  const q = useDebounced(tooShort ? "" : typed, SEARCH_DEBOUNCE_MS)
  // typed but not searched yet (debounce running)
  const waiting = !tooShort && typed !== q

  const catalog = useInfiniteQuery({
    queryKey: ["catalog", q],
    queryFn: ({ pageParam, signal }) =>
      guestApi.catalog(q, pageParam, PAGE, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.tracks.length, 0)
      return loaded < last.total ? loaded : undefined
    },
    // the order follows the track on the decks
    refetchInterval: 30_000,
    placeholderData: (prev) => prev,
  })

  const send = useMutation({
    mutationFn: (id: string) => guestApi.requestTrack(id),
    onSuccess: (d) => {
      navigator.vibrate?.(40)
      onDone(d)
    },
  })

  const pages = catalog.data?.pages ?? []
  const ranked = pages[0]?.ranked ?? false
  const total = pages[0]?.total ?? 0
  const tracks = pages.flatMap((p) => p.tracks)

  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 px-1 text-sm font-semibold text-white/75">
        {q ? L.inLibrary : ranked ? L.fromLibraryFits : L.fromLibrary}
        {(waiting || catalog.isPlaceholderData) && (
          <Loader2 className="size-3.5 animate-spin" aria-label={L.searching} />
        )}
      </h2>
      {tooShort && (
        <p className="-mt-1 px-1 text-xs text-white/60">
          {L.minChars(MIN_SEARCH_CHARS)}
        </p>
      )}

      {send.isError && (
        <Alert
          variant="destructive"
          className="border-red-300/40 bg-red-950/60 text-red-100"
        >
          <AlertDescription className="text-red-100">
            {errorMessage(send.error)}
          </AlertDescription>
        </Alert>
      )}

      {catalog.isPending ? (
        <ul className="flex flex-col gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <li
              key={i}
              className="flex items-center gap-3 rounded-2xl bg-black/25 p-3"
            >
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-3/4 bg-white/15" />
                <Skeleton className="h-3 w-1/2 bg-white/15" />
              </div>
              <Skeleton className="h-10 w-20 rounded-lg bg-white/15" />
            </li>
          ))}
        </ul>
      ) : catalog.isError ? (
        <Alert className="border-white/15 bg-black/25 text-white">
          <AlertDescription className="text-white/90">
            {errorMessage(catalog.error)}
          </AlertDescription>
        </Alert>
      ) : tracks.length === 0 ? (
        <p className="rounded-2xl bg-black/20 px-4 py-4 text-center text-white/80">
          {q ? L.noneFound(q) : L.libraryEmpty}
        </p>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {tracks.map((t) => (
              <TrackRow
                key={t.id}
                t={t}
                pending={send.isPending && send.variables === t.id}
                disabled={send.isPending}
                onRequest={() => send.mutate(t.id)}
              />
            ))}
          </ul>
          {catalog.hasNextPage ? (
            <Button
              variant="ghost"
              className="h-12 text-white hover:bg-white/10 hover:text-white"
              disabled={catalog.isFetchingNextPage}
              onClick={() => catalog.fetchNextPage()}
            >
              {catalog.isFetchingNextPage && (
                <Loader2 className="size-4 animate-spin" />
              )}
              {L.showMore(total - tracks.length)}
            </Button>
          ) : null}
        </>
      )}
    </section>
  )
}

function TrackRow({
  t,
  pending,
  disabled,
  onRequest,
}: {
  t: CatalogTrack
  pending: boolean
  disabled: boolean
  onRequest: () => void
}) {
  return (
    <li className="flex items-center gap-3 rounded-2xl bg-black/25 p-3">
      <Music2 className="size-5 shrink-0 text-white/50" />
      <div className="min-w-0 flex-1">
        <div className="truncate leading-snug font-bold">{t.title}</div>
        {t.artist && (
          <div className="mt-0.5 truncate text-sm text-white/75">
            {t.artist}
          </div>
        )}
      </div>
      <Button
        className="h-10 shrink-0 px-4 text-[15px]"
        disabled={disabled}
        onClick={onRequest}
      >
        {pending ? <Loader2 className="size-4 animate-spin" /> : L.request}
      </Button>
    </li>
  )
}
