import type { Region } from "@backend/nest/features/led/led.types";
import { useQuery } from "@tanstack/react-query";
import { LucideDownload, LucideUpload } from "lucide-react";
import { FC, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { isRecording, replaceRegions, undoOfLast } from "../utils/region-history";
import { showCatalog } from "../utils/show-device";
import {
  makeShowFile,
  placeShow,
  readShowFile,
  showMismatch,
  type ShowFile,
  type ShowSong
} from "../utils/show-file";
import { trpc } from "../utils/trpc";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

const TOAST_ID = "show-file";
/** Long enough to read what the strips are missing and to undo (ms). */
const TOAST_MS = 10_000;

interface Props {
  songId: string;
  title: string;
  artist: string;
}

/** Saves the open song's show to a file for another DJ, and puts one from a file on the song. */
export const ShowFileButtons: FC<Props> = ({ songId, title, artist }) => {
  const groups = useQuery(trpc.stripGroups.queryOptions()).data;
  const empty = useWavesurferStore((s) => !Object.keys(s.ledRegions).length);
  const input = useRef<HTMLInputElement>(null);
  const [asked, setAsked] = useState<{ file: ShowFile; why: string } | null>(null);

  // its Undo is for this song
  useEffect(() => () => void toast.dismiss(TOAST_ID), []);

  const song = (): ShowSong => {
    const { ws, bpm, tempo, beatTimesMs, barTimesMs } = useWavesurferStore.getState();
    return {
      id: songId,
      title,
      artist,
      durationMs: (ws?.getDuration() ?? 0) * 1000,
      grid: { bpm, tempo: tempo ?? undefined, beatTimesMs, firstBarMs: barTimesMs[0] }
    };
  };

  /** The song's show is in the store (an edit before that would be lost, or mixed with it). */
  const loaded = () => {
    if (isRecording() && groups) return true;
    toast("The song is still loading, try again in a moment");
    return false;
  };

  const save = () => {
    if (!loaded()) return;
    const regions: Region[] = Object.values(useWavesurferStore.getState().ledRegions);
    const text = JSON.stringify(makeShowFile(song(), regions, groups!));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    link.download = `${[artist, title].filter(Boolean).join(" - ")}.ledshow`;
    link.click();
    // the save dialog reads it after the click
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  };

  const put = (file: ShowFile) => {
    if (!loaded()) return;
    const { regions, missing } = placeShow(file, song(), groups!, showCatalog()?.effects);
    if (!regions.length) {
      toast.error("Nothing of this show fits in the song");
      return;
    }
    replaceRegions(Object.fromEntries(regions.map((r) => [r.id, r])));
    const undo = undoOfLast();
    const notes = [
      missing.groups.length &&
        `You have no strip group ${missing.groups.join(", ")}: those regions play on every strip.`,
      missing.effects.length &&
        `Your strip doesn't have ${missing.effects.join(", ")}: pick another effect there.`
    ].filter(Boolean);
    toast(`Show loaded: ${regions.length} region${regions.length === 1 ? "" : "s"}`, {
      description: notes.join(" ") || undefined,
      id: TOAST_ID,
      duration: TOAST_MS,
      action: {
        label: "Undo",
        onClick: () => {
          if (!undo()) toast("Other edits came after it: go back with Ctrl+Z");
        }
      }
    });
  };

  const open = async (picked: File) => {
    try {
      const file = readShowFile(await picked.text());
      if (!input.current || !loaded()) return; // another song was opened meanwhile
      const why = showMismatch(file, song());
      if (why) setAsked({ file, why });
      else put(file);
    } catch (error) {
      toast.error((error as Error).message);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={empty}
        onClick={save}
        title="Save this show to a file, for another DJ with the same song"
        aria-label="Save show to a file"
      >
        <LucideDownload aria-hidden />
        Save
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => input.current?.click()}
        title="Load a show from a file onto this song (replaces its show)"
        aria-label="Load show from a file"
      >
        <LucideUpload aria-hidden />
        Load
      </Button>
      <input
        ref={input}
        type="file"
        accept=".ledshow"
        hidden
        data-testid="show-file"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = ""; // the same file can be picked again
          if (picked) void open(picked);
        }}
      />
      <AlertDialog open={!!asked} onOpenChange={(isOpen) => !isOpen && setAsked(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Load this show anyway?</AlertDialogTitle>
            <AlertDialogDescription>
              {asked?.why} The lights may not fit the music. It replaces the show this song has now;
              you can undo it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => asked && put(asked.file)}>Load</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
