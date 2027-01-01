import { LucideArrowLeft, LucideLaptop, LucideMoon, LucideSun } from "lucide-react";
import { FC, useEffect, useState } from "react";
import { PluginSlot } from "../plugins";
import { ThemePreference, useThemeStore } from "../store/theme.store";
import { Backups } from "./Backups";
import { NasSync } from "./NasSync";
import { PluginList } from "./PluginList";
import { SettingsSection } from "./SettingsSection";
import { DependencyList, StemMixerCheck, StripFirmware } from "./setup/Dependencies";
import { FoldersForm } from "./setup/Setup";
import { Button } from "./ui/button";
import { Segmented } from "./ui/segmented";

const Theme: FC = () => {
  const { preference, setPreference } = useThemeStore();
  return (
    <SettingsSection
      title="Theme"
      description="System follows this computer's light/dark setting and switches with it."
    >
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
    </SettingsSection>
  );
};

/** The page's parts, one shown at a time. The readme names them ("Settings > Backups"). */
const PARTS: { name: string; content: FC }[] = [
  {
    name: "General",
    content: () => (
      <>
        <Theme />
        <SettingsSection title="Folders">
          <FoldersForm submitLabel="Save folders" />
        </SettingsSection>
        <p className="text-muted-foreground">
          WLED controllers are added on the Stage: every strip there is one device.
        </p>
      </>
    )
  },
  {
    name: "Programs and firmware",
    content: () => (
      <SettingsSection title="Programs and firmware">
        <StemMixerCheck />
        <StripFirmware />
        <DependencyList />
      </SettingsSection>
    )
  },
  {
    name: "Plugins",
    content: () => (
      <>
        <PluginList />
        <PluginSlot slot="settings" props={{}} />
      </>
    )
  },
  { name: "Sync between computers", content: NasSync },
  { name: "Backups", content: Backups }
];

/** App settings. WLED devices are managed on the Stage (one strip per device). */
export const SettingsPage: FC<{ onClose: () => void }> = ({ onClose }) => {
  const [open, setOpen] = useState(PARTS[0]);
  const Content = open.content;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // a question open on top (restore a backup) takes its own Escape
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <main
      data-settings-page
      className="absolute inset-0 z-10 flex gap-2 bg-background px-2 pb-2 text-sm text-card-foreground"
    >
      <nav
        aria-label="Settings"
        className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto rounded-xl bg-card p-2"
      >
        <Button variant="ghost" className="mb-2 justify-start" onClick={onClose}>
          <LucideArrowLeft /> Back
        </Button>
        <h1 className="px-2.5 pb-1.5 text-base font-semibold">Settings</h1>
        {PARTS.map((part) => (
          <Button
            key={part.name}
            variant={part === open ? "secondary" : "ghost"}
            aria-current={part === open ? "page" : undefined}
            className="justify-start"
            onClick={() => setOpen(part)}
          >
            {part.name}
          </Button>
        ))}
      </nav>
      <div key={open.name} className="min-w-0 flex-1 overflow-y-auto rounded-xl bg-card">
        <div className="flex max-w-2xl flex-col gap-8 px-6 py-5">
          <Content />
        </div>
      </div>
    </main>
  );
};
