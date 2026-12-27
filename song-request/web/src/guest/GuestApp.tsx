import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  useMutation,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query"
import { toast, Toaster } from "sonner"
import { ClipboardPaste, Loader2, PauseCircle, Search, X } from "lucide-react"

import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, errorStatus, guestApi, isPaused } from "@/lib/api"
import { t } from "@/lib/i18n"
import {
  SOURCE_LABELS,
  type CatalogTrack,
  type Preview,
  type RequestResult,
  type Source,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { BrandIcon } from "@/guest/brand-icons"
import { findLink } from "@/guest/find-link"
import { Artwork, ErrorNote, Glass, SectionTitle } from "@/guest/glass"
import { coverUrl, LibraryPanel } from "@/guest/LibraryPanel"

const APPS: { source: Source; href: string }[] = [
  { source: "youtube", href: "https://m.youtube.com/" },
  { source: "spotify", href: "https://open.spotify.com/search" },
  { source: "apple", href: "https://music.apple.com/search" },
  { source: "soundcloud", href: "https://m.soundcloud.com/" },
]

// Browsers only allow reading the clipboard on HTTPS (the public address). On plain http (WiFi mode)
// guests long-press the input and tap Paste instead.
const canReadClipboard =
  typeof navigator !== "undefined" &&
  !!navigator.clipboard?.readText &&
  window.isSecureContext

/** The big white capsule for the one main action on a screen. */
const primaryButton =
  "flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-white text-[17px] font-semibold text-black transition active:scale-[0.98] active:bg-white/85 disabled:opacity-40"
const secondaryButton =
  "flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-white/[0.12] text-[17px] font-semibold text-white ring-1 ring-white/10 transition ring-inset active:scale-[0.98] active:bg-white/20"

/** Actions pinned to the bottom of the screen (thumb reach, no scrolling); the spacer keeps the page's end clear of it. */
function BottomBar({ children }: { children: ReactNode }) {
  return (
    <>
      <div aria-hidden className="h-[60px] shrink-0" />
      <div className="fixed inset-x-0 bottom-0 z-30 mx-auto flex max-w-md gap-3 bg-[#140d1c] px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {children}
      </div>
    </>
  )
}

/**
 * One box for everything: a pasted YouTube / Spotify / Apple Music / SoundCloud
 * link goes to the link flow (preview, send); anything else typed searches the
 * DJ's library (when LEDroom shares one). The server decides what happens to
 * each link.
 */
export function GuestApp() {
  const [text, setText] = useState("")
  const [hint, setHint] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)
  // The search box is pinned once the marker at its natural top has scrolled out above the
  // screen. Watched with an IntersectionObserver: a render only when that flips, not per scroll.
  // Pinned, the box is position: fixed (a same-height spacer keeps its place): iOS Safari moves a
  // sticky box a frame late after a jump (the A-Z index), so the list showed where the box was.
  const [pinMarker, setPinMarker] = useState<HTMLDivElement | null>(null)
  const [pinned, setPinned] = useState(false)
  const barRef = useRef<HTMLDivElement>(null)
  const [barHeight, setBarHeight] = useState(0)
  useEffect(() => {
    if (!pinMarker) return
    const io = new IntersectionObserver(([e]) => {
      const now = !e.isIntersecting && e.boundingClientRect.top < 0
      if (now && barRef.current) setBarHeight(barRef.current.offsetHeight)
      setPinned(now)
    })
    io.observe(pinMarker)
    return () => io.disconnect()
  }, [pinMarker])
  const sendRef = useRef<HTMLButtonElement>(null)

  const link = findLink(text)
  // A song tapped in the DJ's library: shown with a Send button first, like a pasted link,
  // so a stray tap while scrolling sends nothing.
  const [picked, setPicked] = useState<CatalogTrack | null>(null)
  const listScroll = useRef(0)
  /** The link taken last: still on the clipboard, it is not taken again by itself. */
  const lastLink = useRef<string | null>(null)

  // The DJ's pause switch.
  const info = useQuery({
    queryKey: ["info"],
    queryFn: ({ signal }) => guestApi.info(signal),
    refetchInterval: 15_000,
  })
  const paused = !!info.data?.paused

  // The DJ's library, when LEDroom shares one (404 otherwise: links only). Asked again after a pause.
  const catalogProbe = useQuery({
    queryKey: ["catalog-available", paused],
    queryFn: ({ signal }) => guestApi.catalog("", 0, 1, signal),
    // a 404 (no library) stays links-only; a 503 while the library loads is asked again
    retry: (n, err) => n < 1 && errorStatus(err) !== 404,
    refetchInterval: (q) =>
      q.state.status === "error" && errorStatus(q.state.error) !== 404
        ? 60_000
        : false,
    staleTime: Infinity,
    enabled: !paused,
  })
  const hasLibrary = catalogProbe.isSuccess
  // the DJ shares a library but it could not be loaded (unreachable, 503, rate limit): offer a retry
  const libraryFailed =
    catalogProbe.isError && errorStatus(catalogProbe.error) !== 404

  const preview = useQuery({
    queryKey: ["preview", link],
    queryFn: ({ signal }) => guestApi.preview(link!, signal),
    enabled: !!link && !paused,
    staleTime: 5 * 60_000,
  })

  /** A sent song: a toast with its cover; the list stays, so the guest can pick more. */
  function finished(d: RequestResult, cover: string | null) {
    navigator.vibrate?.(40)
    const title =
      d.duplicate || /already/i.test(d.message) ? t.alreadyThere : t.gotIt
    toast.custom(() => (
      <Glass className="flex w-[min(calc(100vw-2rem),24rem)] items-center gap-3 bg-[#2a2433] p-3 text-white">
        <Artwork src={cover} className="size-12 rounded-[10px]" />
        <div className="min-w-0">
          <p className="text-[16px] font-semibold">{title}</p>
          <p className="text-[14px] text-white/70">{d.message}</p>
        </div>
      </Glass>
    ))
  }

  const send = useMutation({
    // without a connection it fails at once: waiting for one, it would go out later,
    // also after the guest went back
    networkMode: "always",
    mutationFn: (song: string | CatalogTrack) =>
      typeof song === "string"
        ? guestApi.request(song)
        : guestApi.requestTrack(song.id),
    // going back to the list is each send's own callback: a guest who already went on
    // to another song (send.reset()) keeps that one
    onSuccess: (d, song) =>
      finished(
        d,
        typeof song === "string"
          ? (preview.data?.thumb ?? null)
          : coverUrl(song)
      ),
    onError: (err) => {
      if (isPaused(err)) return void info.refetch() // the page shows the paused notice
      navigator.vibrate?.([40, 60, 40])
      toast.custom(
        () => (
          <Glass className="w-[min(calc(100vw-2rem),24rem)] bg-[#3a1f2a] p-3 text-white">
            <p className="text-[16px] font-semibold">{t.notSent}</p>
            <p className="text-[14px] text-white/70">{errorMessage(err)}</p>
          </Glass>
        ),
        { duration: 6000 }
      )
    },
  })

  const previewStatus = errorStatus(preview.error)
  // No preview to be had (no answer, too many asked for, server trouble): says nothing about
  // the song, so let the server decide when sending.
  const previewUnreachable =
    preview.isError &&
    (previewStatus === undefined ||
      previewStatus === 429 ||
      previewStatus >= 500)
  // too long, already on the list, or refused (a playlist, an album): the preview says so,
  // and there is nothing to send
  const nothingToSend =
    (preview.isSuccess &&
      (preview.data.tooLong || preview.data.alreadyRequested)) ||
    (preview.isError && !previewUnreachable)
  const canSend =
    !!link &&
    !send.isPending &&
    ((preview.isSuccess && !nothingToSend) || previewUnreachable)

  function pick(track: CatalogTrack) {
    listScroll.current = window.scrollY
    send.reset()
    setPicked(track)
    window.scrollTo(0, 0)
  }

  /** Back where the guest was in the list. */
  function backToList() {
    setPicked(null)
    send.reset()
    requestAnimationFrame(() => window.scrollTo(0, listScroll.current))
  }

  function handleText(value: string, focusSend = false) {
    send.reset()
    setPicked(null)
    const found = findLink(value)
    if (found) lastLink.current = found
    // Show the clean link instead of the whole shared text.
    setText(found ?? value)
    // With a library, plain words are a search; without one only links work.
    setHint(!hasLibrary && !found && value.trim() ? t.notALink : "")
    if (found && focusSend) setTimeout(() => sendRef.current?.focus(), 0)
  }

  async function pasteFromClipboard() {
    if (canReadClipboard) {
      try {
        const clip = await navigator.clipboard.readText()
        if (clip.trim()) return handleText(clip, true)
        setHint(t.clipboardEmpty)
        return
      } catch {
        /* permission denied: fall through to manual paste */
      }
    }
    inputRef.current?.focus()
    inputRef.current?.select()
    setHint(t.longPressAbove)
  }

  function reset() {
    setText("")
    setHint("")
    setPicked(null)
    send.reset()
  }

  // Coming back from the music app: if the browser already allows clipboard reads
  // (Android Chrome after the first Paste), pick up the copied link automatically.
  useEffect(() => {
    if (!canReadClipboard) return
    const onVisible = async () => {
      if (document.visibilityState !== "visible" || inputRef.current?.value)
        return
      try {
        const perm = await navigator.permissions.query({
          name: "clipboard-read" as PermissionName,
        })
        if (perm.state !== "granted") return
        const clip = await navigator.clipboard.readText()
        const found = findLink(clip)
        if (found && found !== lastLink.current) handleText(clip)
      } catch {
        /* not supported (iOS / Firefox): guest taps Paste */
      }
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => document.removeEventListener("visibilitychange", onVisible)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const linkHelp = (
    <section id="any-song" className="flex scroll-mt-24 flex-col gap-2">
      {hasLibrary && <SectionTitle>{t.anySong}</SectionTitle>}
      <Glass>
        <ol className="flex flex-col">
          {[
            t.step1,
            <>
              {t.step2a}
              <b className="font-semibold">{t.share}</b> →{" "}
              <b className="font-semibold">{t.copyLink}</b>
            </>,
            t.step3,
          ].map((step, i) => (
            <li
              key={i}
              className="relative flex items-start gap-3 px-4 py-3 text-[15px] after:absolute after:right-0 after:bottom-0 after:left-[52px] after:h-px after:bg-white/10 last:after:hidden"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-white/15 text-[13px] font-semibold">
                {i + 1}
              </span>
              <span className="pt-0.5 text-white/90">{step}</span>
            </li>
          ))}
        </ol>
      </Glass>
      <div className="grid grid-cols-4 gap-2">
        {APPS.map((app) => (
          <a
            key={app.source}
            href={app.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={SOURCE_LABELS[app.source]}
            title={SOURCE_LABELS[app.source]}
            className="flex aspect-square items-center justify-center rounded-[20px] bg-white/[0.08] ring-1 ring-white/10 transition ring-inset active:scale-95 active:bg-white/15"
          >
            <BrandIcon source={app.source} className="size-9 text-white/90" />
          </a>
        ))}
      </div>
    </section>
  )

  // Until the pause switch and the library answer, the page doesn't know its layout (library list
  // or links only): a spinner instead of a frame of the wrong one.
  if (info.isLoading || catalogProbe.isLoading) {
    return (
      <div className="flex min-h-svh items-center justify-center">
        <Loader2
          className="size-8 animate-spin text-white/70"
          aria-label={t.searching}
        />
      </div>
    )
  }

  // the same conditions that render <BottomBar> below
  const barShown = !paused && (!!picked || (!!link && !nothingToSend))
  // a song's page (picked or pasted): one screen tall, its card fills what the bar leaves;
  // taller where that is too little for the text (a phone on its side, large text)
  const songPage = !paused && (!!picked || !!link)
  const toastBottom = barShown
    ? "calc(5.5rem + env(safe-area-inset-bottom))"
    : "max(1rem, env(safe-area-inset-bottom))"

  return (
    <div
      className={cn(
        "isolate min-h-svh text-white",
        songPage && "flex flex-col"
      )}
    >
      {/* the status bar area beside the notch: always dark, the list never shows through it */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-20 h-[env(safe-area-inset-top)] bg-[#140d1c]" />
      <Toaster
        position="bottom-center"
        // above the bottom action bar (Back / Send) while it shows, else at the bottom
        offset={{ bottom: toastBottom }}
        mobileOffset={{ bottom: toastBottom }}
        duration={3500}
      />
      <main
        className={cn(
          "mx-auto flex w-full max-w-md flex-col gap-5 px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]",
          songPage && "flex-1"
        )}
      >
        <header className="relative px-1 pt-2">
          {/* where the search box starts (main's gap below the header) */}
          <div
            ref={setPinMarker}
            className="absolute inset-x-0 -bottom-5 h-px"
          />
          <h1 className="text-[34px] leading-tight font-bold tracking-tight">
            {t.title}
          </h1>
          {!paused && !!info.data?.perGuest && (
            <p className="mt-1 text-white/60">
              {t.limit(info.data.perGuest, info.data.windowMin)}
            </p>
          )}
        </header>
        {/* the search box stays at the top while the list scrolls under it (sticky, then fixed) */}
        {!paused && (
          <>
            {pinned && <div aria-hidden style={{ height: barHeight }} />}
            <div
              ref={barRef}
              className={cn(
                "z-30 px-6 pt-[max(0.5rem,env(safe-area-inset-top))] pb-5",
                pinned
                  ? "fixed inset-x-0 top-0 mx-auto max-w-md"
                  : "sticky top-0 -mx-6"
              )}
            >
              {/* plain solid backing: the list never shows through behind the box */}
              <div className="absolute inset-0 bg-[#140d1c]" />
              {/* while pinned, a fade below it: list rows dissolve into the box instead of a hard cut */}
              {pinned && (
                <div
                  className="pointer-events-none absolute inset-x-0 top-full h-14"
                  style={{
                    background: "linear-gradient(#140d1c, transparent)",
                  }}
                />
              )}
              <div className="relative">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-4 z-10 size-5 -translate-y-1/2 text-white/70" />
                    <input
                      ref={inputRef}
                      // iOS Safari scrolls a tapped input "into view" from where it would sit
                      // unpinned, so the pinned box left the screen and slid back: focus it
                      // ourselves without scrolling (a tap while focused works as usual)
                      onTouchEnd={(e) => {
                        if (document.activeElement === e.currentTarget) return
                        e.preventDefault()
                        e.currentTarget.focus({ preventScroll: true })
                      }}
                      value={text}
                      onChange={(e) => handleText(e.target.value)}
                      onPaste={(e) => {
                        const pasted = e.clipboardData.getData("text")
                        if (pasted) {
                          e.preventDefault()
                          handleText(pasted)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && canSend)
                          send.mutate(preview.data?.url ?? link!, {
                            onSuccess: reset,
                          })
                      }}
                      type="text"
                      inputMode={hasLibrary ? "search" : "url"}
                      enterKeyHint={link ? "send" : "search"}
                      autoComplete="off"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-label={hasLibrary ? t.searchOrPaste : t.pasteLink}
                      placeholder={
                        hasLibrary
                          ? t.searchOrPaste
                          : canReadClipboard
                            ? t.pasteLink
                            : t.longPressPaste
                      }
                      className="h-12 w-full rounded-full bg-white/[0.16] pr-11 pl-12 text-[17px] text-white ring-1 ring-white/10 transition outline-none ring-inset placeholder:text-white/50 focus:bg-white/20 focus:ring-white/25"
                    />
                    {text && (
                      <button
                        type="button"
                        aria-label={t.clear}
                        className="absolute top-1/2 right-2 z-10 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-white/60 active:bg-white/10"
                        onClick={() => {
                          reset()
                          inputRef.current?.focus()
                        }}
                      >
                        <X className="size-[18px]" />
                      </button>
                    )}
                  </div>
                  {canReadClipboard && !text && (
                    <button
                      type="button"
                      aria-label={t.paste}
                      title={t.paste}
                      className="flex size-12 shrink-0 items-center justify-center rounded-full bg-white/[0.16] ring-1 ring-white/10 transition ring-inset active:scale-95 active:bg-white/25"
                      onClick={pasteFromClipboard}
                    >
                      <ClipboardPaste className="size-5" />
                    </button>
                  )}
                </div>
                {hint && (
                  <p className="mx-auto mt-2 w-fit rounded-full bg-black/40 px-3 py-1.5 text-center text-[13px] text-white/85">
                    {hint}
                  </p>
                )}
              </div>
            </div>
          </>
        )}

        {paused ? (
          <Glass className="flex flex-col items-center gap-3 px-6 py-10 text-center">
            <PauseCircle className="size-14 text-white/80" strokeWidth={1.5} />
            <h2 className="text-[22px] font-bold">{t.pausedTitle}</h2>
            <p className="text-white/70">{t.pausedText}</p>
          </Glass>
        ) : (
          <section className={cn("flex flex-col gap-5", songPage && "flex-1")}>
            {picked ? (
              <>
                <PickedCard track={picked} />
                <BottomBar>
                  <button
                    type="button"
                    className={cn(secondaryButton, "flex-1")}
                    onClick={backToList}
                  >
                    {t.back}
                  </button>
                  <button
                    type="button"
                    disabled={send.isPending}
                    className={cn(primaryButton, "flex-1")}
                    onClick={() =>
                      send.mutate(picked, { onSuccess: backToList })
                    }
                  >
                    {send.isPending && (
                      <Loader2 className="size-5 animate-spin" />
                    )}
                    {t.send}
                  </button>
                </BottomBar>
              </>
            ) : link || !hasLibrary ? (
              <>
                {link && <PreviewCard query={preview} />}
                {link && !nothingToSend && (
                  <BottomBar>
                    <button
                      type="button"
                      className={cn(secondaryButton, "flex-1")}
                      onClick={reset}
                    >
                      {t.back}
                    </button>
                    <button
                      ref={sendRef}
                      type="button"
                      disabled={!canSend}
                      className={cn(primaryButton, "flex-1")}
                      onClick={() =>
                        send.mutate(preview.data?.url ?? link, {
                          onSuccess: reset,
                        })
                      }
                    >
                      {send.isPending && (
                        <Loader2 className="size-5 animate-spin" />
                      )}
                      {t.send}
                    </button>
                  </BottomBar>
                )}
                {!link && libraryFailed && (
                  <ErrorNote
                    onRetry={() => void catalogProbe.refetch()}
                    retrying={catalogProbe.isFetching}
                  >
                    {errorMessage(catalogProbe.error)}
                  </ErrorNote>
                )}
                {!link && linkHelp}
              </>
            ) : (
              <>
                {/* browsing: how to ask for any song comes first; a search keeps its results on top */}
                {!text.trim() && linkHelp}
                <LibraryPanel text={text} onPick={pick} />
                {!!text.trim() && linkHelp}
              </>
            )}
          </section>
        )}
      </main>
    </div>
  )
}

function PickedCard({ track }: { track: CatalogTrack }) {
  return (
    <Glass className="flex flex-1 animate-in flex-col p-3 fade-in">
      {/* the cover takes the height the text and the Back / Send bar leave (cropped to fit) */}
      <Artwork
        src={coverUrl(track)}
        className="min-h-24 w-full flex-1 rounded-[14px]"
      />
      <div className="shrink-0 px-1 pt-3 pb-1">
        <div className="line-clamp-2 text-[17px] leading-snug font-semibold">
          {track.title}
        </div>
        {track.artist && (
          <div className="mt-1 truncate text-[15px] text-white/60">
            {track.artist}
          </div>
        )}
        <div className="mt-2 text-[13px] text-white/50">{t.fromLibrary}</div>
      </div>
    </Glass>
  )
}

function PreviewCard({ query }: { query: UseQueryResult<Preview> }) {
  const status = errorStatus(query.error)

  if (query.isPending) {
    return (
      <Glass className="flex flex-1 flex-col p-3">
        <Skeleton className="min-h-24 w-full flex-1 rounded-[14px] bg-white/10" />
        <Skeleton className="mt-3 h-4 w-4/5 bg-white/10" />
        <Skeleton className="mt-2 mb-1 h-3 w-1/3 bg-white/10" />
      </Glass>
    )
  }

  if (query.isError) {
    // Offline preview: nothing to show, sending still works.
    if (status === undefined) return null
    return <ErrorNote>{errorMessage(query.error, t.notFound)}</ErrorNote>
  }

  const d = query.data
  return (
    <Glass className="flex flex-1 animate-in flex-col p-3 fade-in">
      {/* the picture takes the height the text and the Back / Send bar leave (cropped to fit) */}
      <Artwork
        src={d.thumb}
        className="min-h-24 w-full flex-1 rounded-[14px]"
      />
      <div className="shrink-0 px-1 pt-3 pb-1">
        <div className="line-clamp-2 text-[17px] leading-snug font-semibold">
          {d.title || t.sourceSong(SOURCE_LABELS[d.source])}
        </div>
        <div className="mt-1 flex items-center gap-1.5 text-[15px] text-white/60">
          <BrandIcon
            source={d.source}
            className="size-4 shrink-0 text-white/70"
          />
          <span className="truncate">{d.author}</span>
        </div>
        {d.tooLong ? (
          <div className="mt-2 text-[14px] text-amber-200">{t.tooLong}</div>
        ) : d.alreadyRequested ? (
          <div className="mt-2 text-[14px] text-amber-200">{t.onTheList}</div>
        ) : null}
      </div>
    </Glass>
  )
}
