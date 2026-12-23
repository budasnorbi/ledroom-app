import type { WledCatalog } from "@backend/nest/features/led/led.types";
import { useQuery } from "@tanstack/react-query";
import { queryClient, trpc } from "@render/utils/trpc";

/**
 * The show device: the stage's first strip. Regions name no strip; their effect
 * numbers refer to this one's effect list, which the editor shows (the backend's
 * showDevice()). The other strips find effects by name.
 */
const showDeviceId = (): string =>
  queryClient.getQueryData(trpc.wledListDevices.queryKey())?.[0]?.id ?? "";

/** The show device's effect list if it is loaded (outside React). */
export const showCatalog = (): WledCatalog | undefined =>
  queryClient.getQueryData(trpc.wledGetCatalog.queryKey({ deviceId: showDeviceId() }));

/** Loads the show device's effect list; null when the stage has no strip. Fails when it was never reachable. */
export async function fetchShowCatalog(): Promise<WledCatalog | null> {
  const devices = await queryClient.fetchQuery(
    trpc.wledListDevices.queryOptions(undefined, { staleTime: Infinity })
  );
  if (!devices[0]) return null;
  return queryClient.fetchQuery(
    trpc.wledGetCatalog.queryOptions({ deviceId: devices[0].id }, { staleTime: Infinity })
  );
}

/** The show device's effect list. */
export function useShowCatalog(enabled = true) {
  const deviceId = useQuery(trpc.wledListDevices.queryOptions()).data?.[0]?.id ?? "";
  return useQuery(
    trpc.wledGetCatalog.queryOptions(
      { deviceId },
      { enabled: enabled && !!deviceId, staleTime: Infinity, retry: false }
    )
  );
}
