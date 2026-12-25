import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, trpc } from "@render/utils/trpc";
import { LucideLaptop, LucideMoon, LucideSun } from "lucide-react";
import { FC } from "react";
import { ThemePreference, useThemeStore } from "../store/theme.store";
import { learnedTaste } from "../utils/learned-taste";
import { Backups } from "./Backups";
import { Button } from "./ui/button";
import { DependencyList, StemMixerCheck } from "./setup/Dependencies";
import { FoldersForm } from "./setup/Setup";
import { Segmented } from "./ui/segmented";
import { WavToFlac } from "./WavToFlac";

/** App settings. WLED devices are managed on the Stage (one strip per device). */
export const SettingsDialog: FC = () => {
  const { preference, setPreference } = useThemeStore();

  return (
    <div className="flex flex-col gap-4 p-5 text-sm">
      <h2 className="text-base font-semibold">Settings</h2>
      <div className="flex flex-col gap-1.5">
        <span className="font-medium">Theme</span>
        <Segmented<ThemePreference>
          aria-label="Theme"
          value={preference}
          onChange={setPreference}
          options={[
            {
              value: "system",
              label: (
                <>
                  <LucideLaptop className="size-4" /> System
                </>
              ),
              title: "Follow the operating system"
            },
            {
              value: "light",
              label: (
                <>
                  <LucideSun className="size-4" /> Light
                </>
              )
            },
            {
              value: "dark",
              label: (
                <>
                  <LucideMoon className="size-4" /> Dark
                </>
              )
            }
          ]}
        />
        <span className="text-muted-foreground">
          System follows the Windows light/dark setting and switches with it.
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="font-medium">Folders</span>
        <FoldersForm submitLabel="Save folders" />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="font-medium">Dependencies</span>
        <StemMixerCheck />
        <DependencyList />
      </div>
      <WavToFlac />
      <Backups />
      <LearnedTasteList />
      <p className="text-muted-foreground">
        WLED controllers are added on the Stage: every strip there is one device.
      </p>
    </div>
  );
};

/**
 * What the app learned from the user's edits (effects swapped in the editor or
 * from the effect bank), per section kind; resettable.
 */
const LearnedTasteList: FC = () => {
  const stats = useQuery(trpc.editStats.queryOptions());
  const reset = useMutation(trpc.resetEditStats.mutationOptions());
  if (!stats.data) return null;
  const learned = learnedTaste(stats.data);
  const short = (names: string[]) => names.map((n) => n.replace(/^Fest /, "")).join(", ") || "–";
  const rows = (["calm", "build", "drop"] as const).filter(
    (k) => learned[k].liked.length || learned[k].disliked.length
  );
  return (
    <div className="flex flex-col gap-1" data-learned>
      <span className="font-medium">Learned from your edits</span>
      {rows.length ? (
        <ul className="text-xs">
          {rows.map((k) => (
            <li key={k}>
              <span className="capitalize">{k}</span>: more {short(learned[k].liked)} · less{" "}
              {short(learned[k].disliked)}
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-xs text-muted-foreground">
          Nothing yet. Swapping a region&apos;s effect is counted here.
        </span>
      )}
      <Button
        variant="ghost"
        size="xs"
        className="self-start"
        onClick={() =>
          reset.mutate(undefined, {
            onSuccess: (s) => queryClient.setQueryData(trpc.editStats.queryKey(undefined), s)
          })
        }
      >
        Forget what was learned
      </Button>
    </div>
  );
};
