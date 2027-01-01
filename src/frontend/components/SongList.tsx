import type { SongsList } from "@backend/nest/features/rekordbox-db/table.types";
import { trpc } from "@render/utils/trpc";
import { useQuery } from "@tanstack/react-query";
import { LucideFileQuestion, LucideSearch } from "lucide-react";
import { FC, useEffect, useMemo, useRef, useState } from "react";
import { useDebounce } from "use-debounce";
import { cn } from "../utils/cn";
import { songMatches } from "../utils/song-search";
import { useVirtualRows } from "../utils/use-virtual-rows";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

type Song = SongsList[number];

/** The playlist picker's value for the whole library (Select items can't be empty). */
const ALL_SONGS = "all";
/** The picker's list of songs whose generated arrangement is doubtful. */
const DOUBTFUL = "doubtful";
/** The picked playlist, so the app reopens in it. */
const PLAYLIST_KEY = "ledroom.playlist";
const readPlaylistId = () => {
  try {
    return localStorage.getItem(PLAYLIST_KEY) ?? ALL_SONGS;
  } catch {
    return ALL_SONGS;
  }
};
const ROW_HEIGHT = 44;
const LIST_ID = "song-list";
const rowId = (song: Song) => `song-${song.ID}`;

/**
 * The rekordbox library beside the stage: a search box over the list, narrowed to a playlist.
 * Up / Down and Enter work from the search box; the list opens at the open song.
 */
export const SongList: FC<{
  songs: Song[];
  open: Song | null;
  onOpen: (song: Song) => void;
}> = ({ songs, open, onOpen }) => {
  const [text, setText] = useState("");
  const [search] = useDebounce(text.trim().toLowerCase(), 150);
  const playlists = useQuery(trpc.getPlaylists.queryOptions());
  const [playlistId, setPlaylistId] = useState(readPlaylistId);
  const pickPlaylist = (id: string) => {
    setPlaylistId(id);
    try {
      localStorage.setItem(PLAYLIST_KEY, id);
    } catch {
      // storage unavailable: the playlist just isn't remembered
    }
  };
  const doubts = useQuery(trpc.showDoubts.queryOptions(undefined, { refetchInterval: 10_000 }));
  const playlist = useMemo(
    () =>
      playlistId === DOUBTFUL
        ? { name: "Check the arrangement", songIds: Object.keys(doubts.data ?? {}) }
        : playlists.data?.find((p) => p.id === playlistId),
    [playlists.data, playlistId, doubts.data]
  );
  const doubtful = Object.keys(doubts.data ?? {}).length;

  const rows = useMemo(() => {
    let list = songs;
    if (playlist) {
      // in the playlist's own order (a track in it twice shows once: the rows are keyed by song)
      const byId = new Map(songs.map((song) => [song.ID, song]));
      list = [...new Set(playlist.songIds)].flatMap((id) => byId.get(id) ?? []);
    }
    return search ? list.filter((song) => songMatches(song, search)) : list;
  }, [songs, playlist, search]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const view = useVirtualRows(scrollRef, rows.length, ROW_HEIGHT);
  /** The row Enter opens, moved with the arrow keys (null: the first match while searching). */
  const [picked, setPicked] = useState<number | null>(null);
  const active = picked ?? (search ? 0 : null);

  /** Scrolls a row into view; `center`: to the middle, when it isn't on screen. */
  const reveal = (row: number, center = false) => {
    const el = scrollRef.current;
    if (!el || row < 0) return;
    const top = row * ROW_HEIGHT;
    const seen = top >= el.scrollTop && top + ROW_HEIGHT <= el.scrollTop + el.clientHeight;
    if (seen) return;
    if (center) el.scrollTop = top - (el.clientHeight - ROW_HEIGHT) / 2;
    else el.scrollTop = top < el.scrollTop ? top : top + ROW_HEIGHT - el.clientHeight;
  };

  // another list: from its start, or at the open song when nothing is searched
  useEffect(() => {
    setPicked(null);
    view.scrollToTop();
    if (!search) reveal(openRow(), true);
    // !!playlist: a remembered playlist arrives after the first render
  }, [search, playlistId, !!playlist]);
  const openRow = () => rows.findIndex((song) => song.ID === open?.ID);
  // opened from elsewhere (DJ mode follows the deck)
  useEffect(() => reveal(openRow(), true), [open?.ID]);

  const move = (to: number) => {
    const row = Math.max(0, Math.min(rows.length - 1, to));
    setPicked(row);
    reveal(row);
  };

  return (
    <section
      aria-label="Songs"
      className="flex flex-col h-full min-h-0 overflow-hidden rounded-xl bg-card"
    >
      <div className="flex flex-col gap-2 p-3 border-b">
        <Select value={playlist ? playlistId : ALL_SONGS} onValueChange={pickPlaylist}>
          <SelectTrigger aria-label="Playlist" title={playlist?.name} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SONGS}>All songs</SelectItem>
            {(doubtful > 0 || playlistId === DOUBTFUL) && (
              <SelectItem value={DOUBTFUL}>Check the arrangement ({doubtful})</SelectItem>
            )}
            {playlists.data?.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative">
          <LucideSearch
            aria-hidden
            className="absolute -translate-y-1/2 pointer-events-none left-2.5 top-1/2 size-3.5 text-muted-foreground"
          />
          <Input
            role="combobox"
            aria-expanded
            aria-autocomplete="list"
            aria-controls={LIST_ID}
            aria-activedescendant={
              active !== null && active >= view.start && active < view.end && rows[active]
                ? rowId(rows[active])
                : undefined
            }
            aria-label="Search songs or artists"
            placeholder="Search songs or artists…"
            title={playlist && `Search in ${playlist.name}`}
            className="pl-8"
            value={text}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") move(active === null ? openRow() : active + 1);
              else if (e.key === "ArrowUp") move(active === null ? openRow() : active - 1);
              else if (e.key === "Enter") {
                // typed and entered at once: the rows still answer the text before
                if (text.trim().toLowerCase() === search && active !== null && rows[active])
                  onOpen(rows[active]);
              } else if (e.key === "Escape" && text) setText("");
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          />
        </div>
      </div>
      <div
        ref={scrollRef}
        id={LIST_ID}
        role="listbox"
        aria-label="Songs"
        className="flex-1 min-h-0 overflow-y-auto"
      >
        <div style={{ height: view.padTop }} aria-hidden />
        {rows.slice(view.start, view.end).map((song, i) => {
          const row = view.start + i;
          const isOpen = song.ID === open?.ID;
          return (
            <div
              key={song.ID}
              id={rowId(song)}
              role="option"
              aria-selected={isOpen}
              aria-posinset={row + 1}
              aria-setsize={rows.length}
              title={[song.Title, song.Artist].filter(Boolean).join("\n")}
              onClick={() => onOpen(song)}
              className={cn(
                "flex items-center h-11 gap-2 mx-1 px-2 cursor-pointer rounded-lg",
                isOpen ? "bg-accent text-accent-foreground" : "hover:bg-muted",
                row === active && "ring-1 ring-inset ring-ring"
              )}
            >
              <SongCover src={song.ImagePath} className="size-8" />
              <span className="flex flex-col min-w-0">
                <span className="truncate">{song.Title}</span>
                {song.Artist && (
                  <span className={cn("text-xs truncate", !isOpen && "text-muted-foreground")}>
                    {song.Artist}
                  </span>
                )}
              </span>
            </div>
          );
        })}
        <div style={{ height: view.padBottom }} aria-hidden />
        {!rows.length && <p className="p-3 text-muted-foreground">No song found.</p>}
      </div>
    </section>
  );
};

/** Rekordbox artwork, or a placeholder icon. */
export function SongCover({ src, className }: { src: string | null; className?: string }) {
  return src ? (
    <img
      src={src}
      // decorative: the title is right next to it
      alt=""
      loading="lazy"
      decoding="async"
      className={cn("object-cover rounded-sm shrink-0 bg-muted", className)}
    />
  ) : (
    <div className={cn("flex items-center justify-center rounded-sm bg-muted shrink-0", className)}>
      <LucideFileQuestion className="size-4 text-muted-foreground" />
    </div>
  );
}
