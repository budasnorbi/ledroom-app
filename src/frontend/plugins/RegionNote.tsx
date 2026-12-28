import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { useQuery } from "@tanstack/react-query";
import { LucideSend } from "lucide-react";
import { FC, useState } from "react";
import { toast } from "sonner";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { regionNoteMessage } from "../utils/region-note";
import { regionSpanText } from "../utils/region-span";
import { useShowCatalog } from "../utils/show-device";
import { trpc } from "@render/utils/trpc";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";

/** Notes started and not sent yet, by region: another region selected meanwhile doesn't lose them. */
const drafts = new Map<string, string>();

/**
 * A note about the selected region for Claude: Send copies it with the region's
 * whole context (regionNoteMessage) to paste into the chat, so no back and forth
 * about which region and what it plays.
 */
export const RegionNote: FC<{ region: LedRegion }> = ({ region }) => {
  const [note, setNoteState] = useState(drafts.get(region.id) ?? "");
  const setNote = (text: string) => {
    setNoteState(text);
    if (text) drafts.set(region.id, text);
    else drafts.delete(region.id);
  };
  const original = useWavesurferStore((s) =>
    region.parentId ? s.ledRegions[region.parentId] : undefined
  );
  const barTimesMs = useWavesurferStore((s) => s.barTimesMs);
  const catalog = useShowCatalog();
  const generated = useQuery(trpc.generatedShow.queryOptions({ songId: region.songId }));

  const send = () => {
    if (!note.trim()) return;
    const nameOf = (r: LedRegion) => catalog.data?.effects[r.effect.fx]?.replace(/^Fest /, "");
    // the playhead now: what is heard while playing, else where it stands
    const { ws, heardTimeMs, ledRegions } = useWavesurferStore.getState();
    const atMs = ws
      ? ws.isPlaying() && heardTimeMs
        ? heardTimeMs()
        : ws.getCurrentTime() * 1000
      : undefined;
    const onAir =
      atMs === undefined
        ? []
        : Object.values(ledRegions)
            .filter(
              (r) =>
                r.id !== region.id &&
                r.songId === region.songId &&
                r.startMs <= atMs &&
                atMs < r.endMs
            )
            .map((r) => ({ region: r, effectName: nameOf(r) }));
    const message = regionNoteMessage(region, note, {
      span: regionSpanText(region, barTimesMs),
      effectName: nameOf(region),
      originalLabel: original?.label,
      why: generated.data?.why[region.id],
      atMs,
      onAir
    });
    navigator.clipboard
      .writeText(message)
      .then(() => {
        toast("Note copied: paste it in the Claude chat (Ctrl+V)");
        setNote("");
      })
      .catch(() => toast.error("Could not copy the note to the clipboard"));
  };

  return (
    <div className="flex items-end gap-2 text-sm">
      <Textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
        }}
        placeholder="Note for Claude about this region…"
        aria-label="Note for Claude about this region"
        className="min-h-8 py-1.5"
        rows={1}
      />
      <Button
        size="sm"
        onClick={send}
        disabled={!note.trim()}
        title="Copy the note with this region's context, to paste in the Claude chat (Ctrl+Enter)"
      >
        <LucideSend aria-hidden />
        Send
      </Button>
    </div>
  );
};
