import { useQuery } from "@tanstack/react-query";
import { offMarksText } from "@backend/nest/features/led/off-marks";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { FC } from "react";
import { LucideFlag, LucideShuffle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/button";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { useArrangementReview } from "../utils/arrangement-review";
import { useAnotherShow } from "./another-show";

/**
 * The moments marked as feeling off (M while the song plays): copies them as a note for
 * Claude; Shift+click clears them once dealt with. Or has the generator change just those parts.
 */
export const OffMarks: FC<{ songId: string; title: string }> = ({ songId, title }) => {
  const marks = useQuery(trpc.ledOffMarks.queryOptions({ songId }));
  const count = marks.data?.length ?? 0;
  const anotherShow = useAnotherShow(songId);
  const arrangement = useArrangementReview(songId);
  // a part changed since has another region: its mark is dealt with
  const inShow = useWavesurferStore((s) =>
    marks.data?.some((m) => m.regions.some((r) => r.layer === 1 && s.ledRegions[r.id]))
  );
  if (!count) return null;

  const onClick = async (e: React.MouseEvent) => {
    if (e.shiftKey) {
      await trpcClient.ledClearOffMarks.mutate({ songId });
      queryClient.invalidateQueries({ queryKey: trpc.ledOffMarks.queryKey({ songId }) });
      toast("Off marks cleared");
      return;
    }
    await navigator.clipboard.writeText(offMarksText(songId, title, marks.data ?? []));
    toast(`Copied ${count} off mark${count > 1 ? "s" : ""} for Claude`);
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={onClick}
        title="Moments marked as off (M while playing): click copies them for Claude, Shift+click clears them"
      >
        <LucideFlag aria-hidden />
        {count} off
      </Button>
      {anotherShow && inShow && !arrangement && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => anotherShow(true)}
          title="Gives the marked parts, and those that look like them, other looks. The rest of the show stays."
        >
          <LucideShuffle aria-hidden />
          Change them
        </Button>
      )}
    </>
  );
};
