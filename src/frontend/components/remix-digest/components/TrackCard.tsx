import type { FeedItem, Rating } from "@backend/nest/features/remix-digest/digest.schemas";
import { useEffect, useRef, useState } from "react";
import { camelotColor } from "../../set-builder/TrackBits";
import { fmt } from "../format";
import { getVolume, loadWidgetApi, subscribeVolume, type ScWidget } from "../volume";

function playerUrl(permalink: string) {
  const p = new URLSearchParams({
    url: permalink,
    color: "#1f6fe5", // app primary
    auto_play: "false",
    hide_related: "true",
    show_comments: "false",
    show_user: "true",
    show_reposts: "false",
    show_teaser: "false",
    visual: "false",
    show_artwork: "false" // fixed waveform position, needed for click-to-seek before the first play
  });
  return `https://w.soundcloud.com/player/?${p.toString()}`;
}

interface Props {
  item: FeedItem;
  /** Omit for cards that are not stored (tracklist matches): hides Like/Skip. */
  onRate?: (rating: Rating) => void;
  busy?: boolean;
}

export function TrackCard({ item, onRate, busy }: Props) {
  const btn = "rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50";
  // In the feed a rated card shows a short "Liked"/"Skipped" confirmation before it is removed.
  const [leaving, setLeaving] = useState<Rating | null>(null);

  // Keep this player at the shared volume (applied when ready, on play, and when the slider moves).
  const frame = useRef<HTMLIFrameElement>(null);
  const widgetRef = useRef<ScWidget | null>(null);
  // Before the first play the SoundCloud waveform ignores the click position (first click only starts
  // playback). An overlay catches that first click, starts playback and seeks to the clicked spot.
  const [started, setStarted] = useState(false);
  const pendingSeek = useRef<number | null>(null);
  useEffect(() => {
    let widget: ScWidget | null = null;
    let unsubscribe = () => {};
    let cancelled = false;
    loadWidgetApi()
      .then((SC) => {
        if (cancelled || !frame.current) return;
        const w = SC.Widget(frame.current);
        widget = w;
        widgetRef.current = w;
        const apply = () => w.setVolume(getVolume());
        w.bind(SC.Widget.Events.READY, apply);
        w.bind(SC.Widget.Events.PLAY, () => {
          apply();
          setStarted(true);
          const f = pendingSeek.current;
          if (f !== null) {
            pendingSeek.current = null;
            w.getDuration((d) => d > 0 && w.seekTo(f * d));
          }
        });
        unsubscribe = subscribeVolume(apply);
      })
      .catch(() => {
        /* players still work, just without the shared volume */
      });
    return () => {
      cancelled = true;
      widgetRef.current = null;
      unsubscribe();
      try {
        widget?.unbind("ready");
        widget?.unbind("play");
      } catch {
        /* iframe already gone */
      }
    };
  }, [item.permalinkUrl]);

  // Waveform area inside the 166px classic player without artwork (measured): 6px side insets, y 60–152.
  const WAVE = { left: 6, right: 6, top: 60, height: 92 };
  const seekClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const w = widgetRef.current;
    if (!w) return setStarted(true);
    const r = e.currentTarget.getBoundingClientRect();
    pendingSeek.current = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    w.play();
    // If the browser blocks starting playback from here, drop the overlay so the player's own controls work.
    setTimeout(() => {
      if (pendingSeek.current !== null) {
        pendingSeek.current = null;
        setStarted(true);
      }
    }, 2000);
  };

  const rate = (r: Rating) => {
    if (leaving || !onRate) return;
    if (item.state !== "new" || r === "new") return onRate(r);
    setLeaving(r);
    setTimeout(() => onRate(r), 450);
  };
  return (
    <article
      className={`relative space-y-3 rounded-xl border bg-card p-4 transition-opacity duration-300 ${
        leaving
          ? "opacity-40 " + (leaving === "like" ? "border-success" : "border-destructive")
          : "border-border"
      }`}
    >
      {leaving && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-2xl font-bold">
          {leaving === "like" ? "👍 Liked" : "👎 Skipped"}
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 gap-3">
          {item.artworkUrl && (
            <img
              src={item.artworkUrl}
              alt=""
              loading="lazy"
              className="h-14 w-14 shrink-0 rounded-md object-cover"
            />
          )}
          <div className="min-w-0">
            <a
              href={item.permalinkUrl}
              target="_blank"
              rel="noreferrer"
              className="font-medium break-words hover:underline"
            >
              {item.title}
            </a>
            <div className="mt-0.5 text-sm text-muted-foreground">
              <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs uppercase text-foreground">
                {item.type}
              </span>
              {item.camelot && (
                <span
                  className="mr-2 rounded px-1.5 py-0.5 text-xs font-semibold text-black"
                  style={{ background: camelotColor(item.camelot.key) }}
                  title={
                    item.camelot.fromTitle
                      ? "Key (Camelot) written in the title"
                      : "Key (Camelot) of the original song; the remix may be shifted"
                  }
                >
                  {item.camelot.fromTitle ? "" : "~"}
                  {item.camelot.key}
                </span>
              )}
              {item.uploader}
              {item.remixer && <> · remixer {item.remixer}</>}
              {item.seed?.artist && (
                <>
                  {" "}
                  · original {item.seed.artist} – {item.seed.title}
                </>
              )}
            </div>
          </div>
        </div>
        <div className="text-right text-sm text-muted-foreground">
          <div>
            <span className="font-semibold text-foreground">{fmt(item.plays)}</span> plays
          </div>
          <div>
            {fmt(item.playsPerDay)}/day · {item.ageDays}d old
          </div>
        </div>
      </div>

      <div className="relative">
        <iframe
          ref={frame}
          title={item.title}
          className="block w-full rounded-lg"
          height={166}
          allow="autoplay"
          loading="lazy"
          src={playerUrl(item.permalinkUrl)}
        />
        {!started && (
          <div
            role="button"
            aria-label="Play from this position"
            onClick={seekClick}
            className="absolute cursor-pointer"
            style={{
              left: WAVE.left,
              right: WAVE.right,
              top: WAVE.top,
              height: WAVE.height
            }}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {item.downloadUrl && (
          <a
            href={item.downloadUrl}
            target="_blank"
            rel="noreferrer"
            className={`${btn} bg-primary text-primary-foreground hover:bg-primary/90`}
          >
            Download · {item.downloadSource}
          </a>
        )}
        {onRate && (
          <>
            <button
              disabled={busy || !!leaving}
              onClick={() => rate(item.state === "liked" ? "new" : "like")}
              className={`${btn} ${item.state === "liked" ? "bg-success text-white" : "bg-muted hover:bg-success/15"}`}
            >
              👍 Like
            </button>
            <button
              disabled={busy || !!leaving}
              onClick={() => rate(item.state === "skipped" ? "new" : "skip")}
              className={`${btn} ${item.state === "skipped" ? "bg-destructive text-white" : "bg-muted hover:bg-destructive/15"}`}
            >
              👎 Skip
            </button>
          </>
        )}
        {item.reasons.length > 0 && (
          <span className="text-xs text-muted-foreground" title={item.reasons.join("\n")}>
            ×{item.tasteMultiplier} taste ({item.reasons.join(", ")})
          </span>
        )}
      </div>
    </article>
  );
}
