import { useQuery } from "@tanstack/react-query";
import { LucideTriangleAlert } from "lucide-react";
import { FC } from "react";
import { trpc } from "../utils/trpc";

/** A bar over every page while another rekordbox than the one LEDroom works with is there. */
export const RekordboxVersion: FC = () => {
  const s = useQuery(trpc.dependenciesStatus.queryOptions()).data?.stemMixer;
  if (!s?.available) return null;
  const need = s.requiredVersion;
  let text: string | null = null;
  if (s.running && s.running !== need)
    text = `rekordbox ${s.running} is open. LEDroom only works with ${need}: close it${
      s.supported ? ` and open rekordbox ${need}` : ` and install rekordbox ${need}`
    }.`;
  else if (!s.supported)
    text = s.rekordbox
      ? `Only rekordbox ${s.rekordbox.version ?? "of an unknown version"} was found. LEDroom only works with ${need}: install it.`
      : `rekordbox was not found. LEDroom needs rekordbox ${need}.`;
  if (!text) return null;
  return (
    <div
      role="alert"
      className="flex items-center gap-2 border-b bg-destructive/15 px-3 py-1.5 text-sm"
    >
      <LucideTriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
      {text}
    </div>
  );
};
