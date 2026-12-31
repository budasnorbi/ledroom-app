import { LucideLaptop, LucideMoon, LucideSun } from "lucide-react";
import { FC } from "react";
import { ThemePreference, useThemeStore } from "../store/theme.store";
import { Backups } from "./Backups";
import { DependencyList, StemMixerCheck, StripFirmware } from "./setup/Dependencies";
import { FoldersForm } from "./setup/Setup";
import { NasSync } from "./NasSync";
import { Segmented } from "./ui/segmented";
import { PluginSlot } from "../plugins";
import { PluginList } from "./PluginList";

/** App settings. WLED devices are managed on the Stage (one strip per device). */
export const SettingsDialog: FC = () => {
  const { preference, setPreference } = useThemeStore();

  return (
    <div className="flex min-w-0 flex-col gap-4 p-5 text-sm">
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
        <StripFirmware />
        <DependencyList />
      </div>
      <PluginList />
      <PluginSlot slot="settings" props={{}} />
      <NasSync />
      <Backups />
      <p className="text-muted-foreground">
        WLED controllers are added on the Stage: every strip there is one device.
      </p>
    </div>
  );
};
