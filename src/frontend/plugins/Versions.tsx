import type { Region as LedRegion, Rgb, WledCatalog } from "@backend/nest/features/led/led.types";
import type { Tempo } from "@backend/nest/features/led/tempo";
import type { VersionPick } from "@backend/nest/features/led/version-picks";
import { queryClient, trpc } from "@render/utils/trpc";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  LucideCheck,
  LucideLayoutGrid,
  LucidePlay,
  LucideRefreshCw,
  LucideShuffle,
  LucideSquare
} from "lucide-react";
import { FC, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ApproveButton } from "../components/ApproveButton";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useDjStore } from "../store/dj.store";
import { changeNote, useRegionNotes } from "../store/region-notes.store";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { cn } from "../utils/cn";
import { useArrangementReview } from "../utils/arrangement-review";
import { showColors } from "../utils/recolor";
import { replaceRegions } from "../utils/region-history";
import { regionSpanText } from "../utils/region-span";
import {
  effectsOf,
  lightAt,
  MORE,
  moreVersions,
  kindOf,
  partsOf,
  PREVIEW_LEDS,
  restPicks,
  ROUND,
  versionOf,
  versionText,
  withOffers,
  withPicks,
  type Part,
  type Version
} from "../utils/region-versions";
import { useShowCatalog } from "../utils/show-device";
import { useAnotherShow } from "./another-show";

type Regions = Record<string, LedRegion>;
const NO_PICKS: Record<string, VersionPick[]> = {};
const NO_SONG_PICKS: VersionPick[] = [];
const NONE = "none";
const FAVOURITE = { dj: "Close to your earlier picks", robin: "Robin's favourite" };
/** Beats and lines of a version's picture. */
const PICTURE_BEATS = 16;
const PICTURE_LINES = 128;

function paint(canvas: HTMLCanvasElement | null, lines: Uint8Array[]) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  canvas.width = PREVIEW_LEDS;
  canvas.height = lines.length;
  const image = ctx.createImageData(PREVIEW_LEDS, lines.length);
  image.data.fill(255);
  lines.forEach((rgb, y) => {
    for (let i = 0; i < PREVIEW_LEDS; i++)
      image.data.set(rgb.subarray(i * 3, i * 3 + 3), (y * PREVIEW_LEDS + i) * 4);
  });
  ctx.putImageData(image, 0, 0);
}

/** Opens the versions of the open song's parts, with Approve at the end; an approved show needs none. */
export const VersionsButton: FC<{ songId: string; title: string }> = ({ songId, title }) => {
  const settings = useQuery(trpc.songSettings.queryOptions({ songId }));
  const empty = useWavesurferStore((s) => !Object.keys(s.ledRegions).length);
  const arrangement = useArrangementReview(songId);
  const [open, setOpen] = useState(false);
  const approved = settings.data?.review === "approved";
  // approving closes the dialog: what it shows must not change on its way out
  const [inside, setInside] = useState(approved);
  if (open && inside !== approved) setInside(approved);
  if (empty || arrangement) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          title={
            approved
              ? "Show approved: open to take it back"
              : "See each part of the show in a few versions, pick the one you like, approve the show"
          }
        >
          {approved ? <LucideCheck aria-hidden /> : <LucideLayoutGrid aria-hidden />}
          {approved ? "Approved" : "Pick looks"}
        </Button>
      </DialogTrigger>
      <DialogContent
        className={
          inside
            ? undefined
            : "grid-rows-[auto_minmax(0,1fr)_auto] h-full overflow-hidden sm:max-w-6xl"
        }
      >
        <DialogHeader className="pr-8">
          <DialogTitle>Pick looks for {title}</DialogTitle>
          <DialogDescription>
            {inside
              ? "This show is approved. Take that back to try other versions."
              : "Play a part, watch its versions run together and pick the one you like. One of them is today's show; what each one is shows up after your pick."}
          </DialogDescription>
        </DialogHeader>
        {inside ? (
          <div className="flex justify-end">
            <ApproveButton songId={songId} />
          </div>
        ) : (
          <Versions
            songId={songId}
            title={title}
            palette={settings.data?.palette ?? null}
            onDone={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};

const Versions: FC<{
  songId: string;
  title: string;
  palette: [Rgb, Rgb] | null;
  onDone: () => void;
}> = ({ songId, title, palette, onDone }) => {
  const catalog = useShowCatalog();
  const tempo = useWavesurferStore((s) => s.tempo);
  const djMode = useDjStore((s) => s.enabled);
  const notes = useRegionNotes(songId);
  // the show as it was when this opened
  const [regions] = useState(() => useWavesurferStore.getState().ledRegions);
  const stored = useQuery(trpc.ledVersionPicks.queryOptions());
  const savePicks = useMutation(
    trpc.ledSaveVersionPicks.mutationOptions({
      onError: (e) => void toast.error(`Your pick was not saved: ${e.message}`)
    })
  );
  const anotherShow = useAnotherShow(songId);
  const bySong = stored.data ?? NO_PICKS;
  const songPicks = bySong[songId] ?? NO_SONG_PICKS;
  /** Region id (a part's first) → the picked version's key, or "none". */
  const picks: Record<string, string | undefined> = Object.fromEntries(
    songPicks.filter((p) => !p.applied && p.picked !== MORE).map((p) => [p.regionId, p.picked])
  );
  // a loop ended elsewhere (Escape, a click in the song) shows here too
  const playing = useWavesurferStore((s) => s.loopRegionId);

  const show = useMemo(() => {
    // also when no region has them yet: an arrangement's colors only tell its parts apart
    return palette ?? showColors(Object.values(regions));
  }, [regions, palette]);
  // from the picks as they were when this opened: a pick must not change what is on offer
  const [before, setBefore] = useState<VersionPick[] | null>(null);
  if (!before && stored.data)
    setBefore(
      Object.entries(stored.data).flatMap(([id, all]) =>
        id === songId ? all.filter((p) => p.applied) : all
      )
    );
  const firstParts = useMemo(
    () => (catalog.data && show && before ? partsOf(regions, catalog.data, show, before) : []),
    [regions, catalog.data, show, before]
  );
  // with the rounds of others asked for since
  const parts = useMemo(
    () =>
      firstParts.map((part) => {
        const asked = songPicks.find((p) => !p.applied && p.regionId === part.base.id);
        return asked && catalog.data ? withOffers(part, asked.offers, catalog.data) : part;
      }),
    [firstParts, songPicks, catalog.data]
  );

  // one part after another: all at once the window stood still for up to 2 s
  const [drawn, setDrawn] = useState(1);
  useEffect(() => {
    if (drawn >= parts.length) return;
    const timer = setTimeout(() => setDrawn(drawn + 1));
    return () => clearTimeout(timer);
  }, [drawn, parts.length]);

  const stop = () => {
    const { ws, loopRegionId, setLoopRegionId } = useWavesurferStore.getState();
    if (!loopRegionId) return;
    ws?.pause();
    setLoopRegionId(null);
  };
  // closed while a part plays
  const started = useRef(false);
  useEffect(() => () => void (started.current && stop()), []);
  const toggle = (id: string) => {
    started.current = playing !== id;
    if (playing === id) stop();
    else useWavesurferStore.getState().setLoopRegionId(id);
  };

  const store = (next: VersionPick[]) => {
    queryClient.setQueryData(trpc.ledVersionPicks.queryKey(), { ...bySong, [songId]: next });
    savePicks.mutate({ songId, picks: next });
  };
  const pickOf = ({ base, versions }: Part, picked: string): VersionPick => {
    const now = catalog.data?.effects[base.effect.fx] ?? "";
    const offers = versions.map((v) => ({
      key: v.key,
      effect: effectsOf(v) ?? now,
      colors: v.colors
    }));
    const at = new Date().toISOString();
    return { at, regionId: base.id, kind: kindOf(base), picked, offers };
  };
  /** Keeps picks, each in the place of its part's earlier one. */
  const keep = (next: VersionPick[]) => {
    const ids = new Set(next.map((p) => p.regionId));
    store([...songPicks.filter((p) => p.applied || !ids.has(p.regionId)), ...next]);
  };
  const pick = (part: Part, picked: string) => keep([pickOf(part, picked)]);

  /** Others for a part whose versions so far are no good: they count as refused. */
  const more = (part: Part): boolean => {
    if (!catalog.data || !show) return false;
    const others = moreVersions(part, catalog.data, show, before ?? []);
    if (others.length) pick({ ...part, versions: [...part.versions, ...others] }, MORE);
    else toast("That was every look for this part");
    return others.length > 0;
  };

  /** Nothing to pick from: why, and Approve all the same. */
  const only = (text: string, error = false) => (
    <>
      <p className={cn("text-sm", error && "text-destructive")}>{text}</p>
      <div className="flex justify-end">
        <ApproveButton songId={songId} onApprove={onDone} />
      </div>
    </>
  );
  if (stored.isError) return only(`Could not read your picks: ${stored.error.message}`, true);
  if (catalog.isLoading || stored.isLoading) return only("Loading the strip's effects…");
  if (!catalog.data)
    return only("Strip unreachable: its effects are needed for the versions.", true);
  if (!parts.length || !show || !tempo)
    return only("This show has no part long enough to choose for.");

  const picked = parts.filter((p) => picks[p.base.id]);
  const auto = new Set(songPicks.flatMap((p) => (p.auto && !p.applied ? p.regionId : [])));
  const pickRest = () => {
    // this song's picks count too: pick a part or two, the others follow
    const rest = restPicks(parts, picks, catalog.data, show, [...(before ?? []), ...songPicks]);
    keep(rest.map(({ part, picked }) => ({ ...pickOf(part, picked), auto: true })));
    const n = rest.filter((r) => r.picked !== "now").length;
    toast(`${n} of ${rest.length} parts changed after your picks, the others stay as they are`, {
      position: "top-center" // bottom right it lay over the buttons pressed next
    });
  };
  const changes = picked.filter(
    (p) => picks[p.base.id] !== "now" && p.versions.some((v) => v.key === picks[p.base.id])
  );
  const apply = () => {
    const now = useWavesurferStore.getState().ledRegions;
    replaceRegions(withPicks(now, parts, picks, catalog.data, tempo, show));
    // the parts are others now: the next versions are of the new looks
    const ids = new Set(changes.map((p) => p.base.id));
    store(songPicks.map((p) => (ids.has(p.regionId) ? { ...p, applied: true } : p)));
    toast(`${changes.length} part${changes.length === 1 ? "" : "s"} changed (Ctrl+Z to undo)`);
    onDone();
  };
  const another = () => {
    if (changes.length) apply(); // they stay in the next one
    onDone();
    anotherShow?.();
  };
  const copy = async () => {
    const bars = useWavesurferStore.getState().barTimesMs;
    const lines = parts.flatMap(({ base, versions }) => {
      const pickedKey = picks[base.id];
      const note = notes[base.id]?.trim();
      if (!pickedKey && !note) return [];
      const name = (v: Version) =>
        versionText(base, v, catalog.data) + (v.favourite ? ` (${FAVOURITE[v.favourite]})` : "");
      const mine = versions.find((v) => v.key === pickedKey);
      const others = versions.filter((v) => v !== mine).map(name);
      return [
        `- region ${base.id} "${base.label}" · ${regionSpanText(base, bars)}`,
        `  Picked: ${mine ? name(mine) : pickedKey === NONE ? "none of these" : "nothing yet"}. Not picked: ${others.join("; ")}`,
        ...(note ? [`  Note: ${note}`] : [])
      ];
    });
    await navigator.clipboard.writeText(
      [`LEDroom versions · song ${songId} "${title}"`, ...lines].join("\n")
    );
    toast("Picks copied for Claude");
  };

  return (
    <>
      <div className="min-h-0 -mx-4 overflow-y-auto border-y">
        {parts.slice(0, drawn).map((part) => (
          <PartVersions
            key={part.base.id}
            part={part}
            regions={regions}
            catalog={catalog.data}
            tempo={tempo}
            show={show}
            playing={playing === part.base.id}
            canPlay={!djMode}
            onPlay={() => toggle(part.base.id)}
            picked={picks[part.base.id]}
            auto={auto.has(part.base.id)}
            onPick={(key) => pick(part, key)}
            onMore={() => more(part)}
            note={notes[part.base.id] ?? ""}
            onNote={(note) => changeNote(songId, part.base.id, note)}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 text-sm text-muted-foreground tabular-nums">
          {picked.length} of {parts.length} parts picked
          {auto.size > 0 && `, ${auto.size} of them for you`}
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={pickRest}
          disabled={picked.length === parts.length}
          title="Picks for the open parts what is like your picks, here and in other songs. You can change every one."
        >
          Pick the rest for me
        </Button>
        {anotherShow && (
          <Button
            size="sm"
            variant="outline"
            onClick={another}
            title="Makes this song a new show with other effects. The parts you changed or picked stay."
          >
            <LucideShuffle aria-hidden />
            Another show
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={copy} disabled={!picked.length}>
          Copy for Claude
        </Button>
        <Button size="sm" onClick={apply} disabled={!changes.length}>
          Put my picks in the show
        </Button>
        <ApproveButton
          songId={songId}
          onApprove={() => {
            if (changes.length) apply();
            onDone();
          }}
        />
      </div>
    </>
  );
};

const PartVersions: FC<{
  part: Part;
  regions: Regions;
  catalog: WledCatalog;
  tempo: Tempo;
  show: [Rgb, Rgb];
  playing: boolean;
  canPlay: boolean;
  onPlay: () => void;
  picked: string | undefined;
  /** Picked for the DJ, not by them. */
  auto: boolean;
  onPick: (key: string) => void;
  /** Adds a round of other versions; false when there are none left. */
  onMore: () => boolean;
  note: string;
  onNote: (note: string) => void;
}> = ({ part, regions, catalog, tempo, show, playing, canPlay, onPlay, ...rest }) => {
  const { picked, auto, onPick, onMore, note, onNote } = rest;
  const { base, ids } = part;
  const rounds = Math.ceil(part.versions.length / ROUND);
  /** The round shown: the picked version's at first, else the last. */
  const [round, setRound] = useState(() => {
    const at = part.versions.findIndex((v) => v.key === picked);
    return at < 0 ? rounds - 1 : Math.floor(at / ROUND);
  });
  // by their keys: a pick elsewhere makes the same versions again, and their pictures take a while
  const keys = part.versions.map((v) => v.key).join();
  const versions = useMemo(
    () => part.versions.slice(round * ROUND, (round + 1) * ROUND),
    [keys, round]
  );
  const bars = useWavesurferStore((s) => s.barTimesMs);
  /** What is on air during the part, for each version. */
  const stacks = useMemo(
    () =>
      versions.map((v) => {
        return Object.values(versionOf(regions, base, v, catalog, tempo, show)).filter(
          (r) => r.startMs < base.endMs && r.endMs > base.startMs
        );
      }),
    [versions, regions, base, catalog, tempo, show]
  );
  const strips = useRef<(HTMLCanvasElement | null)[]>([]);
  const pictures = useRef<(HTMLCanvasElement | null)[]>([]);

  useEffect(() => {
    const beatMs = tempo[0].beatMs;
    const length = Math.min(PICTURE_BEATS * beatMs, base.endMs - base.startMs);
    // a build is about where it goes
    const from = /^build/i.test(base.label) ? base.endMs - length : base.startMs;
    stacks.forEach((stack, i) => {
      const lines = Array.from({ length: PICTURE_LINES }, (_, y) =>
        lightAt(stack, catalog, tempo, from + (y * length) / PICTURE_LINES)
      );
      paint(pictures.current[i], lines);
      paint(strips.current[i], [lines[0]]);
    });
  }, [stacks, base, catalog, tempo]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const { heardTimeMs, ws } = useWavesurferStore.getState();
      const t = heardTimeMs?.() ?? (ws?.getCurrentTime() ?? 0) * 1000;
      if (t < base.startMs || t >= base.endMs) return;
      stacks.forEach((stack, i) => paint(strips.current[i], [lightAt(stack, catalog, tempo, t)]));
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [playing, stacks, base, catalog, tempo]);

  const kind = kindOf(base);
  return (
    <section aria-label={base.label} className="flex flex-col gap-3 p-4 border-b last:border-b-0">
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant="outline"
          onClick={onPlay}
          disabled={!canPlay}
          title={canPlay ? undefined : "Not in DJ mode: rekordbox plays"}
        >
          {playing ? <LucideSquare aria-hidden /> : <LucidePlay aria-hidden />}
          {playing ? "Stop" : "Play"}
        </Button>
        <h3 className="text-sm font-semibold">{kind}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {regionSpanText(base, bars)}
          {ids.length > 1 && `, and ${ids.length - 1} more like it`}
          {auto && ", picked for you"}
        </span>
        {rounds > 1 && (
          <span className="flex items-center gap-2 ml-auto text-xs text-muted-foreground tabular-nums">
            Looks {round * ROUND + 1}–{round * ROUND + versions.length} of {part.versions.length}
            <Button
              size="sm"
              variant="outline"
              disabled={round === 0}
              onClick={() => setRound(round - 1)}
            >
              Previous {ROUND}
            </Button>
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {versions.map((v, i) => (
          <div
            key={v.key}
            className={cn(
              "flex flex-col gap-2 p-2 rounded-md bg-muted/50 ring-1 ring-border",
              picked === v.key && "ring-2 ring-primary"
            )}
          >
            <canvas
              ref={(c) => void (strips.current[i] = c)}
              aria-hidden
              className="w-full h-6 bg-black [image-rendering:pixelated]"
            />
            <canvas
              ref={(c) => void (pictures.current[i] = c)}
              aria-hidden
              className="w-full h-28 bg-black"
            />
            <Button
              size="sm"
              variant={picked === v.key ? "default" : "outline"}
              aria-pressed={picked === v.key}
              onClick={() => onPick(v.key)}
            >
              Pick {"ABCD"[i]}
            </Button>
            <p className="text-xs min-h-8 text-muted-foreground">
              {picked && versionText(base, v, catalog)}
              {picked && v.favourite && `. ${FAVOURITE[v.favourite]}`}
            </p>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant={picked === NONE ? "default" : "outline"}
          aria-pressed={picked === NONE}
          onClick={() => onPick(NONE)}
        >
          None of these
        </Button>
        {round < rounds - 1 ? (
          <Button size="sm" variant="outline" onClick={() => setRound(round + 1)}>
            Next {ROUND}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onMore() && setRound(round + 1)}
            title="None of these is right: show other looks for this part"
          >
            <LucideRefreshCw aria-hidden />
            Show {ROUND} more
          </Button>
        )}
        <Input
          value={note}
          onChange={(e) => onNote(e.target.value)}
          placeholder="What is off, or what would be better?"
          aria-label={`Note for ${base.label}`}
        />
      </div>
    </section>
  );
};
