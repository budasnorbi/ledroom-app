import { useMutation, useQuery } from "@tanstack/react-query";
import {
  LucideAudioWaveform,
  LucideCheck,
  LucideFolderOpen,
  LucideListMusic,
  LucideQrCode,
  LucideSparkles
} from "lucide-react";
import { FC, ReactNode, useId, useState } from "react";
import { queryClient, trpc } from "../../utils/trpc";
import { NavidromeSyncButton } from "../set-builder/NavidromeSync";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { DependencyList } from "./Dependencies";

/** The tabs a setup card or welcome card is for (App.tsx's pages). */
export type SetupTab = "show" | "sets" | "requests";

/** A folder path: typed in, or picked with the system dialog. */
export const FolderField: FC<{
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
}> = ({ label, hint, value, onChange }) => {
  const pick = useMutation(trpc.pickFolder.mutationOptions());
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
          aria-describedby={hint && `${id}-hint`}
        />
        <Button
          type="button"
          variant="outline"
          aria-label={`Browse for the ${label.toLowerCase()}`}
          disabled={pick.isPending}
          onClick={() =>
            pick.mutate(
              { defaultPath: value || undefined },
              { onSuccess: (dir) => dir && onChange(dir) }
            )
          }
        >
          <LucideFolderOpen /> Browse
        </Button>
      </div>
      {hint && (
        <span id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </span>
      )}
    </div>
  );
};

/** After folders changed: everything read from the old ones is read again. */
export function refetchAfterSetup() {
  void queryClient.invalidateQueries(trpc.appConfigStatus.queryFilter());
  void queryClient.invalidateQueries(trpc.getSongsList.queryFilter());
  void queryClient.invalidateQueries(trpc.getPlaylists.queryFilter());
  void queryClient.invalidateQueries(trpc.setsLibrary.queryFilter());
  void queryClient.invalidateQueries(trpc.songRequestStatus.queryFilter());
}

const REKORDBOX_HINT = "The folder with master.db (rekordbox's own data folder).";
const ANALYSIS_HINT = "Section marks and mix bands are kept here.";

/** The rekordbox and analysis folders (setup card of LED Show / Set Builder, Settings). */
export const FoldersForm: FC<{
  withAnalysis: boolean;
  submitLabel: string;
  extra?: ReactNode;
}> = ({ withAnalysis, submitLabel, extra }) => {
  const status = useQuery(trpc.appConfigStatus.queryOptions());
  // null: not edited, the saved folder shows
  const [rekordboxDir, setRekordboxDir] = useState<string | null>(null);
  const [analysisDir, setAnalysisDir] = useState<string | null>(null);
  const save = useMutation(trpc.appConfigSave.mutationOptions());
  if (!status.data) return null;
  const folders = status.data.folders;
  const rekordbox = rekordboxDir ?? folders.rekordboxDir;
  const analysis = analysisDir ?? folders.analysisDir;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          { rekordboxDir: rekordbox, ...(withAnalysis && { analysisDir: analysis }) },
          {
            onSuccess: (next) => {
              queryClient.setQueryData(trpc.appConfigStatus.queryKey(), next);
              setRekordboxDir(null);
              setAnalysisDir(null);
              refetchAfterSetup();
            }
          }
        );
      }}
    >
      <FolderField
        label="rekordbox folder"
        hint={REKORDBOX_HINT}
        value={rekordbox}
        onChange={setRekordboxDir}
      />
      {withAnalysis && (
        <FolderField
          label="Analysis folder"
          hint={ANALYSIS_HINT}
          value={analysis}
          onChange={setAnalysisDir}
        />
      )}
      {extra}
      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {save.error.message}
        </p>
      )}
      <Button type="submit" className="self-end" disabled={save.isPending || !rekordbox.trim()}>
        {submitLabel}
      </Button>
    </form>
  );
};

/** The download folder of the song requests (its setup card). */
const RequestsForm: FC = () => {
  const status = useQuery(trpc.songRequestStatus.queryOptions());
  const [outDir, setOutDir] = useState<string | null>(null);
  const save = useMutation(trpc.songRequestSaveSettings.mutationOptions());
  if (!status.data) return null;
  const value = outDir ?? status.data.settings.outDir;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ settings: { outDir: value } }, { onSuccess: refetchAfterSetup });
      }}
    >
      <FolderField
        label="Download folder"
        hint="Requested songs are downloaded here. Point StemMixer's watch folder at it to get them into rekordbox."
        value={value}
        onChange={setOutDir}
      />
      <DependencyList only={["yt-dlp", "ffmpeg", "deno"]} missingOnly />
      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {save.error.message}
        </p>
      )}
      <Button type="submit" className="self-end" disabled={save.isPending || !value.trim()}>
        Save and open Song Requests
      </Button>
    </form>
  );
};

const TABS: Record<SetupTab, { title: string; blurb: string; icon: FC<{ className?: string }> }> = {
  show: {
    title: "LED Show",
    blurb: "Program light shows on your rekordbox tracks, beat-synced to WLED strips.",
    icon: LucideSparkles
  },
  sets: {
    title: "Set Builder",
    blurb: "Plan DJ sets by key and energy, synced to rekordbox playlists.",
    icon: LucideListMusic
  },
  requests: {
    title: "Song Requests",
    blurb: "Guests send songs from a QR code; downloads land in a folder.",
    icon: LucideQrCode
  }
};

/** Shown in place of a tab until what it needs is saved; it can't be skipped. */
export const SetupCard: FC<{ tab: SetupTab }> = ({ tab }) => {
  const { title, icon: Icon } = TABS[tab];
  return (
    <div className="flex items-center justify-center flex-1 min-h-0 p-6 overflow-y-auto">
      <div className="flex flex-col w-full max-w-lg gap-5 p-6 border rounded-xl bg-card text-card-foreground">
        <div className="flex items-center gap-3">
          <Icon className="size-6 text-primary" />
          <div>
            <h2 className="text-base font-semibold">Set up {title}</h2>
            <p className="text-sm text-muted-foreground">
              Pick the folders it needs. You can change them later in Settings.
            </p>
          </div>
        </div>
        {tab === "requests" ? (
          <RequestsForm />
        ) : (
          <FoldersForm
            withAnalysis={tab === "show"}
            submitLabel={`Save and open ${title}`}
            extra={
              tab === "sets" && (
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-muted-foreground">
                    Optional: mirror your sets to a Navidrome server.
                  </span>
                  <NavidromeSyncButton />
                </div>
              )
            }
          />
        )}
      </div>
    </div>
  );
};

/** First launch: what each tab does, and whether it is set up. */
export const WelcomeScreen: FC<{ onPick: (tab: SetupTab) => void }> = ({ onPick }) => {
  const status = useQuery(trpc.appConfigStatus.queryOptions());
  const ready: Record<SetupTab, boolean> = {
    show: !!status.data?.rekordbox,
    sets: !!status.data?.rekordbox,
    requests: !!status.data?.requests
  };
  return (
    <div className="flex flex-col items-center justify-center flex-1 gap-8 p-6 overflow-y-auto">
      <div className="flex flex-col items-center gap-2 text-center">
        <div className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <LucideAudioWaveform className="size-8 text-primary" />
          Welcome to LEDroom
        </div>
        <p className="text-sm text-muted-foreground">Pick where to start.</p>
      </div>
      <div className="grid w-full max-w-3xl gap-4 sm:grid-cols-3">
        {(Object.keys(TABS) as SetupTab[]).map((tab) => {
          const { title, blurb, icon: Icon } = TABS[tab];
          return (
            <button
              key={tab}
              type="button"
              onClick={() => onPick(tab)}
              className="flex flex-col gap-2 p-5 text-left transition-colors border rounded-xl bg-card text-card-foreground hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Icon className="size-6 text-primary" />
              <span className="font-semibold">{title}</span>
              <span className="text-sm text-muted-foreground">{blurb}</span>
              <span className="flex items-center gap-1 mt-auto text-xs font-medium">
                {ready[tab] ? (
                  <>
                    <LucideCheck className="size-3.5" /> Ready
                  </>
                ) : (
                  "Set up"
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
