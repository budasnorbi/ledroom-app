import type { Region } from "@backend/nest/features/led/led.types";
import type { PluginId } from "@backend/nest/features/plugins/plugins";
import type { FC } from "react";
import { NavidromeSyncButton } from "./NavidromeSync";
import { OffMarks } from "./OffMarks";
import { RegionNote } from "./RegionNote";
import { ReviewButton, ShowReview } from "./ShowReview";
import { usePlugin } from "./use-plugin";
import { WavToFlac } from "./WavToFlac";

/** The places in the app plugins can put something, with what they are told there. */
interface Slots {
  /** A section in Settings. */
  settings: object;
  /** The open song's buttons on the show page. */
  song: { songId: string; title: string };
  /** In the place of the selected region's settings, while the show is reviewed. */
  review: { songId: string; title: string };
  /** Under the selected region's settings. */
  region: { region: Region };
  /** The bar over a DJ set. */
  set: object;
}

/** What each plugin (backend plugins.ts) shows where. */
const VIEWS: { [S in keyof Slots]: { plugin: PluginId; View: FC<Slots[S]> }[] } = {
  settings: [{ plugin: "wav-to-flac", View: WavToFlac }],
  song: [
    { plugin: "show-feedback", View: ReviewButton },
    { plugin: "show-feedback", View: OffMarks }
  ],
  review: [{ plugin: "show-feedback", View: ShowReview }],
  region: [{ plugin: "show-feedback", View: RegionNote }],
  set: [{ plugin: "navidrome", View: NavidromeSyncButton }]
};

const IfOn: FC<{ plugin: PluginId; children: React.ReactNode }> = ({ plugin, children }) =>
  usePlugin(plugin) ? children : null;

/** Shows the switched-on plugins' parts for one place in the app. */
export function PluginSlot<S extends keyof Slots>({ slot, props }: { slot: S; props: Slots[S] }) {
  return VIEWS[slot].map(({ plugin, View }) => (
    <IfOn key={plugin} plugin={plugin}>
      <View {...props} />
    </IfOn>
  ));
}
