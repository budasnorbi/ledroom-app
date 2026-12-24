import { toast } from "sonner";

/** An edit the database didn't take: said once (one toast, however many saves fail). */
export function saveFailed(error: unknown): void {
  console.error(error);
  toast.error("Could not save your last change", {
    id: "save-failed",
    description: `${(error as Error)?.message ?? error}. It is lost when the song is closed.`
  });
}
