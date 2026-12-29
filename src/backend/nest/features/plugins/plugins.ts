import { FOLDERS_KEY } from "../app-config/folders";
import type { TimelineRepository } from "../led/timeline.repository";

/**
 * LEDroom's plugins: features not every DJ needs, each switched on and off in Settings.
 * They are part of the app, no code from elsewhere is loaded. A plugin's UI goes in
 * src/frontend/plugins/index.tsx; its backend asks pluginEnabled() before doing anything by itself.
 */
export const PLUGINS = [
  {
    id: "show-generator",
    name: "Show generator",
    description: "Makes a light show by itself for every new song rekordbox analyses."
  },
  {
    id: "show-feedback",
    name: "Show feedback",
    description: "Mark moments that feel off with M, pick between versions of a part."
  },
  {
    id: "show-log",
    name: "Show log",
    description: "Keeps the shows you make as training data for a model of your looks."
  },
  {
    id: "wav-to-flac",
    name: "WAV to FLAC",
    description: "Converts WAV songs so rekordbox can read their energy tag."
  },
  {
    id: "navidrome",
    name: "Navidrome sync",
    description: "Mirrors your DJ sets as playlists on your Navidrome server."
  },
  {
    id: "set-phases",
    name: "Set phases",
    description: "Marks songs in rekordbox playlists named Warmup, Building, Peak and Hard."
  }
] as const;

export type PluginId = (typeof PLUGINS)[number]["id"];
export const PLUGIN_IDS = PLUGINS.map((p) => p.id) as [PluginId, ...PluginId[]];

/** appData: plugin id to whether it is on. */
const KEY = "plugins";
type Store = Pick<TimelineRepository, "getAppData" | "saveAppData">;

/**
 * The first start with plugins: all on where LEDroom was in use already (nothing goes
 * missing), all off on a new install.
 */
export function initPlugins(
  store: Store & Pick<TimelineRepository, "countRegionsBySong" | "listDevices">
): void {
  if (store.getAppData(KEY)) return;
  const used =
    Object.keys(store.countRegionsBySong()).length > 0 ||
    store.listDevices().length > 0 ||
    // used without strips, for the Set Builder: every start with rekordbox there saves its folder
    !!store.getAppData(FOLDERS_KEY);
  store.saveAppData(KEY, Object.fromEntries(PLUGIN_IDS.map((id) => [id, used])));
}

/** On without a store or before initPlugins (tests of a plugin alone). */
export function pluginEnabled(store: Store | undefined, id: PluginId): boolean {
  const saved = store?.getAppData(KEY) as Partial<Record<PluginId, boolean>> | null | undefined;
  return !saved || saved[id] === true;
}

export function setPlugin(store: Store, id: PluginId, enabled: boolean): void {
  store.saveAppData(KEY, { ...(store.getAppData(KEY) as object | null), [id]: enabled });
}
