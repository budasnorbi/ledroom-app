import { LucideCircleHelp } from "lucide-react";
import { Popover } from "radix-ui";
import { FC, ReactNode } from "react";

const Key: FC<{ children: ReactNode }> = ({ children }) => (
  <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
    {children}
  </kbd>
);

/** How to edit regions and curve lanes, shown in a popover from a "?" button. */
const SHORTCUTS: { keys: ReactNode; action: string }[] = [
  {
    keys: <Key>Double-click</Key>,
    action: "Waveform: new region (over a region: on the layer above it) · Lane: add a point"
  },
  {
    keys: <Key>Drag</Key>,
    action: "Move a point (snaps to beats and values); the end points only go up and down"
  },
  {
    keys: <Key>Drag a vertical line</Key>,
    action: "Move its two points left / right together"
  },
  {
    keys: (
      <>
        <Key>Alt</Key> + <Key>Drag</Key>
      </>
    ),
    action: "Move a point freely (no snapping)"
  },
  {
    keys: <Key>Wheel on ●</Key>,
    action: "Raise / lower the point's value (Alt: fine steps)"
  },
  {
    keys: (
      <>
        <Key>Click ●</Key>, then <Key>↑ ↓ ← →</Key>
      </>
    ),
    action: "Value up / down, move to the previous / next beat (Alt: fine steps; Delete removes it)"
  },
  { keys: <Key>◆ Drag</Key>, action: "Bend the curve between two points" },
  {
    keys: <Key>◆ Double-click</Key>,
    action: "Straighten that segment · color lanes: add a point there"
  },
  {
    keys: <Key>Right-click</Key>,
    action: "Delete a point · on an end point: remove the curve"
  },
  { keys: <Key>Double-click ●</Key>, action: "Color lanes: pick the point's color" },
  {
    keys: <Key>Double-click</Key>,
    action: "Color lanes: add a point and pick its color (one color: the gradient starts)"
  },
  { keys: <Key>Scroll</Key>, action: "Zoom waveform and lanes" },
  { keys: <Key>Space</Key>, action: "Play / pause" },
  { keys: <Key>M</Key>, action: "Mark this moment as feeling off (for fixing the show generator)" },
  {
    keys: (
      <>
        <Key>1</Key> … <Key>9</Key>
      </>
    ),
    action: "Put that look of the effect bank on the selected regions"
  },
  {
    keys: (
      <>
        <Key>Ctrl</Key> / <Key>Shift</Key> + <Key>Click</Key>
      </>
    ),
    action: "Select more regions / every region up to the clicked one"
  },
  {
    keys: (
      <>
        <Key>Ctrl</Key> + <Key>A</Key>
      </>
    ),
    action: "Select every region"
  },
  {
    keys: <Key>Drag on the waveform</Key>,
    action: "Select the regions in the box (Ctrl: add them to the selection)"
  },
  {
    keys: <Key>Drag a selected region</Key>,
    action: "Move every selected region along, on the beat grid"
  },
  { keys: <Key>Delete</Key>, action: "Delete the selected regions" },
  {
    keys: <Key>S</Key>,
    action: "Split the selected regions at the playhead, on the beat (Shift: exactly there)"
  },
  { keys: <Key>L</Key>, action: "Fit the selected region to the view and loop it (again: stop)" },
  {
    keys: <Key>Esc</Key>,
    action: "Stop the loop and deselect; while dragging a region: put it back"
  },
  {
    keys: (
      <>
        <Key>←</Key> / <Key>→</Key>
      </>
    ),
    action: "Move the selected regions one beat (Shift: one bar)"
  },
  {
    keys: (
      <>
        <Key>Ctrl</Key> + <Key>←</Key> / <Key>→</Key>
      </>
    ),
    action: "Select the previous / next region"
  },
  {
    keys: (
      <>
        <Key>Ctrl</Key> + <Key>C</Key> / <Key>V</Key>
      </>
    ),
    action: "Copy the selected regions / paste them at the playhead"
  },
  {
    keys: (
      <>
        <Key>Ctrl</Key> + <Key>D</Key>
      </>
    ),
    action: "Duplicate the selected regions right after them"
  }
];

export const CurveHelp: FC = () => (
  <Popover.Root>
    <Popover.Trigger asChild>
      <button
        type="button"
        title="Editing help"
        className="inline-flex items-center justify-center rounded-md size-7 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
      >
        <LucideCircleHelp className="size-4" />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content
        align="end"
        sideOffset={6}
        className="z-50 w-[36rem] max-w-[calc(100vw-2rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-xl data-[state=open]:animate-in data-[state=open]:fade-in-0"
      >
        <h3 className="mb-2 text-xs font-semibold text-muted-foreground">Editing</h3>
        <dl className="grid grid-cols-[minmax(0,13rem)_1fr] items-center gap-x-3 gap-y-1.5">
          {SHORTCUTS.map(({ keys, action }, i) => (
            <div key={i} className="contents">
              <dt className="flex flex-wrap items-center gap-1">{keys}</dt>
              <dd className="text-muted-foreground">{action}</dd>
            </div>
          ))}
        </dl>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
);
