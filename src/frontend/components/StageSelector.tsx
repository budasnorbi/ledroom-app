import { MAX_STAGE_NAME } from "@backend/nest/features/led/led.constants";
import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

/** Longest wait for the new stage's strip LED counts before showing it (an offline strip takes seconds). */
const CATALOG_WAIT_MS = 1000;

let switching = 0;
/**
 * Whether another stage was picked, made or deleted and is not shown yet: an edit of the
 * strips or objects still drawn would be saved into that one.
 */
export const stageSwitching = () => switching > 0;
const whileSwitching = {
  onMutate: () => void switching++,
  onSettled: () => void switching--
};

/** Counts the loads: a slow one must not overwrite the stage picked after it. */
let loads = 0;

/**
 * The active stage's strips, objects and the strips' LED counts, fetched first and
 * shown together: put in one at a time, the plan would flash the old objects over
 * the new strips, and strips at the default length until their LED counts came.
 */
async function showActiveStage(): Promise<void> {
  const turn = ++loads;
  const [list, devices, objects] = await Promise.all([
    trpcClient.stageList.query(),
    trpcClient.wledListDevices.query(),
    trpcClient.stageObjects.query()
  ]);
  await Promise.race([
    Promise.allSettled(
      devices.map((d) =>
        queryClient.fetchQuery(
          trpc.wledGetCatalog.queryOptions(
            { deviceId: d.id },
            { staleTime: Infinity, retry: false }
          )
        )
      )
    ),
    new Promise((resolve) => setTimeout(resolve, CATALOG_WAIT_MS))
  ]);
  if (turn !== loads) return;
  queryClient.setQueryData(trpc.stageList.queryKey(), list);
  queryClient.setQueryData(trpc.wledListDevices.queryKey(), devices);
  queryClient.setQueryData(trpc.stageObjects.queryKey(), objects);
  void queryClient.invalidateQueries(trpc.stripGroups.queryFilter());
  void queryClient.invalidateQueries(trpc.wledHealth.queryFilter());
}

/**
 * Picks the stage the show plays on (the room, a club): each has its own strips
 * and objects. Switching reloads everything that depends on the strips.
 */
/** `editing`: also rename, add and delete stages (the stage's setup mode). */
export function StageSelector({ editing }: { editing: boolean }) {
  const list = useQuery(trpc.stageList.queryOptions());
  const reload = () =>
    showActiveStage().catch((error: Error) =>
      toast.error(`Loading the stage failed: ${error.message}`)
    );
  const onError = (error: { message: string }) => toast.error(error.message);
  const select = useMutation(
    trpc.stageSelect.mutationOptions({ ...whileSwitching, onSuccess: reload, onError })
  );
  const create = useMutation(
    trpc.stageCreate.mutationOptions({ ...whileSwitching, onSuccess: reload, onError })
  );
  const rename = useMutation(
    trpc.stageRename.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(trpc.stageList.queryFilter()),
      onError
    })
  );
  const remove = useMutation(
    trpc.stageDelete.mutationOptions({ ...whileSwitching, onSuccess: reload, onError })
  );

  const stages = list.data?.stages ?? [];
  const active = stages.find((s) => s.id === list.data?.activeId);

  return (
    <div className="flex items-center gap-1">
      <Select value={active?.id} onValueChange={(id) => select.mutate({ id })}>
        <SelectTrigger size="sm" aria-label="Stage" className="w-36">
          <SelectValue placeholder="Stage" />
        </SelectTrigger>
        <SelectContent>
          {stages.map((s) => (
            <SelectItem key={s.id} value={s.id}>
              {s.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {editing && active && (
        // saved on blur / Enter; key: a new stage's name fills the field
        <Input
          key={active.id + active.name}
          className="h-7 w-28"
          defaultValue={active.name}
          aria-label="Stage name"
          maxLength={MAX_STAGE_NAME}
          onBlur={(e) => {
            const name = e.target.value.trim();
            if (name && name !== active.name) rename.mutate({ id: active.id, name });
            else e.target.value = active.name;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      )}
      {editing && (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => create.mutate({ name: `Stage ${stages.length + 1}` })}
            title="A new empty stage (e.g. a club): add its strips, the other stages keep theirs"
          >
            + Stage
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="ghost" disabled={stages.length < 2 || !active}>
                Delete stage
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete the stage “{active?.name}”?</AlertDialogTitle>
                <AlertDialogDescription>
                  Its plan and objects are removed. Its strips and their regions stay saved: add a
                  strip to another stage to play on it there.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={() => active && remove.mutate({ id: active.id })}
                >
                  Delete stage
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </div>
  );
}
