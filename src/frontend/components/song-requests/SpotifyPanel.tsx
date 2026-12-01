import { LucideExternalLink, LucideLogOut } from "lucide-react";
import { FC, useEffect, useState } from "react";
import { toast } from "sonner";
import { trpc } from "../../utils/trpc";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";

/** Must match spotify.client.ts SPOTIFY_REDIRECT_URI (the Spotify app lists it as Redirect URI). */
const REDIRECT_URI = "http://127.0.0.1:43827/callback";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Tonight's Spotify request playlist: every request goes into "<party> <night>"
 * on the DJ's Spotify, which rekordbox shows in its Spotify folder.
 */
export const SpotifyPanel: FC = () => {
  const utils = trpc.useUtils();
  const status = trpc.songRequestSpotifyStatus.useQuery(undefined, { refetchInterval: 5000 });
  const refresh = () => void utils.songRequestSpotifyStatus.invalidate();
  const onError = (err: unknown) => toast.error(errorText(err));
  const configure = trpc.songRequestSpotifyConfigure.useMutation({ onSuccess: refresh, onError });
  const login = trpc.songRequestSpotifyLogin.useMutation({
    onSuccess: () => {
      refresh();
      toast.success("Spotify connected");
    },
    onError
  });
  const logout = trpc.songRequestSpotifyLogout.useMutation({ onSuccess: refresh, onError });

  const s = status.data;
  const [clientId, setClientId] = useState("");
  const [party, setParty] = useState("");
  useEffect(() => {
    if (!s) return;
    setClientId(s.clientId);
    setParty(s.party);
    // only when the saved values change, not on every poll
  }, [s?.clientId, s?.party]);

  if (!s) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
  const dirty = clientId.trim() !== s.clientId || party.trim() !== s.party;

  return (
    <div className="flex flex-col gap-3 p-3 text-sm">
      <p className="text-xs text-muted-foreground">
        Every request also goes into tonight&apos;s playlist on your Spotify, which rekordbox shows
        in its Spotify folder. Spotify links go in as they are; other songs are looked up by artist
        and title.
      </p>
      <label className="flex flex-col gap-1">
        <span className="font-medium">Party / venue</span>
        <Input
          value={party}
          placeholder="Party Requests"
          onChange={(e) => setParty(e.target.value)}
        />
      </label>
      <span className="-mt-2 text-xs text-muted-foreground">
        Tonight: <b>{s.playlist.name}</b>
        {s.playlist.count ? ` · ${s.playlist.count} songs` : ""}
        {s.playlist.url && (
          <a
            href={s.playlist.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 ml-1.5 underline"
          >
            open <LucideExternalLink className="size-3" />
          </a>
        )}
      </span>
      <label className="flex flex-col gap-1">
        <span className="font-medium">Spotify app Client ID</span>
        <Input
          value={clientId}
          placeholder="32 letters and digits"
          spellCheck={false}
          onChange={(e) => setClientId(e.target.value)}
        />
      </label>
      <details className="-mt-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer">How to get one (once, 2 minutes)</summary>
        <ol className="mt-1 ml-4 list-decimal space-y-0.5">
          <li>
            Open{" "}
            <a
              href="https://developer.spotify.com/dashboard"
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              developer.spotify.com/dashboard
            </a>{" "}
            and log in with your Premium account.
          </li>
          <li>Create app: any name, Web API ticked.</li>
          <li>
            Redirect URI: <code className="select-all">{REDIRECT_URI}</code>
          </li>
          <li>Copy the Client ID here, save, then Connect.</li>
        </ol>
      </details>
      {dirty && (
        <Button
          size="sm"
          className="self-start"
          disabled={configure.isPending}
          onClick={() => configure.mutate({ clientId: clientId.trim(), party: party.trim() })}
        >
          Save
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {s.connected ? (
          <>
            <span className="text-success">● Connected{s.user ? ` as ${s.user}` : ""}</span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => logout.mutate()}
              title="Disconnect Spotify"
            >
              <LucideLogOut /> Disconnect
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            disabled={!s.clientId || dirty || login.isPending}
            onClick={() => login.mutate()}
            title={!s.clientId ? "Enter and save the Client ID first" : undefined}
          >
            {login.isPending ? "Waiting for the browser…" : "Connect Spotify"}
          </Button>
        )}
      </div>
      {s.connected && (
        <Switch
          checked={s.enabled}
          onChange={(enabled) => configure.mutate({ enabled })}
          label="Add requests to the playlist"
        />
      )}
      {s.lastError && <p className="text-xs text-destructive break-words">{s.lastError}</p>}
    </div>
  );
};
