import { MAX_OBJECT_LINES } from "@backend/nest/features/led/led.constants";
import type { StageObject, WledCatalog, WledDevice } from "@backend/nest/features/led/led.types";
import { LucidePlus, LucideTrash2 } from "lucide-react";
import { FC, useState } from "react";
import { toast } from "sonner";
import { chainLines, segmentLines, stripLedCount } from "../utils/stage";
import { queryClient, trpc } from "@render/utils/trpc";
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
import { NativeSelect } from "./ui/native-select";
import { Switch } from "./ui/switch";

type Line = StageObject["lines"][number];

/** Turns offered for a line, from the line before it (degrees, clockwise). */
const TURNS = [0, 45, 90, 135, 180, -135, -90, -45];

const turnLabel = (deg: number) =>
  deg === 0
    ? "Straight on"
    : deg === 180
      ? "Back (180°)"
      : `${deg > 0 ? "Right" : "Left"} ${Math.abs(deg)}°`;

/** The first line's turn is its direction on the plan (screen y points down). */
const DIRECTIONS: Record<number, string> = {
  0: "Going right",
  45: "Going down-right",
  90: "Going down",
  135: "Going down-left",
  180: "Going left",
  [-135]: "Going up-left",
  [-90]: "Going up",
  [-45]: "Going up-right"
};

/**
 * Builds a stage object from lines: each line is a strip, or part of one, from
 * any device, joined to the line before at an angle.
 */
export const StageObjectBuilder: FC<{
  /** The object edited, or a new one (no id yet). */
  object: Pick<StageObject, "name" | "lines"> & { id?: string };
  devices: WledDevice[];
  catalogs: Map<string, WledCatalog>;
  onSave: (object: Pick<StageObject, "name" | "lines">) => void;
  onClose: () => void;
}> = ({ object, devices, catalogs, onSave, onClose }) => {
  const [name, setName] = useState(object.name);
  const [lines, setLines] = useState<Line[]>(object.lines);
  const firstDevice = devices[0]?.id ?? "";
  const [segmentsOf, setSegmentsOf] = useState(firstDevice);
  /** How a strip on its own was set up, for its line in the object. */
  const setupOf = (deviceId: string): Pick<Line, "flip" | "groups"> => {
    const device = devices.find((d) => d.id === deviceId);
    return { flip: device?.flip || undefined, groups: device?.groups };
  };
  /** Replaces the lines with one per WLED segment of the strip, read fresh from the device. */
  const fromSegments = async () => {
    try {
      const catalog = await queryClient.fetchQuery(
        trpc.wledGetCatalog.queryOptions({ deviceId: segmentsOf, refresh: true }, { staleTime: 0 })
      );
      // the stage plan reads the plain query: give it the fresh one too
      queryClient.setQueryData(trpc.wledGetCatalog.queryKey({ deviceId: segmentsOf }), catalog);
      const made = segmentLines(segmentsOf, catalog.segments);
      const groups = (lines.find((l) => l.deviceId === segmentsOf) ?? setupOf(segmentsOf)).groups;
      if (made.length) setLines(made.map((l) => ({ ...l, groups })));
      else toast.error("That strip has no segments of its own");
    } catch (error) {
      toast.error(`Reading the segments failed: ${(error as Error).message}`);
    }
  };
  const ledCountOf = (deviceId: string) => stripLedCount(catalogs.get(deviceId));
  // every edit re-chains the starts, so only a strip's first line needs one
  const set = (i: number, patch: Partial<Line>) =>
    setLines((ls) => chainLines(ls.map((l, j) => (j === i ? { ...l, ...patch } : l))));
  /** Line `i` on another strip: all of it, from its first LED (chained if it has a line already). */
  const stripFor = (i: number, deviceId: string): Partial<Line> => ({
    deviceId,
    start: 0,
    ...(deviceId &&
      !lines.some((l, j) => j !== i && l.deviceId === deviceId) && { count: ledCountOf(deviceId) })
  });
  const addLine = () =>
    setLines((ls) => {
      // after a gap, go on with the last line with LEDs
      const last = [...ls].reverse().find((l) => l.deviceId);
      return chainLines([
        ...ls,
        last
          ? { ...last, start: 0, turn: 90 }
          : {
              deviceId: firstDevice,
              start: 0,
              count: ledCountOf(firstDevice),
              turn: 0,
              ...setupOf(firstDevice)
            }
      ]);
    });
  const valid =
    name.trim() !== "" &&
    lines.length <= MAX_OBJECT_LINES &&
    lines.some((l) => l.deviceId) &&
    lines.every(
      (l) =>
        (l.deviceId === "" || devices.some((d) => d.id === l.deviceId)) &&
        l.count >= 1 &&
        l.start >= 0
    );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onSave({ name: name.trim(), lines });
          }}
        >
          <DialogHeader>
            <DialogTitle>{object.id ? "Edit object" : "New object"}</DialogTitle>
            <DialogDescription>
              A shape on the stage plan made of lines. Each line is a strip, or LEDs of one, from
              any controller, and starts where the line before ends: line 1 sets the direction, the
              others turn from it. A strip&apos;s lines follow on from its first LED. A gap line is
              empty space (a door, a bare wall) as long as that many LEDs. Effects that spread over
              the scene (Flow, Step) run through the lines from first to last; flip a line whose
              first LED is at its end.
            </DialogDescription>
          </DialogHeader>

          <div className="my-4 flex flex-col gap-3 text-sm">
            <Input
              aria-label="Object name"
              placeholder="Name, e.g. Room"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />

            <div className="flex items-center gap-2">
              <NativeSelect
                className="w-48"
                aria-label="Strip to take the segments from"
                value={segmentsOf}
                onChange={(e) => setSegmentsOf(e.target.value)}
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </NativeSelect>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!segmentsOf}
                title="Replaces the lines below: one per WLED segment of the strip"
                onClick={fromSegments}
              >
                Lines from its WLED segments
              </Button>
            </div>

            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_auto_auto] items-center gap-2">
              {lines.map((line, i) => {
                const gap = line.deviceId === "";
                const over = !gap && line.start + line.count > ledCountOf(line.deviceId);
                const stripsFirst = lines.findIndex((l) => l.deviceId === line.deviceId) === i;
                return (
                  <div key={i} className="contents">
                    <span className="text-muted-foreground">Line {i + 1}</span>
                    <NativeSelect
                      aria-label={`Line ${i + 1} strip`}
                      value={line.deviceId}
                      onChange={(e) =>
                        set(i, { ...stripFor(i, e.target.value), ...setupOf(e.target.value) })
                      }
                    >
                      {devices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                      <option value="">Gap (no LEDs)</option>
                    </NativeSelect>
                    <label className="flex items-center gap-1 whitespace-nowrap">
                      <Input
                        type="number"
                        min={1}
                        className="h-7 w-16"
                        aria-label={`Line ${i + 1} LED count`}
                        aria-invalid={over}
                        title={
                          over
                            ? "Goes past the strip's last LED"
                            : gap
                              ? "Empty space, as long as this many LEDs"
                              : undefined
                        }
                        // emptied to type another number: no 0 in front of it
                        value={line.count || ""}
                        onChange={(e) => set(i, { count: Number(e.target.value) })}
                      />
                      {gap ? "LEDs long" : "LEDs"}
                    </label>
                    <NativeSelect
                      aria-label={i === 0 ? "Line 1 direction" : `Line ${i + 1} turn`}
                      value={line.turn}
                      onChange={(e) => set(i, { turn: Number(e.target.value) })}
                    >
                      {TURNS.map((deg) => (
                        <option key={deg} value={deg}>
                          {i === 0 ? DIRECTIONS[deg] : turnLabel(deg)}
                        </option>
                      ))}
                    </NativeSelect>
                    {gap ? (
                      <span />
                    ) : stripsFirst ? (
                      // shown from 1, stored from 0
                      <label className="flex items-center gap-1 whitespace-nowrap text-muted-foreground">
                        from LED
                        <Input
                          type="number"
                          min={1}
                          className="h-7 w-16"
                          aria-label={`Line ${i + 1} first LED`}
                          value={line.start + 1 || ""}
                          onChange={(e) => set(i, { start: Number(e.target.value) - 1 })}
                        />
                      </label>
                    ) : (
                      <span className="whitespace-nowrap text-muted-foreground">
                        LED {line.start + 1}–{line.start + line.count}
                      </span>
                    )}
                    {gap ? (
                      <span />
                    ) : (
                      <Switch
                        className="text-xs text-muted-foreground"
                        checked={!!line.flip}
                        onChange={(flip) => set(i, { flip: flip || undefined })}
                        label="Flip"
                      />
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove line ${i + 1}`}
                      onClick={() => setLines((ls) => chainLines(ls.filter((_, j) => j !== i)))}
                    >
                      <LucideTrash2 className="size-4" />
                    </Button>
                  </div>
                );
              })}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="col-span-full justify-self-start"
                disabled={lines.length >= MAX_OBJECT_LINES}
                onClick={addLine}
              >
                <LucidePlus className="size-4" /> Line
              </Button>
              {lines.length >= MAX_OBJECT_LINES && (
                <span className="col-span-full text-muted-foreground">
                  An object has at most {MAX_OBJECT_LINES} lines: build the rest as a second one.
                </span>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
