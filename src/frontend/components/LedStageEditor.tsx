import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import type { StageObject, WledCatalog, WledDevice } from "@backend/nest/features/led/led.types";
import { useLiveDevices } from "@render/utils/live-devices";
import {
  GRID_SIZE,
  aroundStage,
  LED_PITCH,
  nextStripY,
  objectLines,
  PlacedDevice,
  clampToPlan,
  ledSlot,
  placeDevices,
  STRIP_GAP,
  STRIP_THICKNESS,
  stripLedCount,
  stripsBounds,
  turned,
  WORLD_HEIGHT,
  WORLD_WIDTH
} from "@render/utils/stage";
import { type SceneLayout, stripPlace } from "@backend/nest/features/led/canvas";
import { spreadVariations, uncorrected } from "@backend/nest/features/led/variation";
import { Frame, LocalFest } from "@render/utils/stage-frames";
import { queryClient, trpc } from "@render/utils/trpc";
import Konva from "konva";
import { LucideChevronLeft, LucideChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Group, Layer, Line, Rect, Shape, Stage, Text } from "react-konva";
import { toast } from "sonner";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { lastPointerArea } from "../utils/pointer-area";
import { isTypingTarget } from "../utils/shortcut-target";
import { ThemeColors, useThemeColors } from "../utils/theme";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { NativeSelect } from "./ui/native-select";
import { Switch } from "./ui/switch";
import { StageObjectBuilder } from "./StageObjectBuilder";
import { StripGroupsDialog } from "./StripGroupsDialog";
import { StripHealth } from "./StripHealth";
import { StageSelector, stageSwitching } from "./StageSelector";
import { Stage3D } from "./Stage3D";
import { Segmented } from "./ui/segmented";

const ZOOM_MAX = 2.5;
const ZOOM_FACTOR = 1.1;
/** Room around the strips when the view is fitted to them (world px). */
const FIT_PADDING = 4 * GRID_SIZE;
/** How long the "Strip removed" toast (with Undo) stays. */
const UNDO_TOAST_MS = 6000;
/** How often the add form refreshes the list of devices found on the network. */
const DISCOVERY_REFRESH_MS = 5000;
/** A strip sends its live view ~25 times a second: after this long without it, it is off or gone (ms). */
const LIVE_FRAME_MAX_AGE_MS = 3000;
/** Latency given to a new strip's device (ms). */
const DEFAULT_LATENCY_MS = 0;

function snapToGrid(value: number): number {
  return Math.round(value / GRID_SIZE) * GRID_SIZE;
}

/** Keep the world in view; a world smaller than the view is centered. */
function clampStagePos(x: number, y: number, scale: number, viewW: number, viewH: number) {
  const clampAxis = (v: number, view: number, world: number) =>
    world * scale <= view
      ? (view - world * scale) / 2
      : Math.min(0, Math.max(view - world * scale, v));
  return { x: clampAxis(x, viewW, WORLD_WIDTH), y: clampAxis(y, viewH, WORLD_HEIGHT) };
}

type Place = { x: number; y: number };

/** Live LED colors per device, shared by all strip shapes and refreshed every frame. */
type LiveFrames = { current: Map<string, Frame> };

const STAGE_VIEW_KEY = "ledroom.stage.view";
type StageView = "plan" | "3d";
const STAGE_VIEWS: { value: StageView; label: string; title: string }[] = [
  { value: "plan", label: "Plan", title: "Grid and strip outlines, for laying out the stage" },
  { value: "3d", label: "3D", title: "The strips as glowing lights in 3D: drag to look around" }
];
function LedStripShape({
  device,
  catalog,
  live,
  isSelected,
  colors,
  onSelect,
  onDragEnd
}: {
  device: PlacedDevice;
  catalog: WledCatalog | undefined;
  live: LiveFrames;
  isSelected: boolean;
  colors: ThemeColors;
  onSelect: () => void;
  onDragEnd: (x: number, y: number) => void;
}) {
  const ledCount = stripLedCount(catalog);
  const length = ledCount * LED_PITCH;
  return (
    <Group
      x={device.x}
      y={device.y}
      offsetX={length / 2}
      offsetY={STRIP_THICKNESS / 2}
      rotation={device.rotation}
      draggable
      onClick={onSelect}
      onTap={onSelect}
      onDragMove={(e) =>
        e.target.position(
          clampToPlan(
            { rotation: device.rotation, length },
            snapToGrid(e.target.x()),
            snapToGrid(e.target.y())
          )
        )
      }
      onDragEnd={(e) => onDragEnd(e.target.x(), e.target.y())}
    >
      <Rect
        width={length}
        height={STRIP_THICKNESS}
        fill={colors.ledOff}
        stroke={isSelected ? colors.primary : colors.stageMuted}
        strokeWidth={isSelected ? 2 : 1}
        cornerRadius={3}
        shadowColor={isSelected ? colors.primary : "transparent"}
        shadowBlur={isSelected ? 8 : 0}
        shadowOpacity={0.6}
      />
      {/* live LED cells, read from `live` on every redraw of the layer */}
      <Shape
        listening={false}
        sceneFunc={(context) => {
          const rgb = live.current.get(device.id)?.rgb;
          if (!rgb) return;
          const ctx = (context as unknown as { _context: CanvasRenderingContext2D })._context;
          // a long strip's live view arrives downsampled: each frame pixel covers several LEDs
          const pixels = rgb.length / 3;
          for (let i = 0; i < ledCount; i++) {
            const p = pixels < ledCount ? Math.floor((i * pixels) / ledCount) : i;
            const r = rgb[p * 3] ?? 0;
            const g = rgb[p * 3 + 1] ?? 0;
            const b = rgb[p * 3 + 2] ?? 0;
            if (r + g + b === 0) continue;
            ctx.fillStyle = `rgb(${r},${g},${b})`;
            ctx.fillRect(
              ledSlot(device, ledCount, i) * LED_PITCH,
              2,
              LED_PITCH,
              STRIP_THICKNESS - 4
            );
          }
        }}
      />
      <Text
        x={0}
        y={STRIP_THICKNESS + 4}
        text={`${device.name} · ${catalog ? `${ledCount} LEDs` : "offline"}`}
        fontSize={12}
        fill={isSelected ? colors.primary : colors.stageMuted}
        fontFamily="monospace"
        listening={false}
      />
    </Group>
  );
}

/** A stage object: its lines (strips or parts of them) drawn joined, lit with their strips' live colors. */
function StageObjectShape({
  object,
  catalogs,
  live,
  isSelected,
  colors,
  onSelect,
  onDragEnd
}: {
  object: StageObject;
  catalogs: Map<string, WledCatalog>;
  live: LiveFrames;
  isSelected: boolean;
  colors: ThemeColors;
  onSelect: () => void;
  onDragEnd: (x: number, y: number) => void;
}) {
  const shape = useMemo(() => objectLines(object.lines), [object.lines]);
  // gaps take up space in the shape but draw nothing
  const ends = shape.lines
    .filter((l) => l.line.deviceId)
    .map((l) => [l.x, l.y, l.x + l.ux * l.line.count, l.y + l.uy * l.line.count]);
  return (
    <Group
      x={object.x}
      y={object.y}
      rotation={object.rotation}
      draggable
      onClick={onSelect}
      onTap={onSelect}
      onDragMove={(e) =>
        e.target.position(
          clampToPlan(
            { rotation: object.rotation, length: shape.width, height: shape.height },
            snapToGrid(e.target.x()),
            snapToGrid(e.target.y())
          )
        )
      }
      onDragEnd={(e) => onDragEnd(e.target.x(), e.target.y())}
    >
      {/* outlines first, then the dark bodies over them, so joins stay clean */}
      {ends.map((points, i) => (
        <Line
          key={`o${i}`}
          points={points}
          stroke={isSelected ? colors.primary : colors.stageMuted}
          strokeWidth={STRIP_THICKNESS + (isSelected ? 4 : 2)}
          lineCap="square"
          shadowColor={isSelected ? colors.primary : "transparent"}
          shadowBlur={isSelected ? 8 : 0}
          shadowOpacity={0.6}
        />
      ))}
      {ends.map((points, i) => (
        <Line
          key={`b${i}`}
          points={points}
          stroke={colors.ledOff}
          strokeWidth={STRIP_THICKNESS}
          lineCap="square"
          listening={false}
        />
      ))}
      {/* live LED cells of each line's strip, read from `live` on every redraw of the layer */}
      <Shape
        listening={false}
        sceneFunc={(context) => {
          const ctx = (context as unknown as { _context: CanvasRenderingContext2D })._context;
          for (const { line, x, y, ux, uy } of shape.lines) {
            const rgb = live.current.get(line.deviceId)?.rgb;
            if (!rgb) continue;
            const ledCount = stripLedCount(catalogs.get(line.deviceId));
            // a long strip's live view arrives downsampled: each frame pixel covers several LEDs
            const pixels = rgb.length / 3;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(Math.atan2(uy, ux));
            for (let j = 0; j < line.count; j++) {
              const i = line.start + j;
              const p = pixels < ledCount ? Math.floor((i * pixels) / ledCount) : i;
              const r = rgb[p * 3] ?? 0;
              const g = rgb[p * 3 + 1] ?? 0;
              const b = rgb[p * 3 + 2] ?? 0;
              if (r + g + b === 0) continue;
              ctx.fillStyle = `rgb(${r},${g},${b})`;
              ctx.fillRect(
                ledSlot(line, line.count, j) * LED_PITCH,
                2 - STRIP_THICKNESS / 2,
                LED_PITCH,
                STRIP_THICKNESS - 4
              );
            }
            ctx.restore();
          }
        }}
      />
      <Text
        x={-shape.width / 2}
        y={shape.height / 2 + STRIP_THICKNESS / 2 + 4}
        text={object.name}
        fontSize={12}
        fill={isSelected ? colors.primary : colors.stageMuted}
        fontFamily="monospace"
        listening={false}
      />
    </Group>
  );
}

/**
 * The stage: every WLED device is one LED strip, shown where it hangs and lit with
 * live colors. Adding a strip adds a device (name + IP), removing it removes the
 * device; everything is saved immediately.
 */
/** The plan's zoom and pan as left (another page opened meanwhile), until the app closes. */
const leftView: { stageId?: string; scale: number | null; pos: { x: number; y: number } } = {
  scale: null,
  pos: { x: 0, y: 0 }
};

export function LedStageEditor() {
  // The stage itself stays dark in both themes (a venue at night); chrome follows the theme.
  const colors = useThemeColors();
  const devices = useQuery(trpc.wledListDevices.queryOptions());
  const refreshDevices = () => queryClient.invalidateQueries(trpc.wledListDevices.queryFilter());
  const upsert = useMutation(
    trpc.wledUpsertDevice.mutationOptions({
      onSuccess: (device) => {
        // The host may have changed, so the cached effect list / LED count may be stale.
        queryClient.invalidateQueries(trpc.wledGetCatalog.queryFilter({ deviceId: device.id }));
        refreshDevices();
      },
      onError: (error) => {
        toast.error(`Saving the strip failed: ${error.message}`);
        if (devices.data) setStrips(placeDevices(devices.data)); // back to how it is saved
        refreshDevices();
      }
    })
  );
  const order = useMutation(trpc.wledOrderDevices.mutationOptions({ onSuccess: refreshDevices }));
  const remove = useMutation(trpc.wledDeleteDevice.mutationOptions({ onSuccess: refreshDevices }));
  /** Measured send-to-LED delay per device (the app compensates it automatically). */
  const measured = useQuery(
    trpc.wledMeasuredDelays.queryOptions(undefined, { refetchInterval: 2000 })
  );

  // Catalogs of every device: LED counts and online status.
  const catalogQueries = useQueries({
    queries: (devices.data ?? []).map((d) =>
      trpc.wledGetCatalog.queryOptions({ deviceId: d.id }, { staleTime: Infinity, retry: false })
    )
  });
  const catalogs = useMemo(() => {
    const map = new Map<string, WledCatalog>();
    devices.data?.forEach((d, i) => {
      const data = catalogQueries[i]?.data;
      if (data) map.set(d.id, data);
    });
    return map;
  }, [devices.data, catalogQueries]);

  // Local copy for smooth dragging; the server copy wins whenever it changes.
  const [strips, setStrips] = useState<PlacedDevice[]>([]);
  useEffect(() => {
    if (devices.data) setStrips(placeDevices(devices.data));
  }, [devices.data]);

  /** An Undo for a toast that outlives a switch to another stage: it must not change that one. */
  const onThisStage = (undoIt: () => void) => {
    const active = () => queryClient.getQueryData(trpc.stageList.queryKey())?.activeId;
    const stage = active();
    return () =>
      active() === stage && !stageSwitching()
        ? undoIt()
        : toast.error("That was on another stage: undo it there");
  };

  // --- objects built from lines (StageObjectBuilder); saved as one list ---
  const savedObjects = useQuery(trpc.stageObjects.queryOptions());
  const [objects, setObjects] = useState<StageObject[]>([]);
  useEffect(() => {
    if (savedObjects.data) setObjects(savedObjects.data);
  }, [savedObjects.data]);
  const storeObjects = useMutation(
    trpc.stageSaveObjects.mutationOptions({
      onSuccess: (saved) => {
        queryClient.setQueryData(trpc.stageObjects.queryKey(), saved);
        // a removed line may have been the last one of a group
        queryClient.invalidateQueries(trpc.stripGroups.queryFilter());
      },
      onError: (error) => {
        toast.error(`Saving the objects failed: ${error.message}`);
        // back to how they are saved: the next save would send the refused one again
        if (savedObjects.data) setObjects(savedObjects.data);
      }
    })
  );
  const saveObjects = (next: StageObject[]) => {
    if (stageSwitching()) return;
    setObjects(next);
    storeObjects.mutate({ objects: next });
  };
  const saveObject = (object: StageObject) =>
    saveObjects(objects.map((o) => (o.id === object.id ? object : o)));
  /** Strips drawn as part of an object, not on their own. */
  const inObjects = new Set(objects.flatMap((o) => o.lines.map((l) => l.deviceId)));
  /** The objects as they are now, for an Undo clicked later. */
  const objectsRef = useRef(objects);
  objectsRef.current = objects;
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const selectedObject = objects.find((o) => o.id === selectedObjectId) ?? null;
  /** The object open in the builder (no id: a new one), or null. */
  const [building, setBuilding] = useState<
    (Pick<StageObject, "name" | "lines"> & { id?: string }) | null
  >(null);
  const [grouping, setGrouping] = useState(false);
  const saveBuilt = ({ name, lines }: Pick<StageObject, "name" | "lines">) => {
    const id = building?.id;
    if (id) saveObject({ ...objects.find((o) => o.id === id)!, name, lines });
    else {
      const created = {
        id: crypto.randomUUID(),
        name,
        lines,
        x: snapToGrid(WORLD_WIDTH / 2),
        y: snapToGrid(WORLD_HEIGHT / 2),
        rotation: 0
      };
      saveObjects([...objects, created]);
      setSelectedId(null);
      setSelectedObjectId(created.id);
    }
    setBuilding(null);
  };
  const removeSelectedObject = () => {
    if (!selectedObject || stageSwitching()) return;
    // back in its place: effects flow through a strip group in the objects' order
    const index = objects.findIndex((o) => o.id === selectedObject.id);
    saveObjects(objects.filter((o) => o.id !== selectedObject.id));
    setSelectedObjectId(null);
    toast(`Object "${selectedObject.name}" removed`, {
      duration: UNDO_TOAST_MS,
      action: {
        label: "Undo",
        onClick: onThisStage(() =>
          saveObjects(objectsRef.current.toSpliced(index, 0, selectedObject))
        )
      }
    });
  };

  // --- live colors: device frames (+ locally rendered Fest effects), redrawn every frame ---
  const stripsOn = useWavesurferStore((s) => s.stripsOn);
  useLiveDevices(stripsOn ? strips.map((s) => s.id) : []);
  const live = useRef(new Map<string, Frame>());
  const catalogsRef = useRef(catalogs);
  catalogsRef.current = catalogs;
  const stripsRef = useRef(strips);
  stripsRef.current = strips;
  // where each strip's segments are in the scene (canvas.ts), as the backend works it out
  const sceneRef = useRef<SceneLayout>({ objects: [], strips: [] });
  sceneRef.current = {
    objects,
    strips: strips.map((s) => ({
      id: s.id,
      flip: s.flip,
      groups: s.groups,
      ledCount: stripLedCount(catalogs.get(s.id))
    }))
  };
  const liveLayerRef = useRef<Konva.Layer>(null);
  const [stageView, setStageViewState] = useState<StageView>(() => {
    const stored = localStorage.getItem(STAGE_VIEW_KEY);
    return STAGE_VIEWS.some((v) => v.value === stored) ? (stored as StageView) : "plan";
  });
  const setStageView = (next: StageView) => {
    localStorage.setItem(STAGE_VIEW_KEY, next);
    setStageViewState(next);
  };
  /** Bumped by Fit: the 3D view aims its camera at the strips again. */
  const [fitCount, setFitCount] = useState(0);
  useEffect(() => {
    const received = new Map<string, { frame: Frame; at: number }>();
    const unsubscribe = window.electron.onWledLive((frame) =>
      received.set(frame.deviceId, { frame, at: performance.now() })
    );
    const local = new LocalFest();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const next = new Map<string, Frame>();
      // Stage only: the strips show nothing of the show (maybe Home Assistant), so not their frame
      const useFrames = useWavesurferStore.getState().stripsOn;
      for (const { id, variation } of stripsRef.current) {
        const last = useFrames ? received.get(id) : undefined;
        const frame =
          last && performance.now() - last.at < LIVE_FRAME_MAX_AGE_MS
            ? { ...last.frame, rgb: uncorrected(last.frame.rgb, variation?.white) }
            : null;
        const composed =
          local.compose(id, catalogsRef.current.get(id), frame, variation, (segment, group) =>
            stripPlace(sceneRef.current, id, segment, group)
          ) ?? frame;
        if (composed) next.set(id, composed);
      }
      live.current = next;
      liveLayerRef.current?.draw();
    };
    raf = requestAnimationFrame(tick);
    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
    };
  }, []);

  // --- view: it starts zoomed onto the strips, and "Fit" goes back there. Zoomed out the
  // stage covers the block (grid edge to edge), unless the strips need more room ---
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const coverScale = view.w && view.h ? Math.max(view.w / WORLD_WIDTH, view.h / WORLD_HEIGHT) : 1;
  const bounds = stripsBounds([
    ...strips
      .filter((s) => !inObjects.has(s.id))
      .map((s) => ({
        x: s.x,
        y: s.y,
        rotation: s.rotation,
        length: stripLedCount(catalogs.get(s.id)) * LED_PITCH
      })),
    ...objects.map((o) => {
      const { width, height } = objectLines(o.lines);
      return { x: o.x, y: o.y, rotation: o.rotation, length: width, height };
    })
  ]);
  const fitted = (() => {
    if (!bounds || !view.w || !view.h) return { scale: coverScale, x: 0, y: 0 };
    const w = bounds.maxX - bounds.minX + 2 * FIT_PADDING;
    const h = bounds.maxY - bounds.minY + 2 * FIT_PADDING;
    const s = Math.min(ZOOM_MAX, view.w / w, view.h / h);
    return {
      scale: s,
      x: view.w / 2 - ((bounds.minX + bounds.maxX) / 2) * s,
      y: view.h / 2 - ((bounds.minY + bounds.maxY) / 2) * s
    };
  })();
  // the widest fit at this block size: a strip moved nearer to the others must not zoom the view in
  const widest = useRef({ view, scale: Infinity });
  if (widest.current.view !== view) widest.current = { view, scale: Infinity };
  widest.current.scale = Math.min(widest.current.scale, fitted.scale);
  const minScale = Math.min(coverScale, widest.current.scale);
  /** Zoom and pan set by the user; null = fitted to the strips. */
  const [scale, setScale] = useState(leftView.scale);
  const [pos, setPos] = useState(leftView.pos);
  useEffect(() => {
    Object.assign(leftView, { scale, pos });
  }, [scale, pos]);
  const fitView = () => {
    setScale(null);
    setPos({ x: 0, y: 0 });
    setFitCount((c) => c + 1);
  };
  // another stage's strips hang elsewhere: the view kept from the last one may show none of them
  const stageId = useQuery(trpc.stageList.queryOptions()).data?.activeId;
  useEffect(() => {
    if (!stageId || stageId === leftView.stageId) return;
    leftView.stageId = stageId;
    fitView();
  }, [stageId]);
  const currentScale = Math.max(minScale, scale ?? fitted.scale);
  const shownPos = clampStagePos(
    scale === null ? fitted.x : pos.x,
    scale === null ? fitted.y : pos.y,
    currentScale,
    view.w,
    view.h
  );

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setView({ w: entry.contentRect.width, h: entry.contentRect.height })
    );
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = strips.find((s) => s.id === selectedId) ?? null;

  const save = (device: PlacedDevice) => {
    if (stageSwitching()) return;
    setStrips((prev) => prev.map((s) => (s.id === device.id ? device : s)));
    upsert.mutate(device);
  };

  /** Where the shape turned last hung before: on its way to 180° it only passes 90°, moved or not. */
  const turning = useRef<{ id: string; from: Place; to: Place } | null>(null);
  const turnFrom = <T extends Place & { id: string }>(
    shape: T,
    rotation: number,
    size: { length: number; height?: number }
  ) => {
    const last = turning.current;
    const still = last?.id === shape.id && last.to.x === shape.x && last.to.y === shape.y;
    const from = still ? last.from : { x: shape.x, y: shape.y };
    const to = turned({ ...shape, ...from }, rotation, size);
    turning.current = { id: shape.id, from, to };
    return to;
  };
  const turnStrip = (device: PlacedDevice, rotation: number) =>
    save(
      turnFrom(device, rotation, { length: stripLedCount(catalogs.get(device.id)) * LED_PITCH })
    );
  const turnObject = (object: StageObject, rotation: number) => {
    const { width, height } = objectLines(object.lines);
    saveObject(turnFrom(object, rotation, { length: width, height }));
  };

  /**
   * Strips around the booth vary the show (variation.ts): numbered by their angle
   * around the stage's middle, so shifted cycles run around in a circle.
   */
  const varyStrips = () => {
    const before = strips;
    const around = aroundStage(
      strips.map((s) => ({ ...s, ledCount: stripLedCount(catalogs.get(s.id)) })),
      objects
    ).map((id) => strips.find((s) => s.id === id)!);
    const variations = spreadVariations(around.length);
    around.forEach((s, i) =>
      save({ ...s, variation: { ...variations[i], white: s.variation?.white } })
    );
    toast("Strips vary the show: shifted around the booth, every other one mirrored", {
      duration: UNDO_TOAST_MS,
      action: {
        label: "Undo",
        onClick: onThisStage(() => {
          // only the variation: the strips may have been moved or removed since
          for (const { id, variation } of before) {
            const now = stripsRef.current.find((s) => s.id === id);
            if (now) save({ ...now, variation: variation ?? null });
          }
        })
      }
    });
  };

  const handleWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;
    const oldScale = stage.scaleX();
    const pointer = stage.getPointerPosition()!;
    const mousePointTo = {
      x: (pointer.x - stage.x()) / oldScale,
      y: (pointer.y - stage.y()) / oldScale
    };
    const zoomIn = e.evt.deltaY < 0;
    const newScale = Math.min(
      ZOOM_MAX,
      Math.max(minScale, oldScale * (zoomIn ? ZOOM_FACTOR : 1 / ZOOM_FACTOR))
    );
    setScale(newScale);
    setPos({
      x: pointer.x - mousePointTo.x * newScale,
      y: pointer.y - mousePointTo.y * newScale
    });
  };

  // --- add strip = add device ---
  const [adding, setAdding] = useState<{ name: string; host: string; mac?: string } | null>(null);
  const [editingStage, setEditingStage] = useState(false);
  /** WLED devices on the network; rescanned while the add form is open. */
  const discovered = useQuery(
    trpc.wledDiscover.queryOptions(undefined, {
      enabled: !!adding,
      refetchInterval: DISCOVERY_REFRESH_MS
    })
  );
  const pickDiscovered = (mac: string) => {
    const found = discovered.data?.find((d) => d.mac === mac);
    if (!adding || !found) return;
    // keep a name the user typed; replace the generated default
    const name = adding.name === defaultStripName ? found.name : adding.name;
    setAdding({ name, host: found.host, mac: found.mac });
  };
  const defaultStripName = `Strip ${strips.length + 1}`;
  const addStrip = async () => {
    if (!adding || !adding.name.trim() || !adding.host.trim()) return;
    // below the lower end of a strip that hangs upright, not across it
    const below = nextStripY(bounds ? bounds.maxY - STRIP_THICKNESS / 2 : 0);
    // no room there: the first row from the top that no strip is on
    const rows = Array.from(
      { length: WORLD_HEIGHT / STRIP_GAP - 1 },
      (_, i) => (i + 1) * STRIP_GAP
    );
    const isFree = (y: number) => !strips.some((s) => Math.abs(s.y - y) < GRID_SIZE);
    const created = await upsert.mutateAsync({
      name: adding.name.trim(),
      host: adding.host.trim(),
      mac: adding.mac ?? null,
      latencyMs: DEFAULT_LATENCY_MS,
      idle: "off",
      x: snapToGrid(WORLD_WIDTH / 2),
      y: [below, ...rows].find(isFree) ?? below,
      rotation: 0
    });
    setAdding(null);
    setSelectedId(created.id);
  };

  // --- remove strip = remove device (undo restores it with the same id) ---
  const removeSelected = () => {
    if (stageSwitching()) return;
    if (!selected || inObjects.has(selected.id)) return; // its object's lines need it
    const removed: WledDevice = selected;
    const ids = strips.map((s) => s.id);
    setStrips((prev) => prev.filter((s) => s.id !== removed.id));
    remove.mutate({ id: removed.id });
    setSelectedId(null);
    toast(`Strip "${removed.name}" removed`, {
      duration: UNDO_TOAST_MS,
      action: {
        label: "Undo",
        onClick: onThisStage(
          () =>
            // not mutate's own onSuccess: it is dropped once another tab is open
            upsert
              .mutateAsync(removed)
              .then(() => {
                order.mutate({ ids });
                return queryClient.invalidateQueries(trpc.stripGroups.queryFilter());
              })
              .catch(() => undefined) // upsert's onError shows it
        )
      }
    });
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // only after a click on the stage (Delete on the timeline removes a region)
      if (isTypingTarget(e.target) || lastPointerArea() !== "stage" || building) return;
      // Backspace too: a Mac keyboard's "delete" key sends Backspace (like the timeline)
      const del = e.key === "Delete" || e.key === "Backspace";
      const rotate = e.key === "r" || e.key === "R";
      if (selectedObject) {
        if (del) removeSelectedObject();
        else if (rotate) turnObject(selectedObject, (selectedObject.rotation + 45) % 360);
        return;
      }
      if (!selected) return;
      if (del) removeSelected();
      else if (rotate) turnStrip(selected, (selected.rotation + 45) % 360);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selected, selectedObject, objects, building]);

  const gridLines: React.ReactNode[] = [];
  for (let x = 0; x <= WORLD_WIDTH; x += GRID_SIZE) {
    gridLines.push(
      <Line
        key={`v${x}`}
        points={[x, 0, x, WORLD_HEIGHT]}
        stroke={colors.ledOff}
        strokeWidth={1 / currentScale}
      />
    );
  }
  for (let y = 0; y <= WORLD_HEIGHT; y += GRID_SIZE) {
    gridLines.push(
      <Line
        key={`h${y}`}
        points={[0, y, WORLD_WIDTH, y]}
        stroke={colors.ledOff}
        strokeWidth={1 / currentScale}
      />
    );
  }

  const selectedCatalog = selected ? catalogs.get(selected.id) : undefined;
  const selectedStatus = !selected
    ? ""
    : selectedCatalog
      ? `WLED ${selectedCatalog.ver} · ${selectedCatalog.ledCount} LEDs`
      : catalogQueries[strips.indexOf(selected)]?.isLoading
        ? "Connecting…"
        : "Offline";

  // the setup tools only while editing the stage (always with no strips yet): the show page stays a monitor
  const setup = editingStage || strips.length === 0;

  return (
    <div data-area="stage" className="flex flex-col min-h-full">
      {/* toolbar: add form, or the selected strip's settings inline */}
      <div className="flex flex-wrap items-center gap-2 px-2 py-1.5">
        {!adding && (
          <>
            <StageSelector editing={setup} />
            {setup && <ToolbarDivider />}
          </>
        )}
        {adding ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              addStrip();
            }}
          >
            <Input
              autoFocus
              className="h-7 w-32"
              placeholder="Name"
              value={adding.name}
              onChange={(e) => setAdding({ ...adding, name: e.target.value })}
            />
            <NativeSelect
              className="h-7 w-56"
              aria-label="Device found on the network"
              value={adding.mac ?? ""}
              onChange={(e) => pickDiscovered(e.target.value)}
            >
              <option value="" disabled>
                {discovered.isFetching && !discovered.data?.length
                  ? "Searching the network…"
                  : discovered.data?.length
                    ? "Pick a device…"
                    : "No devices found"}
              </option>
              {discovered.data?.map((d) => (
                <option key={d.mac} value={d.mac} disabled={!!d.deviceId}>
                  {d.name}
                  {d.ledroomId &&
                    d.ledroomId !== d.name.toLowerCase() &&
                    ` · ${d.ledroomId}`} · {d.host}
                  {d.deviceId ? " (added)" : ""}
                </option>
              ))}
            </NativeSelect>
            {/* manual entry for devices the scan can't reach (other subnet) */}
            <Input
              className="h-7 w-36"
              placeholder="or IP, e.g. 192.168.1.50"
              value={adding.host}
              onChange={(e) =>
                setAdding({ ...adding, host: e.target.value.trim(), mac: undefined })
              }
            />
            <Button size="sm" type="submit" disabled={!adding.name.trim() || !adding.host}>
              Add
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setAdding(null)}>
              Cancel
            </Button>
          </form>
        ) : (
          setup && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setAdding({ name: defaultStripName, host: "" })}
            >
              + Add strip
            </Button>
          )
        )}
        {!adding && setup && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={strips.length === 0}
              onClick={() =>
                !stageSwitching() &&
                setBuilding({ name: `Object ${objects.length + 1}`, lines: [] })
              }
              title="Build a shape from lines of strips, e.g. a room's 4 walls"
            >
              + Object
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={strips.length === 0}
              onClick={() => !stageSwitching() && setGrouping(true)}
              title="Name groups of strips (left wall, DJ desk) that regions can play on"
            >
              Groups
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={strips.length < 2}
              onClick={varyStrips}
              title="Every strip plays the same show, a little different: cycles shifted around the booth, every other strip mirrored with its colors swapped"
            >
              Vary strips
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={removeSelected}
              disabled={!selected || inObjects.has(selected.id)}
              title={
                selected && inObjects.has(selected.id)
                  ? "Part of an object: take it out of the object's lines first"
                  : undefined
              }
            >
              Remove
            </Button>
          </>
        )}
        <StripHealth />
        <div className="ml-auto flex items-center gap-2">
          {strips.length > 0 && (
            <Button
              size="sm"
              variant={editingStage ? "default" : "ghost"}
              aria-pressed={editingStage}
              onClick={() => setEditingStage((on) => !on)}
              title="Add, arrange and remove strips, objects and stages"
            >
              {editingStage ? "Done" : "Edit stage"}
            </Button>
          )}
          <Button size="sm" variant="outline" title="Show all strips" onClick={fitView}>
            Fit
          </Button>
          <Segmented
            aria-label="Stage view"
            value={stageView}
            onChange={setStageView}
            options={STAGE_VIEWS}
          />
        </div>
      </div>

      {/* the selected strip's or object's settings */}
      <div className="flex flex-wrap items-center gap-2 px-2 pb-1.5 empty:hidden">
        {selected && !adding && (
          <>
            <Input
              key={`name ${selected.id} ${selected.name}`}
              className="h-7 w-28"
              defaultValue={selected.name}
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (!name) e.target.value = selected.name;
                else if (name !== selected.name) save({ ...selected, name });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              aria-label="Strip name"
            />
            {/* host is saved on blur / Enter: every change reconnects to the device */}
            <Input
              // the host too: discovery may have followed the strip to a new address
              key={`host ${selected.id} ${selected.host}`}
              className="h-7 w-32"
              defaultValue={selected.host}
              onBlur={(e) => {
                const host = e.target.value.trim();
                if (!host) e.target.value = selected.host;
                else if (host !== selected.host) save({ ...selected, host, mac: null });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              aria-label="IP / host"
            />
            <NativeSelect
              className="w-20"
              value={selected.rotation}
              onChange={(e) => turnStrip(selected, Number(e.target.value))}
              aria-label="Rotation"
            >
              {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
                <option key={deg} value={deg}>
                  {deg}°
                </option>
              ))}
            </NativeSelect>
            <label
              className="flex items-center gap-1 text-muted-foreground"
              title="Extra lead on top of the measured delay to the LEDs (e.g. distant speakers: about 3 ms per metre)"
            >
              Offset
              <Input
                type="number"
                min={0}
                max={1000}
                className="w-16 h-7"
                // 0 as the empty field's hint: a 0 in it would stay in front of what is typed
                value={selected.latencyMs || ""}
                placeholder="0"
                onChange={(e) => {
                  const ms = Math.round(Number(e.target.value));
                  save({ ...selected, latencyMs: Math.max(0, Math.min(1000, ms)) });
                }}
              />
              ms
            </label>
            <span className="text-xs text-muted-foreground tabular-nums">
              {measured.data?.[selected.id] != null
                ? `measured ${measured.data[selected.id]!.toFixed(1)} ms`
                : "delay not measured"}
            </span>
            <NativeSelect
              className="w-40"
              value={selected.idle}
              onChange={(e) => save({ ...selected, idle: e.target.value as WledDevice["idle"] })}
              aria-label="When no region plays"
            >
              <option value="off">Idle: switch off</option>
              <option value="keep">Idle: keep last effect</option>
            </NativeSelect>
            {/* a strip in an object has its order and direction on the object's lines */}
            {!inObjects.has(selected.id) && (
              <StripOrderFields
                device={selected}
                strips={strips.filter((s) => !inObjects.has(s.id))}
                onChange={save}
                onMove={(ids) => !stageSwitching() && order.mutate({ ids })}
              />
            )}
            <StripVariationFields device={selected} onChange={save} />
            <span className="text-xs text-muted-foreground">{selectedStatus}</span>
          </>
        )}
        {selectedObject && !adding && (
          <>
            <span className="font-medium">{selectedObject.name}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => !stageSwitching() && setBuilding(selectedObject)}
            >
              Edit lines
            </Button>
            {/* a strip in an object isn't drawn by itself: its settings open from here */}
            {strips
              .filter((s) => selectedObject.lines.some((l) => l.deviceId === s.id))
              .map((s) => (
                <Button
                  key={s.id}
                  size="sm"
                  variant="outline"
                  title="This strip's settings: name, address, offset, idle"
                  onClick={() => {
                    setSelectedObjectId(null);
                    setSelectedId(s.id);
                  }}
                >
                  {s.name}
                </Button>
              ))}
            <NativeSelect
              className="w-20"
              value={selectedObject.rotation}
              onChange={(e) => turnObject(selectedObject, Number(e.target.value))}
              aria-label="Object rotation"
            >
              {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
                <option key={deg} value={deg}>
                  {deg}°
                </option>
              ))}
            </NativeSelect>
            <Button size="sm" variant="destructive" onClick={removeSelectedObject}>
              Remove object
            </Button>
          </>
        )}
        {grouping && (
          <StripGroupsDialog
            objects={objects}
            strips={strips.filter((s) => !inObjects.has(s.id))}
            onClose={() => setGrouping(false)}
          />
        )}
        {building && (
          <StageObjectBuilder
            object={building}
            devices={strips}
            catalogs={catalogs}
            onSave={saveBuilt}
            onClose={() => setBuilding(null)}
          />
        )}
      </div>

      <div
        ref={containerRef}
        // short, the plan is fitted into what is left; the block scrolls only below this height
        className="relative flex-1 overflow-hidden min-h-16"
        style={{ background: stageView === "3d" ? "#000" : colors.stageBg }}
      >
        {stageView === "3d" && (
          <Stage3D
            strips={strips}
            objects={objects}
            catalogs={catalogs}
            live={live}
            stageId={stageId}
            fitCount={fitCount}
          />
        )}
        {stageView !== "3d" && view.w > 0 && view.h > 0 && (
          <Stage
            ref={stageRef}
            width={view.w}
            height={view.h}
            className="absolute inset-0"
            style={{ cursor: "grab" }}
            scaleX={currentScale}
            scaleY={currentScale}
            x={shownPos.x}
            y={shownPos.y}
            draggable
            onWheel={handleWheel}
            onClick={(e) => {
              if (e.target !== e.target.getStage()) return;
              setSelectedId(null);
              setSelectedObjectId(null);
            }}
            dragBoundFunc={(p) => clampStagePos(p.x, p.y, currentScale, view.w, view.h)}
            onDragEnd={(e) => {
              const stage = e.target.getStage();
              if (stage !== e.target) return;
              // a pan leaves the fitted view: keep the zoom it had
              setScale(currentScale);
              setPos({ x: stage.x(), y: stage.y() });
            }}
          >
            <Layer listening={false}>{gridLines}</Layer>
            <Layer ref={liveLayerRef}>
              {objects.map((object) => (
                <StageObjectShape
                  key={object.id}
                  object={object}
                  catalogs={catalogs}
                  live={live}
                  colors={colors}
                  isSelected={object.id === selectedObjectId}
                  onSelect={() => {
                    setSelectedId(null);
                    setSelectedObjectId(object.id);
                  }}
                  onDragEnd={(x, y) => {
                    // the view stays where it is (a fitted one would jump to the new spread)
                    if (scale === null) {
                      setScale(currentScale);
                      setPos(shownPos);
                    }
                    saveObject({ ...object, x, y });
                  }}
                />
              ))}
              {strips
                .filter((device) => !inObjects.has(device.id))
                .map((device) => (
                  <LedStripShape
                    key={device.id}
                    device={device}
                    catalog={catalogs.get(device.id)}
                    live={live}
                    colors={colors}
                    isSelected={device.id === selectedId}
                    onSelect={() => {
                      setSelectedObjectId(null);
                      setSelectedId(device.id);
                    }}
                    onDragEnd={(x, y) => {
                      // the view stays where it is (a fitted one would jump to the new strip spread)
                      if (scale === null) {
                        setScale(currentScale);
                        setPos(shownPos);
                      }
                      save({ ...device, x, y });
                    }}
                  />
                ))}
            </Layer>
          </Stage>
        )}
        <span className="pointer-events-none absolute bottom-2 left-3 text-xs text-(--stage-muted) opacity-70">
          {strips.length === 0
            ? "Add a strip: one per WLED controller"
            : stageView === "3d"
              ? "Drag: orbit · Right-drag: pan · Scroll: zoom"
              : "Scroll: zoom · Drag: pan / move · R: rotate · Del: remove"}
        </span>
      </div>
    </div>
  );
}

/** Separates the toolbar's groups. */
function ToolbarDivider() {
  return <div aria-hidden className="mx-1 h-5 w-px bg-border" />;
}

/**
 * The strip's place among the strips in no object (the order effects run through
 * them, whatever the plan looks like), and whether it is wired backwards.
 */
function StripOrderFields({
  device,
  strips,
  onChange,
  onMove
}: {
  device: PlacedDevice;
  strips: PlacedDevice[];
  onChange: (device: PlacedDevice) => void;
  onMove: (ids: string[]) => void;
}) {
  const at = strips.findIndex((s) => s.id === device.id);
  const move = (by: number) => {
    const ids = strips.map((s) => s.id);
    [ids[at], ids[at + by]] = [ids[at + by], ids[at]];
    onMove(ids);
  };
  return (
    <>
      <span
        className="flex items-center gap-1 text-xs text-muted-foreground"
        title="Effects that spread over the scene (Flow, Step) run through the strips in this order"
      >
        <Button
          size="sm"
          variant="ghost"
          aria-label="Earlier in the strip order"
          disabled={at <= 0}
          onClick={() => move(-1)}
        >
          <LucideChevronLeft />
        </Button>
        Strip {at + 1} of {strips.length}
        <Button
          size="sm"
          variant="ghost"
          aria-label="Later in the strip order"
          disabled={at >= strips.length - 1}
          onClick={() => move(1)}
        >
          <LucideChevronRight />
        </Button>
      </span>
      <span title="Wired backwards: its first LED is at the far end">
        <Switch
          className="text-xs text-muted-foreground"
          checked={!!device.flip}
          onChange={(flip) => onChange({ ...device, flip: flip || undefined })}
          label="Flip"
        />
      </span>
    </>
  );
}

const NO_VARIATION = { mirror: false, offset: 0, swapColors: false };
/** Cycle shifts offered for a strip (share of a cycle). */
const OFFSETS = [0, 0.25, 0.5, 0.75];
/** How much of a color channel a strip gets (%). */
const CHANNEL_LEVELS = [100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40];

/** A strip's variation of the show: mirrored, cycles shifted, colors swapped; and its color correction. */
function StripVariationFields({
  device,
  onChange
}: {
  device: PlacedDevice;
  onChange: (device: PlacedDevice) => void;
}) {
  const v: NonNullable<PlacedDevice["variation"]> = device.variation ?? NO_VARIATION;
  const white = v.white ?? [255, 255, 255];
  const setChannel = (channel: number, percent: number) => {
    const next = white.with(channel, Math.round(percent * 2.55)) as [number, number, number];
    set({ white: next.every((c) => c === 255) ? undefined : next });
  };
  const set = (change: Partial<typeof v>) => {
    const next = { ...v, ...change };
    const plain = !next.mirror && !next.offset && !next.swapColors && !next.white;
    onChange({ ...device, variation: plain ? null : next });
  };
  return (
    <>
      <span title="Play this strip backwards">
        <Switch
          className="text-xs text-muted-foreground"
          checked={v.mirror}
          onChange={(mirror) => set({ mirror })}
          label="Mirror"
        />
      </span>
      <NativeSelect
        className="w-24"
        value={v.offset}
        onChange={(e) => set({ offset: Number(e.target.value) })}
        aria-label="Cycle shift"
        title="Shift this strip's effect cycles, so effects run from strip to strip"
      >
        {OFFSETS.map((o) => (
          <option key={o} value={o}>
            {o ? `Shift ${o * 4}/4` : "No shift"}
          </option>
        ))}
      </NativeSelect>
      <span title="Swap the song's main and accent color on this strip">
        <Switch
          className="text-xs text-muted-foreground"
          checked={v.swapColors}
          onChange={(swapColors) => set({ swapColors })}
          label="Swap colors"
        />
      </span>
      {([1, 2] as const).map((channel) => {
        const name = channel === 1 ? "Green" : "Blue";
        return (
          <NativeSelect
            key={name}
            className="w-28"
            value={Math.round(white[channel] / 2.55)}
            onChange={(e) => setChannel(channel, Number(e.target.value))}
            aria-label={`${name} light`}
            title={`Turn this strip's ${name.toLowerCase()} light down until its colors look right (purple looks blue: less blue)`}
          >
            {CHANNEL_LEVELS.map((p) => (
              <option key={p} value={p}>
                {name} {p}%
              </option>
            ))}
          </NativeSelect>
        );
      })}
    </>
  );
}
