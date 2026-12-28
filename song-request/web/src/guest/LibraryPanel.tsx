import { useEffect, useRef, useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { ChevronRight, Loader2 } from "lucide-react"

import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, guestApi } from "@/lib/api"
import { t as L } from "@/lib/i18n"
import type { CatalogTrack } from "@/lib/types"
import { Artwork, ErrorNote, Glass, SectionTitle } from "@/guest/glass"

const PAGE = 30
/** Browsing loads the whole A-Z list in one go, so the A-Z index can jump to any letter. */
const ALL = 20000
const INDEX = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "#"]
/** Letter headers stop below the pinned search box when jumped to. */
const UNDER_SEARCH =
  "scroll-mt-[calc(max(0.5rem,env(safe-area-inset-top))+5rem)]"
/** A search starts at this many characters ("U2" still works); shorter shows the default list. */
export const MIN_SEARCH_CHARS = 2
/** Wait this long after the last keystroke before searching. */
const SEARCH_DEBOUNCE_MS = 350

export const coverUrl = (t: CatalogTrack) =>
  t.art ? `/api/cover/${encodeURIComponent(t.id)}` : null

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/**
 * The DJ's rekordbox collection: browsing, the whole library A-Z by title under letter headers,
 * with an iOS-style A-Z index on the right; a search (what the guest types in the one box,
 * `text`), the best matches first.
 */
export function LibraryPanel({
  text,
  onPick,
}: {
  text: string
  /** A tapped song: the page asks the guest to confirm before sending. */
  onPick: (t: CatalogTrack) => void
}) {
  const typed = text.trim()
  const tooShort = typed.length > 0 && typed.length < MIN_SEARCH_CHARS
  // Too short: the A-Z list, no search per keystroke.
  const q = useDebounced(tooShort ? "" : typed, SEARCH_DEBOUNCE_MS)
  // typed but not searched yet (debounce running)
  const waiting = !tooShort && typed !== q

  const catalog = useInfiniteQuery({
    queryKey: ["catalog", q],
    queryFn: ({ pageParam, signal }) =>
      guestApi.catalog(q, pageParam, q ? PAGE : ALL, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.tracks.length, 0)
      return last.tracks.length && loaded < last.total ? loaded : undefined
    },
    // songs played tonight drop out of the list
    refetchInterval: 30_000,
    placeholderData: (prev) => prev,
  })

  const pages = catalog.data?.pages ?? []
  // each song once: the ranking changes with the song playing, also between two pages
  const tracks = [
    ...new Map(pages.flatMap((p) => p.tracks).map((t) => [t.id, t])).values(),
  ]
  const browsing = !q
  // browsing: one group per index letter, in the server's A-Z order
  const groups: { letter: string; tracks: CatalogTrack[] }[] = []
  if (browsing)
    for (const t of tracks) {
      const letter = t.letter ?? "#"
      if (groups.at(-1)?.letter !== letter) groups.push({ letter, tracks: [] })
      groups.at(-1)!.tracks.push(t)
    }
  const row = (t: CatalogTrack) => (
    <TrackRow key={t.id} t={t} onPick={() => onPick(t)} />
  )

  // Scrolling near the end loads the next page.
  const endRef = useRef<HTMLDivElement>(null)
  const {
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  } = catalog
  useEffect(() => {
    const el = endRef.current
    // a failed page waits for "Try again" instead of asking again in a loop
    if (!el || !hasNextPage || isFetchingNextPage || isFetchNextPageError)
      return
    const io = new IntersectionObserver(
      ([e]) => e.isIntersecting && fetchNextPage(),
      { rootMargin: "400px" }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage])

  return (
    <section className="flex flex-col gap-2">
      <SectionTitle>
        {q ? L.inLibrary : L.fromLibrary}
        {(waiting || catalog.isPlaceholderData) && (
          <Loader2 className="size-3.5 animate-spin" aria-label={L.searching} />
        )}
      </SectionTitle>
      {tooShort && (
        <p className="px-4 text-[13px] text-white/55">
          {L.minChars(MIN_SEARCH_CHARS)}
        </p>
      )}

      {catalog.isPending ? (
        <Glass>
          <ul>
            {Array.from({ length: 7 }, (_, i) => (
              <li key={i} className="flex items-center gap-3 px-3 py-2.5">
                <Skeleton className="size-12 rounded-[10px] bg-white/10" />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-3.5 w-3/4 bg-white/10" />
                  <Skeleton className="h-3 w-1/3 bg-white/10" />
                </div>
              </li>
            ))}
          </ul>
        </Glass>
      ) : catalog.isError && tracks.length === 0 ? (
        <ErrorNote
          onRetry={() => void catalog.refetch()}
          retrying={catalog.isFetching}
        >
          {errorMessage(catalog.error)}
        </ErrorNote>
      ) : tracks.length === 0 ? (
        <Glass className="px-4 py-6 text-center text-[15px] text-white/70">
          {q ? L.noneFound(q) : L.libraryEmpty}
        </Glass>
      ) : browsing ? (
        <>
          {groups.map((g) => (
            <div key={g.letter} className="flex flex-col gap-1">
              <h3
                id={`letter-${g.letter}`}
                className={`px-4 pt-2 text-[15px] font-semibold text-white/55 ${UNDER_SEARCH}`}
              >
                {g.letter}
              </h3>
              <Glass>
                <ul>{g.tracks.map(row)}</ul>
              </Glass>
            </div>
          ))}
          <AlphaIndex present={new Set(groups.map((g) => g.letter))} />
        </>
      ) : (
        <Glass>
          <ul>{tracks.map(row)}</ul>
          <div ref={endRef} />
          {isFetchingNextPage && (
            <div className="flex justify-center py-3">
              <Loader2 className="size-5 animate-spin text-white/60" />
            </div>
          )}
          {isFetchNextPageError && !isFetchingNextPage && (
            <div className="p-2">
              <ErrorNote onRetry={() => void fetchNextPage()}>
                {errorMessage(catalog.error)}
              </ErrorNote>
            </div>
          )}
        </Glass>
      )}
    </section>
  )
}

/**
 * The A-Z index on the right edge, like iOS Contacts: tap or slide a finger along it to jump to
 * a letter (a letter without songs jumps to the next one that has some).
 */
function AlphaIndex({ present }: { present: Set<string> }) {
  const last = useRef("")
  const jump = (x: number, y: number) => {
    const letter = (document.elementFromPoint(x, y) as HTMLElement | null)
      ?.dataset.letter
    if (!letter || letter === last.current) return
    last.current = letter
    const target = INDEX.slice(INDEX.indexOf(letter)).find((l) =>
      present.has(l)
    )
    document
      .getElementById(`letter-${target}`)
      ?.scrollIntoView({ block: "start" })
  }
  return (
    <nav
      aria-label="A-Z"
      // below the search box where it is on an unscrolled page: it covers what is behind it
      className="fixed top-[calc(max(1.5rem,env(safe-area-inset-top))+11.5rem)] right-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 flex w-6 touch-none flex-col items-center justify-center"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        last.current = ""
        jump(e.clientX, e.clientY)
      }}
      onPointerMove={(e) => e.buttons && jump(e.clientX, e.clientY)}
    >
      {INDEX.map((l) => (
        <span
          key={l}
          data-letter={l}
          className="w-full py-px text-center text-[min(11px,1.6svh)] leading-[1.15] font-semibold text-sky-400"
        >
          {l}
        </span>
      ))}
    </nav>
  )
}

function TrackRow({ t, onPick }: { t: CatalogTrack; onPick: () => void }) {
  return (
    <li className="relative after:absolute after:right-0 after:bottom-0 after:left-[72px] after:h-px after:bg-white/10 last:after:hidden">
      <button
        type="button"
        onClick={onPick}
        aria-label={`${L.request}: ${t.artist ? `${t.artist} - ` : ""}${t.title}`}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left disabled:opacity-60"
      >
        <Artwork src={coverUrl(t)} className="size-12 rounded-[10px]" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[16px] leading-snug font-semibold break-words">
            {t.title}
          </span>
          {t.artist && (
            <span className="mt-0.5 block truncate text-[14px] text-white/60">
              {t.artist}
            </span>
          )}
        </span>
        <span className="flex size-11 shrink-0 items-center justify-center text-white/50">
          <ChevronRight className="size-5" />
        </span>
      </button>
    </li>
  )
}
