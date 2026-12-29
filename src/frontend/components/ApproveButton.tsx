import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc } from "@render/utils/trpc";
import { FC } from "react";
import { LucideCheck } from "lucide-react";
import { Button } from "./ui/button";

/**
 * Marks the open song's show as approved (song settings `review`); a second click takes it back.
 * `onApprove` runs before it is.
 */
export const ApproveButton: FC<{ songId: string; onApprove?: () => void }> = ({
  songId,
  onApprove
}) => {
  const settings = useQuery(trpc.songSettings.queryOptions({ songId }));
  const update = useMutation(trpc.updateSongSettings.mutationOptions());
  const approved = settings.data?.review === "approved";

  const toggle = () => {
    if (!approved) onApprove?.();
    const change = { songId, review: approved ? null : ("approved" as const) };
    queryClient.setQueryData(trpc.songSettings.queryKey({ songId }), (old) => ({
      ...old,
      ...change
    }));
    update.mutate(change);
  };

  return (
    <Button
      variant={approved ? "default" : "outline"}
      size="sm"
      onClick={toggle}
      disabled={!settings.data}
      aria-pressed={approved}
      title={approved ? "Show approved: click to take it back" : "Approve this song's show"}
    >
      <LucideCheck aria-hidden />
      {approved ? "Approved" : "Approve"}
    </Button>
  );
};
