import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, trpc } from "@render/utils/trpc";
import { LucideLaptop, LucideMoon, LucideSun, LucideX } from "lucide-react";
import { FC } from "react";
import { ThemePreference, useThemeStore } from "../store/theme.store";
import { learnedTaste } from "../utils/learned-taste";
import { withTaste } from "./EffectTasteButtons";
import { SetBuilderSettings } from "./set-builder/SetBuilderSettings";
import { Button } from "./ui/button";
import { Segmented } from "./ui/segmented";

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
      <SetBuilderSettings />
      <EffectTasteList />
      <LearnedTasteList />
      <p className="text-muted-foreground">
        WLED controllers are added on the Stage: every strip there is one device.
      </p>
    </div>
  );
};

/** The favorite and banned effects (set with the star / ban next to a region's effect). */
const EffectTasteList: FC = () => {
  const taste = useQuery(trpc.effectTaste.queryOptions());
  const save = useMutation(trpc.saveEffectTaste.mutationOptions());
  if (!taste.data) return null;
  const clear = (name: string) => {
    const next = withTaste(taste.data, name, null);
    queryClient.setQueryData(trpc.effectTaste.queryKey(undefined), next);
    save.mutate(next);
  };
  const list = (title: string, names: string[]) => (
    <div className="flex flex-col gap-1">
      <span className="font-medium">{title}</span>
      {names.length ? (
        <div className="flex flex-wrap gap-1">
          {names.map((name) => (
            <span
              key={name}
              className="flex items-center gap-1 py-0.5 pl-2 pr-1 text-xs border rounded-full"
            >
              {name.replace(/^Fest /, "")}
              <button
                type="button"
                className="rounded-full hover:bg-accent"
                aria-label={`Remove ${name}`}
                onClick={() => clear(name)}
              >
                <LucideX className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">None</span>
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      {list("Favorite effects", taste.data.favorites)}
      {list("Banned effects", taste.data.bans)}
      <span className="text-xs text-muted-foreground">
        Set them with the star and ban buttons next to a region&apos;s effect. Generate uses
        favorites more often and never banned ones (the build-up&apos;s strobe and comets stay).
      </span>
    </div>
  );
};

/**
 * What the app learned from the user's edits (effects swapped in the editor,
 * effects of approved shows), per section kind; resettable.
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
          Nothing yet. Swapping a region&apos;s effect and approving shows teaches the generator.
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
