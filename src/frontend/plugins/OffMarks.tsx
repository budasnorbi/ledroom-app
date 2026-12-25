import { useQuery } from "@tanstack/react-query";
import { offMarksText } from "@backend/nest/features/led/off-marks";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { FC } from "react";
import { LucideFlag } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/button";

/**
 * The moments marked as feeling off (M while the song plays): copies them as a note for
 * Claude; Shift+click clears them once dealt with.
 */
export const OffMarks: FC<{ songId: string; title: string }> = ({ songId, title }) => {
  const marks = useQuery(trpc.ledOffMarks.queryOptions({ songId }));
  const count = marks.data?.length ?? 0;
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
    <Button
      variant="outline"
      size="sm"
      onClick={onClick}
      title="Moments marked as off (M while playing): click copies them for Claude, Shift+click clears them"
    >
      <LucideFlag aria-hidden />
      {count} off
    </Button>
  );
};
