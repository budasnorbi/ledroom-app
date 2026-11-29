import { FC } from "react";
import { useSetBuilderStore } from "../../store/set-builder.store";
import { Switch } from "../ui/switch";

/** The Set Builder's part of the Settings. */
export const SetBuilderSettings: FC = () => {
  const showRecommendations = useSetBuilderStore((s) => s.showRecommendations);
  const set = useSetBuilderStore((s) => s.set);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium">Set Builder</span>
      <Switch
        checked={showRecommendations}
        onChange={(on) => set({ showRecommendations: on })}
        label="Track recommendations"
      />
      <span className="text-muted-foreground">
        The &quot;Next track&quot; column that suggests what fits after the picked track. Off: the
        set and the library get its room.
      </span>
    </div>
  );
};
