import { useQuery } from "@tanstack/react-query";
import { trpc } from "@render/utils/trpc";
import { LucideSparkles } from "lucide-react";
import { FC, useRef, useState } from "react";
import { toast } from "sonner";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { refineShow } from "../utils/ai-refine";
import { focusPlayer } from "../utils/player-focus";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

/**
 * AI refine (ai-refine.ts): the local AI redoes the show's regions, lengths and
 * looks, in the style of the looks the user set here and in other songs. Shows
 * its progress; a click while it runs stops it after the current call.
 */
export const RefineShowButton: FC<{ songId: string }> = ({ songId }) => {
  const directorAvailable = useQuery(
    trpc.showDirectorAvailable.queryOptions(undefined, {
      staleTime: 30_000
    })
  );
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef(false);

  const run = async () => {
    if (progress) {
      stop.current = true;
      return;
    }
    const ws = useWavesurferStore.getState().ws;
    stop.current = false;
    setProgress({ done: 0, total: 0 });
    try {
      const result = await refineShow(
        songId,
        (done, total) => setProgress({ done, total }),
        // stopped by the user, or another song was opened
        () => stop.current || useWavesurferStore.getState().ws !== ws
      );
      focusPlayer();
      toast(
        `AI refined ${result.applied} part${result.applied === 1 ? "" : "s"} of the show` +
          (result.skipped ? ` (${result.skipped} left as they were)` : "") +
          ". Ctrl+Z undoes them one by one.",
        { description: result.reason || undefined, duration: 10_000 }
      );
    } catch (error) {
      toast.error(`AI refine failed: ${(error as Error).message}`);
    } finally {
      setProgress(null);
    }
  };

  return (
    <span
      title={
        progress
          ? "Click to stop after the current part"
          : directorAvailable.data
            ? "The AI redoes the regions (lengths and looks) in the style of the looks you set"
            : "The local AI is offline"
      }
    >
      <Button
        variant="outline"
        size="sm"
        disabled={!progress && !directorAvailable.data}
        onClick={() => void run()}
      >
        {progress ? <Spinner className="size-3.5" /> : <LucideSparkles />}
        {progress
          ? progress.total
            ? `AI ${progress.done}/${progress.total}…`
            : "AI starting…"
          : "AI refine"}
      </Button>
    </span>
  );
};
