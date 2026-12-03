import { useMutation } from "@tanstack/react-query";
import type { XmlExportResult } from "@backend/nest/features/set-builder/set-xml-export.service";
import { LucideCopy, LucideFolderOpen } from "lucide-react";
import { FC } from "react";
import { toast } from "sonner";
import { trpc } from "../../utils/trpc";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/** What the rekordbox XML export wrote, and how to bring it into rekordbox. */
export const XmlExportDialog: FC<{
  result: XmlExportResult | null;
  onClose: () => void;
}> = ({ result, onClose }) => {
  const reveal = useMutation(trpc.setsShowRekordboxXml.mutationOptions());
  return (
    <AlertDialog open={!!result} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent className="sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>Sets exported for rekordbox</AlertDialogTitle>
          <AlertDialogDescription>
            {result?.sets} {result?.sets === 1 ? "set" : "sets"}, {result?.tracks} tracks;{" "}
            {result?.cuesAdded} new “NEXT” memory cues where the next track comes in.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {result && (
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex items-center gap-1.5">
              <code
                className="flex-1 truncate rounded bg-muted px-2 py-1 text-xs"
                title={result.filePath}
              >
                {result.filePath}
              </code>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Copy the path"
                title="Copy the path"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(result.filePath)
                    .then(() => toast.success("Path copied"))
                }
              >
                <LucideCopy />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Show in folder"
                title="Show in folder"
                onClick={() => reveal.mutate()}
              >
                <LucideFolderOpen />
              </Button>
            </div>
            <div>
              <p className="font-medium">Once, in rekordbox</p>
              <ol className="list-decimal pl-5 text-muted-foreground">
                <li>Preferences → View → Layout: tick “rekordbox xml”.</li>
                <li>
                  Preferences → Advanced → Database → rekordbox xml → Imported Library: pick the
                  file above.
                </li>
              </ol>
            </div>
            <div>
              <p className="font-medium">After each export</p>
              <ol className="list-decimal pl-5 text-muted-foreground">
                <li>In the tree, under “rekordbox xml”, click its refresh button.</li>
                <li>Open “ledroom sets”, then the set, and select all its tracks (Ctrl+A).</li>
                <li>Right-click → “Import To Collection” and confirm.</li>
                <li>Optional: right-click the set → “Import Playlist” for it as a playlist.</li>
              </ol>
            </div>
            <p className="rounded border border-warning/50 bg-warning/10 px-2 py-1.5 text-xs">
              “Import To Collection” replaces those tracks’ cues, beat grid and tags with the
              file’s. The file holds what rekordbox had when you exported, plus the NEXT cue, so
              import right after exporting; cue edits made in rekordbox in between are lost.
            </p>
            {result.skipped.length > 0 && (
              <div>
                <p className="font-medium">Left out ({result.skipped.length})</p>
                <ul className="max-h-24 overflow-y-auto text-xs text-muted-foreground">
                  {result.skipped.map((s) => (
                    <li key={s.title}>
                      {s.title}: {s.reason}, which the import would lose
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogAction onClick={onClose}>Done</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
