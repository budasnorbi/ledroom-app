import { FC, useEffect, useState } from "react";
import { toast } from "sonner";
import { trpc } from "../../utils/trpc";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The rekordbox playlist every request's file goes into, through StemMixer
 * inside rekordbox (rekordbox's own import: downloads join the collection,
 * library picks keep their cues).
 */
export const RekordboxPlaylistPanel: FC = () => {
  const utils = trpc.useUtils();
  const status = trpc.songRequestRekordboxStatus.useQuery(undefined, { refetchInterval: 5000 });
  const configure = trpc.songRequestRekordboxConfigure.useMutation({
    onSuccess: () => void utils.songRequestRekordboxStatus.invalidate(),
    onError: (err) => toast.error(errorText(err))
  });
  const s = status.data;
  const [playlist, setPlaylist] = useState("");
  useEffect(() => {
    if (s) setPlaylist(s.playlist);
    // only when the saved name changes, not on every poll
  }, [s?.playlist]);

  if (!s) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
  const dirty = playlist.trim() !== s.playlist && playlist.trim() !== "";

  return (
    <div className="flex flex-col gap-3 p-3 text-sm">
      <p className="text-xs text-muted-foreground">
        Every request&apos;s file goes into this rekordbox playlist through StemMixer: downloads are
        imported and analysed by rekordbox, songs from your collection keep their cues. Create the
        playlist in rekordbox once (a normal playlist).
      </p>
      <span className={s.stemMixer ? "text-success" : "text-muted-foreground"}>
        {s.stemMixer
          ? `● Connected: ${s.stemMixer}`
          : "○ rekordbox with StemMixer is not running"}
      </span>
      <label className="flex flex-col gap-1">
        <span className="font-medium">Playlist in rekordbox</span>
        <Input value={playlist} onChange={(e) => setPlaylist(e.target.value)} />
      </label>
      {dirty && (
        <Button
          size="sm"
          className="self-start"
          disabled={configure.isPending}
          onClick={() => configure.mutate({ playlist: playlist.trim() })}
        >
          Save
        </Button>
      )}
      <Switch
        checked={s.enabled}
        onChange={(enabled) => configure.mutate({ enabled })}
        label="Add requests to the rekordbox playlist"
      />
      {s.lastError && <p className="text-xs text-destructive">{s.lastError}</p>}
    </div>
  );
};
