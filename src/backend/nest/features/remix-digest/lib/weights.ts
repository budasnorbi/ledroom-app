import { normalize } from "./text";

export interface WeightKey {
  kind: "remixer" | "uploader" | "genre" | "seed";
  key: string;
  label: string;
}

/** The taste-weight keys a track contributes to / is scored by. */
export function weightKeys(t: {
  remixer: string | null;
  uploader: string;
  uploaderId: string;
  genre: string | null;
  seedId: number | null;
  seedLabel?: string | null;
}): WeightKey[] {
  const keys: WeightKey[] = [];
  if (t.remixer && normalize(t.remixer))
    keys.push({ kind: "remixer", key: normalize(t.remixer), label: t.remixer });
  keys.push({ kind: "uploader", key: t.uploaderId, label: t.uploader });
  if (t.genre && normalize(t.genre))
    keys.push({ kind: "genre", key: normalize(t.genre), label: t.genre });
  if (t.seedId != null)
    keys.push({ kind: "seed", key: String(t.seedId), label: t.seedLabel ?? `seed #${t.seedId}` });
  return keys;
}
