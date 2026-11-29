import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, type UseQueryResult } from "@tanstack/react-query"
import { ClipboardPaste, Loader2, PartyPopper, Send, X } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, errorStatus, guestApi } from "@/lib/api"
import { SOURCE_LABELS, type Preview } from "@/lib/types"
import { cn } from "@/lib/utils"
import { findLink } from "@/guest/find-link"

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

export function GuestApp() {
  const [text, setText] = useState("")
  const [hint, setHint] = useState("")
  const [done, setDone] = useState<{ title: string; message: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const sendRef = useRef<HTMLButtonElement>(null)

  const link = findLink(text)

  const preview = useQuery({
    queryKey: ["preview", link],
    queryFn: ({ signal }) => guestApi.preview(link!, signal),
    enabled: !!link,
    staleTime: 5 * 60_000,
  })

  const send = useMutation({
    mutationFn: (url: string) => guestApi.request(url),
    onSuccess: (d) => {
      navigator.vibrate?.(40)
      setDone({
        title: d.duplicate || /already/i.test(d.message) ? "Already there!" : "Got it!",
        message: d.message,
      })
      window.scrollTo({ top: 0, behavior: "smooth" })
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
    setHint(
      !found && value.trim()
        ? "That's not a song link. In your music app tap Share → Copy link."
        : ""
    )
    if (found && focusSend) setTimeout(() => sendRef.current?.focus(), 0)
  }

  async function pasteFromClipboard() {
    if (canReadClipboard) {
      try {
        const clip = await navigator.clipboard.readText()
        if (clip.trim()) return handleText(clip, true)
        setHint("Clipboard is empty. Copy the song link first.")
        return
      } catch {
        /* permission denied: fall through to manual paste */
      }
    }
    inputRef.current?.focus()
    inputRef.current?.select()
    setHint("Long-press the box above and tap Paste.")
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

  return (
    <div className="min-h-svh bg-linear-160 from-[#2a0845] via-[#3d1670] to-[#6441a5] text-white">
      <main className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 pt-[max(2rem,env(safe-area-inset-top))] pb-10">
        <header className="text-center">
          <h1 className="text-3xl font-bold tracking-tight">🎂 Request a song</h1>
          <p className="mt-1 text-white/75">The DJ gets it instantly.</p>
        </header>

        {done ? (
          <section className="flex flex-col items-center gap-4 rounded-2xl bg-black/25 p-8 text-center backdrop-blur">
            <PartyPopper className="size-16 text-[#ffd36b]" />
            <h2 className="text-2xl font-bold">{done.title}</h2>
            <p className="text-white/80">{done.message}</p>
            <Button size="lg" className="mt-2 h-14 w-full text-base" onClick={reset}>
              Request another song
            </Button>
          </section>
        ) : (
          <section className="flex flex-col gap-4">
            <ol className="flex flex-col gap-2.5 rounded-2xl bg-black/20 p-4 text-[15px]">
              {[
                "Find the song on YouTube, Spotify, Apple Music or SoundCloud",
                <>
                  Tap <b>Share</b> → <b>Copy link</b>
                </>,
                "Come back and paste it below",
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
                <Button
                  key={app.name}
                  asChild
                  className={cn("h-12 text-[15px] font-semibold text-white", app.className)}
                >
                  <a href={app.href} target="_blank" rel="noopener noreferrer">
                    {app.name}
                  </a>
                </Button>
              ))}
            </div>

            {canReadClipboard && (
              <Button size="lg" className="h-14 text-base shadow-lg shadow-primary/30" onClick={pasteFromClipboard}>
                <ClipboardPaste className="size-5" /> Paste link
              </Button>
            )}

            <div className="relative">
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
                inputMode="url"
                enterKeyHint="send"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-label="Song link"
                placeholder={canReadClipboard ? "…or long-press here and paste" : "Long-press here and tap Paste"}
                className={cn(
                  "h-14 rounded-xl border-2 bg-white pr-12 text-[17px] text-neutral-900 placeholder:text-neutral-500",
                  !canReadClipboard && "h-18 border-dashed border-primary text-lg"
                )}
              />
              {text && (
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label="Clear"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800"
                  onClick={() => {
                    reset()
                    inputRef.current?.focus()
                  }}
                >
                  <X className="size-5" />
                </Button>
              )}
            </div>

            {hint && <p className="-mt-1 text-center text-sm text-white/80">{hint}</p>}

            {link && <PreviewCard query={preview} />}

            <Button
              ref={sendRef}
              size="lg"
              disabled={!canSend}
              className="h-14 text-base shadow-lg shadow-primary/30"
              onClick={() => send.mutate(preview.data?.url ?? link!)}
            >
              {send.isPending ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />}
              Send request
            </Button>

            {send.isError && (
              <Alert variant="destructive" className="border-red-300/40 bg-red-950/60 text-red-100">
                <AlertDescription className="text-red-100">{errorMessage(send.error)}</AlertDescription>
              </Alert>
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
        <AlertDescription className="text-white/90">
          {errorMessage(query.error, "Song not found")}
        </AlertDescription>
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
        <div className="line-clamp-2 leading-snug font-bold">{d.title || `${SOURCE_LABELS[d.source]} song`}</div>
        {d.author && <div className="mt-0.5 truncate text-sm text-white/75">{d.author}</div>}
        {d.tooLong ? (
          <div className="mt-1 text-[13px] text-[#ffd36b]">This song is too long for the DJ.</div>
        ) : d.alreadyRequested ? (
          <div className="mt-1 text-[13px] text-[#ffd36b]">Already on the list, no need to send it again.</div>
        ) : null}
      </div>
    </div>
  )
}
