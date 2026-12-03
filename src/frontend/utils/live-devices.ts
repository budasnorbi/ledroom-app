import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";
import { trpc } from "./trpc";

/**
 * Several Stage views can be on screen at once, each needing live LED frames from
 * some devices. The backend keeps one set of streamed devices, so every view claims
 * its devices here and the union is sent (once per change).
 */
const claims = new Map<symbol, string[]>();
let lastSent = "";
let pending = false;

function flush(send: (deviceIds: string[]) => void) {
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    const ids = [...new Set([...claims.values()].flat())].sort();
    const key = ids.join(",");
    if (key === lastSent) return;
    lastSent = key;
    send(ids);
  });
}

/** Stream live frames of these devices while the calling component is mounted. */
export function useLiveDevices(deviceIds: string[]): void {
  const setLive = useMutation(trpc.wledSetLiveDevices.mutationOptions());
  const key = [...deviceIds].sort().join(",");
  useEffect(() => {
    const token = Symbol();
    const send = (ids: string[]) => setLive.mutate({ deviceIds: ids });
    claims.set(token, key ? key.split(",") : []);
    flush(send);
    return () => {
      claims.delete(token);
      flush(send);
    };
  }, [key]);
}
