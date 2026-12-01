import type { AppRouter } from "@backend/trpc-server";
import type { inferRouterOutputs } from "@trpc/server";
import { FC, ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { trpc } from "../../utils/trpc";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { NumberField } from "../ui/number-field";
import { Switch } from "../ui/switch";

type Outputs = inferRouterOutputs<AppRouter>;
type Status = Outputs["songRequestStatus"];
type Settings = Status["settings"];
type NumericKey = { [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings];

const Field: FC<{ label: string; hint?: ReactNode; children: ReactNode }> = ({
  label,
  hint,
  children
}) => (
  // the hint stays outside the <label>, or it becomes part of the field's accessible name
  <div className="flex flex-col gap-1">
    <label className="flex flex-col gap-1">
      <span className="font-medium">{label}</span>
      {children}
    </label>
    {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
  </div>
);

/** Empty, or an https address (what the backend accepts for another tunnel). */
const validPublicUrl = (url: string) => {
  if (!url) return true;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
};

/** Limits shown as number fields: [key, label, min, max]. */
const LIMITS: [NumericKey, string, number, number][] = [
  ["rateMax", "Songs per guest / 10 min", 1, 1000],
  ["rateLibrary", "Library picks per guest / 10 min", 1, 1000],
  ["rateAttempts", "Submits per guest / 10 min", 1, 1000],
  ["rateGlobal", "Songs for the party / 10 min", 1, 10000],
  ["ratePreview", "Previews per guest / 10 min", 1, 1000],
  ["ratePreviewGlobal", "Previews for the party / 10 min", 1, 10000],
  ["maxQueued", "Songs waiting to download", 1, 1000],
  ["maxDurationSec", "Longest song (seconds)", 60, 7200],
  ["downloadTimeoutSec", "Download timeout (seconds)", 30, 3600]
];

/** The song request server's settings; saving restarts a running server. */
export const SongRequestSettingsForm: FC<{ status: Status; onSaved: () => void }> = ({
  status,
  onSaved
}) => {
  const [draft, setDraft] = useState<Settings>(status.settings);
  const [autoStart, setAutoStart] = useState(status.autoStart);
  // a save elsewhere (or the first load) resets the form
  const savedJson = JSON.stringify([status.settings, status.autoStart]);
  useEffect(() => {
    setDraft(status.settings);
    setAutoStart(status.autoStart);
  }, [savedJson]);
  const dirty = JSON.stringify([draft, autoStart]) !== savedJson;
  // what the backend would reject: keep Save off instead of a validation error
  const invalid = !validPublicUrl(draft.publicUrl) || !draft.outDir.trim() || !draft.ytdlp.trim();

  const save = trpc.songRequestSaveSettings.useMutation({
    onSuccess: () => {
      toast.success(status.running ? "Saved, server restarted" : "Saved");
      onSaved();
    },
    onError: (err) => toast.error(err.message)
  });
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  return (
    <form
      className="flex flex-col gap-3 p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ settings: draft, autoStart });
      }}
    >
      <Switch checked={autoStart} onChange={setAutoStart} label="Start with LEDroom" />
      <Switch
        checked={draft.alertOverlay !== false}
        onChange={(on) => setDraft((d) => ({ ...d, alertOverlay: on }))}
        label="Show new requests over rekordbox (corner card)"
      />
      <Field label="Download folder" hint="Point rekordbox's Explorer at this folder.">
        <Input value={draft.outDir} onChange={(e) => set("outDir", e.target.value)} />
      </Field>
      <Field label="Public address">
        <NativeSelect
          value={draft.tunnel}
          onChange={(e) => set("tunnel", e.target.value as Settings["tunnel"])}
        >
          <option value="tailscale">Tailscale Funnel (mobile data works)</option>
          <option value="none">None: WiFi only, or another tunnel below</option>
        </NativeSelect>
      </Field>
      <Field
        label="Other tunnel's https address"
        hint={
          validPublicUrl(draft.publicUrl) ? (
            "Cloudflare Tunnel etc., pointed at the guest port. Empty with Tailscale = its own address."
          ) : (
            <span className="text-destructive">Must be an https:// address, or empty.</span>
          )
        }
      >
        <Input
          value={draft.publicUrl}
          placeholder="https://…"
          aria-invalid={!validPublicUrl(draft.publicUrl)}
          onChange={(e) => set("publicUrl", e.target.value.trim())}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Guest port">
          <NumberField
            value={draft.guestPort}
            min={1024}
            max={65535}
            onChange={(v) => set("guestPort", v)}
            aria-label="Guest port"
          />
        </Field>
        <Field label="WiFi IP for the QR code">
          <Input
            value={draft.guestHost}
            placeholder="auto"
            onChange={(e) => set("guestHost", e.target.value.trim())}
          />
        </Field>
      </div>
      <details className="flex flex-col gap-3">
        <summary className="font-medium cursor-pointer select-none">Limits and tools</summary>
        <div className="grid grid-cols-2 gap-3 pt-2">
          {LIMITS.map(([key, label, min, max]) => (
            <Field key={key} label={label}>
              <NumberField
                value={draft[key]}
                min={min}
                max={max}
                onChange={(v) => set(key, v)}
                aria-label={label}
              />
            </Field>
          ))}
        </div>
        <div className="pt-3">
          <Field
            label="yt-dlp command"
            hint={status.ytdlp.path ? `found: ${status.ytdlp.path}` : undefined}
          >
            <Input value={draft.ytdlp} onChange={(e) => set("ytdlp", e.target.value)} />
          </Field>
        </div>
      </details>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!dirty}
          onClick={() => {
            setDraft(status.settings);
            setAutoStart(status.autoStart);
          }}
        >
          Reset
        </Button>
        <Button type="submit" size="sm" disabled={!dirty || save.isPending || invalid}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
};
