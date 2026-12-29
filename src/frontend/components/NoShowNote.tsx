import { useQuery } from "@tanstack/react-query";
import { trpc } from "@render/utils/trpc";
import { FC } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";

/**
 * Under the open song's title: making its show in the background failed, and why, or where the
 * generator doubts the show's arrangement.
 */
export const NoShowNote: FC<{ songId: string }> = ({ songId }) => {
  const empty = useWavesurferStore((s) => Object.keys(s.ledRegions).length === 0);
  const why = useQuery(
    trpc.noShowReason.queryOptions({ songId }, { enabled: empty, refetchInterval: 10_000 })
  );
  const doubts = useQuery(trpc.showDoubts.queryOptions(undefined, { refetchInterval: 10_000 }));
  const doubt = doubts.data?.[songId];
  const text = empty
    ? why.data?.failed && why.data.text
    : doubt?.length && `Check the ${doubt.join("; ")}`;
  if (!text) return null;
  return (
    <div className="text-xs truncate text-warning" title={text}>
      {text}
    </div>
  );
};
