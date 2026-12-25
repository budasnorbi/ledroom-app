import type { PluginId } from "@backend/nest/features/plugins/plugins";
import { useQuery } from "@tanstack/react-query";
import { queryClient, trpc } from "../utils/trpc";

const isOn = (plugins: { id: PluginId; enabled: boolean }[] | null | undefined, id: PluginId) =>
  !!plugins?.find((p) => p.id === id)?.enabled;

/** Whether a plugin is switched on in Settings (false until known). */
export const usePlugin = (id: PluginId): boolean =>
  isOn(useQuery(trpc.plugins.queryOptions(undefined, { staleTime: Infinity })).data, id);

/** The same, for event handlers outside React's render. */
export const pluginOn = (id: PluginId): boolean =>
  isOn(queryClient.getQueryData(trpc.plugins.queryKey()), id);
