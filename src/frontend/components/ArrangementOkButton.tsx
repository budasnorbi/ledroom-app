import { queryClient, trpc } from "@render/utils/trpc";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LucideCheck } from "lucide-react";
import { FC } from "react";
import { toast } from "sonner";
import { Button } from "./ui/button";

/**
 * Ends the check of a plain-color arrangement: the generator makes the show on its regions, and the player
 * takes it as one undo step. Where the generator is off or can't run, the DJ gives them effects themselves.
 */
export const ArrangementOkButton: FC<{ songId: string }> = ({ songId }) => {
  const plugins = useQuery(trpc.plugins.queryOptions(undefined, { staleTime: Infinity })).data;
  const generator = plugins?.find((p) => p.id === "show-generator");
  const update = useMutation(trpc.updateSongSettings.mutationOptions());
  const show = useMutation(trpc.showFromArrangement.mutationOptions());
  const accept = () => {
    if (generator?.enabled && !generator.missing) {
      // still being checked until the show is there: after an error it can be pressed again
      toast.promise(show.mutateAsync({ songId }), {
        loading: "Making the show…",
        success: "The show is made",
        error: (e: Error) => `No show made: ${e.message}`
      });
      return;
    }
    const change = { songId, arrangementOk: true };
    queryClient.setQueryData(trpc.songSettings.queryKey({ songId }), (old) => ({
      ...old,
      ...change
    }));
    update.mutate(change);
  };
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={accept}
      disabled={!plugins || show.isPending}
      title="The regions start and end where they should: go on to their effects"
    >
      <LucideCheck aria-hidden />
      Arrangement OK
    </Button>
  );
};
