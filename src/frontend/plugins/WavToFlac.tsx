import { useMutation, useQuery } from "@tanstack/react-query";
import { FC, useState } from "react";
import { queryClient, trpc } from "../utils/trpc";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";

const fileName = (path: string) => path.split("/").pop()!;

/** Converts WAV songs to FLAC: rekordbox reads no energy tag from a WAV. */
export const WavToFlac: FC = () => {
  const songs = useQuery(trpc.wavSongs.queryOptions());
  const [picked, setPicked] = useState<string[]>([]);
  const [ticked, setTicked] = useState<string[]>([]);
  const pick = useMutation(
    trpc.pickWavs.mutationOptions({
      onSuccess: (paths) => {
        setPicked((p) => [...new Set([...p, ...paths])]);
        setTicked((t) => [...new Set([...t, ...paths])]);
      }
    })
  );
  const convert = useMutation(
    trpc.convertWavs.mutationOptions({
      onSuccess: (results) => {
        const done = new Set(results.filter((r) => !r.error).map((r) => r.path));
        setPicked((p) => p.filter((path) => !done.has(path)));
        setTicked((t) => t.filter((path) => !done.has(path)));
        void queryClient.invalidateQueries(trpc.wavSongs.queryFilter());
        void queryClient.invalidateQueries(trpc.getSongsList.queryFilter());
        void queryClient.invalidateQueries(trpc.setsLibrary.queryFilter());
      }
    })
  );
  const inRekordbox = songs.data ?? [];
  const known = new Set(inRekordbox.map((s) => s.path));
  const rows = [
    ...inRekordbox.map((s) => ({ path: s.path, name: s.title || fileName(s.path), own: true })),
    ...picked
      .filter((path) => !known.has(path))
      .map((path) => ({ path, name: fileName(path), own: false }))
  ];
  const chosen = rows.filter((r) => ticked.includes(r.path)).map((r) => r.path);
  const error = convert.error ?? pick.error ?? songs.error;

  return (
    <div className="flex flex-col gap-1.5" data-wav-to-flac>
      <span className="font-medium">WAV to FLAC</span>
      <span className="text-muted-foreground">
        rekordbox reads no energy tag from a WAV. The FLAC sounds the same and is put next to the
        WAV, which stays. A song in rekordbox keeps its beat grid, hot cues, playlists and show: its
        entry plays the FLAC from then on. Close rekordbox first.
      </span>
      {rows.length ? (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          {rows.map((r) => (
            <li key={r.path}>
              <label className="flex items-center gap-2" title={r.path}>
                <Checkbox
                  checked={ticked.includes(r.path)}
                  disabled={convert.isPending}
                  onCheckedChange={(on) =>
                    setTicked((t) =>
                      on === true ? [...t, r.path] : t.filter((path) => path !== r.path)
                    )
                  }
                />
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                {!r.own && <span className="text-xs text-muted-foreground">not in rekordbox</span>}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        songs.data && (
          <span className="text-xs text-muted-foreground">No WAV songs in rekordbox.</span>
        )
      )}
      <div className="flex gap-1.5">
        <Button
          size="xs"
          disabled={!chosen.length || convert.isPending}
          onClick={() => convert.mutate({ paths: chosen })}
        >
          {convert.isPending
            ? "Converting…"
            : chosen.length
              ? `Convert ${chosen.length} to FLAC`
              : "Convert to FLAC"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={pick.isPending || convert.isPending}
          onClick={() => pick.mutate()}
        >
          Add WAV files…
        </Button>
      </div>
      {error && (
        <span role="alert" className="text-destructive">
          {error.message}
        </span>
      )}
      {convert.data && (
        <ul role="status" className="flex max-h-40 flex-col gap-1 overflow-y-auto text-xs">
          {convert.data.map((r) => (
            <li key={r.path} className={r.error ? "text-destructive" : undefined}>
              {fileName(r.path)}:{" "}
              {r.error ??
                (r.energy
                  ? `converted, energy ${r.energy}`
                  : "converted, no energy yet: run Mixed In Key on the FLAC")}
              {r.loweredDb > 0 &&
                `; ${r.loweredDb} dB quieter, as the WAV was louder than a FLAC can hold`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
