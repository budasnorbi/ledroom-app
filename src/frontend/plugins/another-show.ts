import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { trpc } from "../utils/trpc";

/**
 * Has the generator make the song another show, or other looks for the parts marked as off; the player
 * takes it as one undo step. null for a song whose show isn't the generator's.
 */
export function useAnotherShow(songId: string): ((marked?: boolean) => void) | null {
  const generated = useQuery(trpc.generatedShow.queryOptions({ songId }));
  const { mutateAsync } = useMutation(trpc.anotherShow.mutationOptions());
  if (!generated.data) return null;
  return (marked) =>
    void toast.promise(mutateAsync({ songId, marked }), {
      loading: marked ? "Making other looks for the marked parts…" : "Making another show…",
      success: marked
        ? "The marked parts have other looks, the others stayed"
        : "Another show is there. What you changed or picked stayed",
      error: (e: Error) => `Nothing changed: ${e.message}`
    });
}
