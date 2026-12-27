import { MAX_STAGE_NAME } from "@backend/nest/features/led/led.constants";
import type { StageObject, StripGroup, WledDevice } from "@backend/nest/features/led/led.types";
import { queryClient, trpc } from "@render/utils/trpc";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LucidePlus, LucideTrash2 } from "lucide-react";
import { FC, useState } from "react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";
import { Toggle } from "./ui/toggle";

interface Props {
  objects: StageObject[];
  /** The strips in no object. */
  strips: WledDevice[];
  onClose: () => void;
}

/** Names groups of strips regions can play on, and picks this stage's strips in each. */
export const StripGroupsDialog: FC<Props> = (props) => {
  const saved = useQuery(trpc.stripGroups.queryOptions());
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Strip groups</DialogTitle>
          <DialogDescription>
            A region can play on one group instead of every strip: pick it under Strips in the
            region&apos;s settings. A strip can be in several groups. The names are shared by all
            stages, the strips in them are this stage&apos;s; a group with no strips here plays on
            all of them.
          </DialogDescription>
        </DialogHeader>
        {saved.data ? (
          <GroupsForm {...props} saved={saved.data.map(({ id, name }) => ({ id, name }))} />
        ) : (
          <Spinner />
        )}
      </DialogContent>
    </Dialog>
  );
};

const toggled = (groups: string[] | undefined, id: string, on: boolean): string[] => {
  const rest = (groups ?? []).filter((g) => g !== id);
  return on ? [...rest, id] : rest;
};

function GroupsForm({
  objects: savedObjects,
  strips,
  saved,
  onClose
}: Props & { saved: StripGroup[] }) {
  const [groups, setGroups] = useState(saved);
  const [objects, setObjects] = useState(savedObjects);
  const [loose, setLoose] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(strips.map((s) => [s.id, s.groups ?? []]))
  );
  const save = useMutation(
    trpc.stageSaveGroups.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries(trpc.stripGroups.queryFilter());
        queryClient.invalidateQueries(trpc.stageObjects.queryFilter());
        queryClient.invalidateQueries(trpc.wledListDevices.queryFilter());
        onClose();
      },
      onError: (error) => toast.error(`Saving the groups failed: ${error.message}`)
    })
  );
  const setLine = (objectId: string, index: number, group: string, on: boolean) =>
    setObjects((all) =>
      all.map((o) =>
        o.id === objectId
          ? {
              ...o,
              lines: o.lines.map((l, i) =>
                i === index ? { ...l, groups: toggled(l.groups, group, on) } : l
              )
            }
          : o
      )
    );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ groups, objects, strips: loose });
      }}
    >
      <div className="my-4 flex max-h-[60vh] flex-col gap-4 overflow-y-auto text-sm">
        {groups.map((group) => (
          <fieldset key={group.id} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input
                aria-label="Group name"
                maxLength={MAX_STAGE_NAME}
                placeholder="Name, e.g. Left wall"
                value={group.name}
                onChange={(e) =>
                  setGroups((all) =>
                    all.map((g) => (g.id === group.id ? { ...g, name: e.target.value } : g))
                  )
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove group ${group.name}`}
                title="Its regions play on all strips then"
                onClick={() => setGroups((all) => all.filter((g) => g.id !== group.id))}
              >
                <LucideTrash2 className="size-4" />
              </Button>
            </div>
            <div className="flex flex-wrap gap-1">
              {objects.flatMap((o) =>
                o.lines.map(
                  (line, i) =>
                    // a gap goes with the lines around it
                    line.deviceId && (
                      <Toggle
                        key={`${o.id}:${i}`}
                        size="sm"
                        variant="pill"
                        pressed={!!line.groups?.includes(group.id)}
                        onPressedChange={(on) => setLine(o.id, i, group.id, on)}
                      >
                        {o.name} line {i + 1} ({line.count} LEDs)
                      </Toggle>
                    )
                )
              )}
              {strips.map((s) => (
                <Toggle
                  key={s.id}
                  size="sm"
                  variant="pill"
                  pressed={loose[s.id].includes(group.id)}
                  onPressedChange={(on) =>
                    setLoose((all) => ({ ...all, [s.id]: toggled(all[s.id], group.id, on) }))
                  }
                >
                  {s.name}
                </Toggle>
              ))}
            </div>
          </fieldset>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => setGroups((all) => [...all, { id: crypto.randomUUID(), name: "" }])}
        >
          <LucidePlus className="size-4" /> Group
        </Button>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending || groups.some((g) => !g.name.trim())}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
