import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, type UseQueryResult } from "@tanstack/react-query"
import { ClipboardPaste, Loader2, PartyPopper, PauseCircle, Search, Send, X } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, errorStatus, guestApi, isPaused } from "@/lib/api"
import { t } from "@/lib/i18n"
import { SOURCE_LABELS, type Preview, type RequestResult } from "@/lib/types"
import { cn } from "@/lib/utils"
import { findLink } from "@/guest/find-link"
import { LibraryPanel } from "@/guest/LibraryPanel"

const APPS = [
  { name: "YouTube", href: "https://m.youtube.com/", className: "bg-[#ff0033] hover:bg-[#ff0033]/85" },
  { name: "Spotify", href: "https://open.spotify.com/search", className: "bg-[#1db954] hover:bg-[#1db954]/85" },
  { name: "Apple Music", href: "https://music.apple.com/search", className: "bg-[#fa2d48] hover:bg-[#fa2d48]/85" },
  { name: "SoundCloud", href: "https://m.soundcloud.com/", className: "bg-[#ff5500] hover:bg-[#ff5500]/85" },
]

// Browsers only allow reading the clipboard on HTTPS (the public address). On plain http (WiFi mode)
// guests long-press the input and tap Paste instead.
const canReadClipboard =
  typeof navigator !== "undefined" && !!navigator.clipboard?.readText && window.isSecureContext

/**
 * One box for everything: a pasted YouTube / Spotify / Apple Music / SoundCloud
 * link goes to the link flow (preview, send); anything else typed searches the
 * DJ's library (when LEDroom shares one). The server decides what happens to
 * each link.
 */
export function GuestApp() {
  const [text, setText] = useState("")
  const [hint, setHint] = useState("")
  const [done, setDone] = useState<{ title: string; message: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const sendRef = useRef<HTMLButtonElement>(null)

  const link = findLink(text)

  // The party's name and the DJ's pause switch.
  const info = useQuery({
    queryKey: ["info"],
    queryFn: ({ signal }) => guestApi.info(signal),
    refetchInterval: 15_000,
  })
  const party = info.data?.party ?? ""
  const paused = !!info.data?.paused

  // The DJ's library, when LEDroom shares one (404 otherwise: links only). Asked again after a pause.
  const catalogProbe = useQuery({
    queryKey: ["catalog-available", paused],
    queryFn: ({ signal }) => guestApi.catalog("", 0, 1, signal),
    // a 404 (no library) stays links-only; a 503 while the library loads is asked again
    retry: (n, err) => n < 1 && errorStatus(err) !== 404,
    refetchInterval: (q) => (q.state.status === "error" && errorStatus(q.state.error) !== 404 ? 60_000 : false),
    staleTime: Infinity,
    enabled: !paused,
  })
  const hasLibrary = catalogProbe.isSuccess

  const preview = useQuery({
    queryKey: ["preview", link],
    queryFn: ({ signal }) => guestApi.preview(link!, signal),
    enabled: !!link && !paused,
    staleTime: 5 * 60_000,
  })

  function finished(d: RequestResult) {
    navigator.vibrate?.(40)
    setDone({ title: d.duplicate || /already|már/i.test(d.message) ? t.alreadyThere : t.gotIt, message: d.message })
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const send = useMutation({
    mutationFn: (url: string) => guestApi.request(url),
    onSuccess: finished,
    onError: (err) => {
      if (isPaused(err)) void info.refetch()
    },
  })

  const previewStatus = errorStatus(preview.error)
  // Offline preview (no answer at all): let the server decide when sending.
  const previewUnreachable = preview.isError && previewStatus === undefined
  const canSend =
    !!link && !send.isPending && ((preview.isSuccess && !preview.data.tooLong) || previewUnreachable)

  function handleText(value: string, focusSend = false) {
    send.reset()
    const found = findLink(value)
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
    setDone(null)
    setText("")
    setHint("")
    send.reset()
  }

  // Coming back from the music app: if the browser already allows clipboard reads
  // (Android Chrome after the first Paste), pick up the copied link automatically.
  useEffect(() => {
    if (!canReadClipboard) return
    const onVisible = async () => {
      if (document.visibilityState !== "visible" || inputRef.current?.value) return
      try {
        const perm = await navigator.permissions.query({ name: "clipboard-read" as PermissionName })
        if (perm.state !== "granted") return
        const clip = await navigator.clipboard.readText()
        if (findLink(clip)) handleText(clip)
      } catch {
        /* not supported (iOS / Firefox): guest taps Paste */
      }
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => document.removeEventListener("visibilitychange", onVisible)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const linkHelp = (
    <section className="flex flex-col gap-3">
      {hasLibrary && <h2 className="px-1 text-sm font-semibold text-white/75">{t.anySong}</h2>}
      <ol className="flex flex-col gap-2.5 rounded-2xl bg-black/20 p-4 text-[15px]">
        {[
          t.step1,
          <>
            {t.step2a}
            <b>{t.share}</b> → <b>{t.copyLink}</b>
          </>,
          t.step3,
        ].map((step, i) => (
          <li key={i} className="flex items-start gap-3">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold">
              {i + 1}
            </span>
            <span className="pt-0.5">{step}</span>
          </li>
        ))}
      </ol>
      <div className="grid grid-cols-2 gap-2">
        {APPS.map((app) => (
          <Button key={app.name} asChild className={cn("h-12 text-[15px] font-semibold text-white", app.className)}>
            <a href={app.href} target="_blank" rel="noopener noreferrer">
              {app.name}
            </a>
          </Button>
        ))}
      </div>
    </section>
  )

  return (
    <div className="min-h-svh bg-linear-160 from-[#2a0845] via-[#3d1670] to-[#6441a5] text-white">
      <main className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 pt-[max(2rem,env(safe-area-inset-top))] pb-10">
        <header className="text-center">
          <h1 className="text-3xl font-bold tracking-tight">🎵 {t.title}</h1>
          <p className="mt-1 text-white/75">{party || t.subtitle}</p>
        </header>

        {paused ? (
          <section className="flex flex-col items-center gap-3 rounded-2xl bg-black/25 p-8 text-center backdrop-blur">
            <PauseCircle className="size-14 text-[#ffd36b]" />
            <h2 className="text-2xl font-bold">{t.pausedTitle}</h2>
            <p className="text-white/80">{t.pausedText}</p>
          </section>
        ) : done ? (
          <section className="flex flex-col items-center gap-4 rounded-2xl bg-black/25 p-8 text-center backdrop-blur">
            <PartyPopper className="size-16 text-[#ffd36b]" />
            <h2 className="text-2xl font-bold">{done.title}</h2>
            <p className="text-white/80">{done.message}</p>
            <Button size="lg" className="mt-2 h-14 w-full text-base" onClick={reset}>
              {t.another}
            </Button>
          </section>
        ) : (
          <section className="flex flex-col gap-4">
            <div className="relative">
              {hasLibrary && (
                <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-neutral-500" />
              )}
              <Input
                ref={inputRef}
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
                  if (e.key === "Enter" && canSend) send.mutate(preview.data?.url ?? link!)
                }}
                type="text"
                inputMode={hasLibrary ? "search" : "url"}
                enterKeyHint={link ? "send" : "search"}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-label={hasLibrary ? t.searchOrPaste : t.pasteLink}
                placeholder={hasLibrary ? t.searchOrPaste : canReadClipboard ? t.pasteLink : t.longPressPaste}
                className={cn(
                  "h-14 rounded-xl border-2 bg-white pr-24 text-[17px] text-neutral-900 placeholder:text-neutral-500",
                  hasLibrary && "pl-12",
                  !hasLibrary && !canReadClipboard && "h-18 border-dashed border-primary text-lg"
                )}
              />
              {text ? (
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={t.clear}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800"
                  onClick={() => {
                    reset()
                    inputRef.current?.focus()
                  }}
                >
                  <X className="size-5" />
                </Button>
              ) : (
                canReadClipboard && (
                  <Button
                    size="sm"
                    className="absolute top-1/2 right-2 h-10 -translate-y-1/2 px-3"
                    onClick={pasteFromClipboard}
                  >
                    <ClipboardPaste className="size-4" /> {t.paste}
                  </Button>
                )
              )}
            </div>

            {hint && <p className="-mt-2 text-center text-sm text-white/80">{hint}</p>}

            {link || !hasLibrary ? (
              <>
                {link && <PreviewCard query={preview} />}
                <Button
                  ref={sendRef}
                  size="lg"
                  disabled={!canSend}
                  className="h-14 text-base shadow-lg shadow-primary/30"
                  onClick={() => send.mutate(preview.data?.url ?? link!)}
                >
                  {send.isPending ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />}
                  {t.send}
                </Button>
                {send.isError && (
                  <Alert variant="destructive" className="border-red-300/40 bg-red-950/60 text-red-100">
                    <AlertDescription className="text-red-100">{errorMessage(send.error)}</AlertDescription>
                  </Alert>
                )}
                {!link && linkHelp}
              </>
            ) : (
              <>
                <LibraryPanel text={text} onDone={finished} />
                {linkHelp}
              </>
            )}
          </section>
        )}
      </main>
    </div>
  )
}

function PreviewCard({ query }: { query: UseQueryResult<Preview> }) {
  const status = errorStatus(query.error)

  if (query.isPending) {
    return (
      <div className="flex items-center gap-3 rounded-2xl bg-black/25 p-2.5">
        <Skeleton className="aspect-video w-28 shrink-0 rounded-lg bg-white/15" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-4 w-4/5 bg-white/15" />
          <Skeleton className="h-3 w-1/2 bg-white/15" />
        </div>
      </div>
    )
  }

  if (query.isError) {
    // Offline preview: nothing to show, sending still works.
    if (status === undefined) return null
    return (
      <Alert className="border-white/15 bg-black/25 text-white">
        <AlertDescription className="text-white/90">{errorMessage(query.error, t.notFound)}</AlertDescription>
      </Alert>
    )
  }

  const d = query.data
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-black/25 p-2.5">
      {d.thumb ? (
        <img src={d.thumb} alt="" className="aspect-video w-28 shrink-0 rounded-lg bg-black object-cover" />
      ) : (
        <div className="aspect-video w-28 shrink-0 rounded-lg bg-black/40" />
      )}
      <div className="min-w-0">
        <div className="line-clamp-2 leading-snug font-bold">{d.title || t.sourceSong(SOURCE_LABELS[d.source])}</div>
        {d.author && <div className="mt-0.5 truncate text-sm text-white/75">{d.author}</div>}
        {d.tooLong ? (
          <div className="mt-1 text-[13px] text-[#ffd36b]">{t.tooLong}</div>
        ) : d.alreadyRequested ? (
          <div className="mt-1 text-[13px] text-[#ffd36b]">{t.onTheList}</div>
        ) : null}
      </div>
    </div>
  )
}
