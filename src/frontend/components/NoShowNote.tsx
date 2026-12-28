import { useQuery } from "@tanstack/react-query";
import { trpc } from "@render/utils/trpc";
import { FC } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";

/** Under the open song's title: making its show in the background failed, and why. */
export const NoShowNote: FC<{ songId: string }> = ({ songId }) => {
  const empty = useWavesurferStore((s) => Object.keys(s.ledRegions).length === 0);
  const why = useQuery(
    trpc.noShowReason.queryOptions({ songId }, { enabled: empty, refetchInterval: 10_000 })
  );
  if (!empty || !why.data?.failed) return null;
  return (
    <div className="text-xs truncate text-warning" title={why.data.text}>
      {why.data.text}
    </div>
  );
};
