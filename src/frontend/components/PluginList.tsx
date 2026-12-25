import { useMutation, useQuery } from "@tanstack/react-query";
import { FC } from "react";
import { queryClient, trpc } from "../utils/trpc";
import { Switch } from "./ui/switch";

/** Every plugin with its switch (Settings). */
export const PluginList: FC = () => {
  const plugins = useQuery(trpc.plugins.queryOptions(undefined, { staleTime: Infinity }));
  const set = useMutation(
    trpc.setPlugin.mutationOptions({
      onSuccess: (next, { id }) => {
        queryClient.setQueryData(trpc.plugins.queryKey(undefined), next);
        if (id === "set-phases") void queryClient.invalidateQueries(trpc.setsLibrary.queryFilter());
      }
    })
  );
  if (!plugins.data) return null;
  return (
    <div className="flex flex-col gap-1.5" data-plugins>
      <span className="font-medium">Plugins</span>
      <ul className="flex flex-col gap-2">
        {plugins.data.map((p) => (
          <li key={p.id}>
            <Switch
              checked={p.enabled}
              onChange={(enabled) => set.mutate({ id: p.id, enabled })}
              label={
                <span>
                  {p.name}
                  <span className="block text-xs text-muted-foreground">
                    {p.description}
                    {p.missing && ` ${p.missing}`}
                  </span>
                </span>
              }
            />
          </li>
        ))}
      </ul>
      {set.error && (
        <span role="alert" className="text-destructive">
          {set.error.message}
        </span>
      )}
    </div>
  );
};
