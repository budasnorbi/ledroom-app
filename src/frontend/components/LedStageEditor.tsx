import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import type { WledCatalog, WledDevice } from "@backend/nest/features/led/led.types";
import { useLiveDevices } from "@render/utils/live-devices";
import {
  GRID_SIZE,
  LED_PITCH,
  nextStripY,
  PlacedDevice,
  placeDevices,
  STRIP_THICKNESS,
  stripLedCount,
  stripsBounds,
  WORLD_HEIGHT,
  WORLD_WIDTH
} from "@render/utils/stage";
import { spreadVariations } from "@backend/nest/features/led/variation";
import { Frame, LocalFest } from "@render/utils/stage-frames";
import { queryClient, trpc } from "@render/utils/trpc";
import Konva from "konva";
import { useEffect, useMemo, useRef, useState } from "react";
import { Group, Layer, Line, Rect, Shape, Stage, Text } from "react-konva";
import { toast } from "sonner";
import { lastPointerArea } from "../utils/pointer-area";
import { isTypingTarget } from "../utils/shortcut-target";
import { ThemeColors, useThemeColors } from "../utils/theme";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { NativeSelect } from "./ui/native-select";
import { Switch } from "./ui/switch";

const ZOOM_MAX = 2.5;
const ZOOM_FACTOR = 1.1;
/** Room around the strips when the view is fitted to them (world px). */
const FIT_PADDING = 4 * GRID_SIZE;
/** How long the "Strip removed" toast (with Undo) stays. */
const UNDO_TOAST_MS = 6000;
/** How often the add form refreshes the list of devices found on the network. */
const DISCOVERY_REFRESH_MS = 5000;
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

/** Live LED colors per device, shared by all strip shapes and refreshed every frame. */
type LiveFrames = { current: Map<string, Frame> };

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
  const clampX = (x: number) => Math.max(length / 2, Math.min(WORLD_WIDTH - length / 2, x));
  const clampY = (y: number) =>
    Math.max(STRIP_THICKNESS, Math.min(WORLD_HEIGHT - STRIP_THICKNESS, y));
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
      onDragMove={(e) => {
        e.target.x(clampX(snapToGrid(e.target.x())));
        e.target.y(clampY(snapToGrid(e.target.y())));
      }}
      onDragEnd={(e) => onDragEnd(e.target.x(), e.target.y())}
    >
      <Rect
        width={length}
        height={STRIP_THICKNESS}
        fill={colors.ledOff}
        stroke={isSelected ? colors.primary : colors.mutedForeground}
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
            ctx.fillRect(i * LED_PITCH, 2, LED_PITCH, STRIP_THICKNESS - 4);
          }
        }}
      />
      <Text
        x={0}
        y={STRIP_THICKNESS + 4}
        text={`${device.name} · ${catalog ? `${ledCount} LEDs` : "offline"}`}
        fontSize={12}
        fill={isSelected ? colors.primary : colors.mutedForeground}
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
      }
    })
  );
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

  // --- live colors: device frames (+ locally rendered Fest effects), redrawn every frame ---
  useLiveDevices(strips.map((s) => s.id));
  const live = useRef(new Map<string, Frame>());
  const catalogsRef = useRef(catalogs);
  catalogsRef.current = catalogs;
  const stripsRef = useRef(strips);
  stripsRef.current = strips;
  const liveLayerRef = useRef<Konva.Layer>(null);
  useEffect(() => {
    const received = new Map<string, Frame>();
    const unsubscribe = window.electron.onWledLive((frame) => received.set(frame.deviceId, frame));
    const local = new LocalFest();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const next = new Map<string, Frame>();
      for (const { id, variation } of stripsRef.current) {
        const frame = received.get(id) ?? null;
        const composed = local.compose(id, catalogsRef.current.get(id), frame, variation) ?? frame;
        if (composed) next.set(id, composed);
      }
      live.current = next;
      liveLayerRef.current?.batchDraw();
    };
    raf = requestAnimationFrame(tick);
    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
    };
  }, []);

  // --- view: the stage always covers the block (grid edge to edge); it starts
  // zoomed onto the strips, and "Fit" goes back there ---
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const minScale = view.w && view.h ? Math.max(view.w / WORLD_WIDTH, view.h / WORLD_HEIGHT) : 1;
  const bounds = stripsBounds(
    strips.map((s) => ({
      x: s.x,
      y: s.y,
      rotation: s.rotation,
      length: stripLedCount(catalogs.get(s.id)) * LED_PITCH
    }))
  );
  const fitted = (() => {
    if (!bounds || !view.w || !view.h) return { scale: minScale, x: 0, y: 0 };
    const w = bounds.maxX - bounds.minX + 2 * FIT_PADDING;
    const h = bounds.maxY - bounds.minY + 2 * FIT_PADDING;
    const s = Math.max(minScale, Math.min(ZOOM_MAX, view.w / w, view.h / h));
    return {
      scale: s,
      x: view.w / 2 - ((bounds.minX + bounds.maxX) / 2) * s,
      y: view.h / 2 - ((bounds.minY + bounds.maxY) / 2) * s
    };
  })();
  /** Zoom and pan set by the user; null = fitted to the strips. */
  const [scale, setScale] = useState<number | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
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
    setStrips((prev) => prev.map((s) => (s.id === device.id ? device : s)));
    upsert.mutate(device);
  };

  /**
   * Strips around the booth vary the show (variation.ts): numbered by their angle
   * around the stage's middle, so shifted cycles run around in a circle.
   */
  const varyStrips = () => {
    const before = strips;
    const cx = strips.reduce((sum, s) => sum + (s.x ?? 0), 0) / strips.length;
    const cy = strips.reduce((sum, s) => sum + (s.y ?? 0), 0) / strips.length;
    const around = [...strips].sort(
      (a, b) =>
        Math.atan2((a.y ?? 0) - cy, (a.x ?? 0) - cx) - Math.atan2((b.y ?? 0) - cy, (b.x ?? 0) - cx)
    );
    const variations = spreadVariations(around.length);
    around.forEach((s, i) => save({ ...s, variation: variations[i] }));
    toast("Strips vary the show: shifted around the booth, every other one mirrored", {
      duration: UNDO_TOAST_MS,
      action: { label: "Undo", onClick: () => before.forEach(save) }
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
    const lowest = strips.reduce((max, s) => Math.max(max, s.y), 0);
    const created = await upsert.mutateAsync({
      name: adding.name.trim(),
      host: adding.host.trim(),
      mac: adding.mac ?? null,
      latencyMs: DEFAULT_LATENCY_MS,
      idle: "off",
      x: snapToGrid(WORLD_WIDTH / 2),
      y: nextStripY(lowest),
      rotation: 0
    });
    setAdding(null);
    setSelectedId(created.id);
  };

  // --- remove strip = remove device (undo restores it with the same id) ---
  const removeSelected = () => {
    if (!selected) return;
    const removed: WledDevice = selected;
    setStrips((prev) => prev.filter((s) => s.id !== removed.id));
    remove.mutate({ id: removed.id });
    setSelectedId(null);
    toast(`Strip "${removed.name}" removed`, {
      duration: UNDO_TOAST_MS,
      action: { label: "Undo", onClick: () => upsert.mutate(removed) }
    });
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // only after a click on the stage (Delete on the timeline removes a region)
      if (isTypingTarget(e.target) || !selected || lastPointerArea() !== "stage") return;
      // Backspace too: a Mac keyboard's "delete" key sends Backspace (like the timeline)
      if (e.key === "Delete" || e.key === "Backspace") removeSelected();
      else if (e.key === "r" || e.key === "R") {
        save({ ...selected, rotation: (selected.rotation + 45) % 360 });
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selected]);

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

  return (
    <div
      data-area="stage"
      className="flex flex-col h-full min-h-[16rem] gap-2 px-3 pt-1 pb-3 text-sm"
    >
      {/* toolbar: add form, or the selected strip's settings inline */}
      <div className="flex flex-wrap items-center gap-2">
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
                  {d.name} · {d.host}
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
          <Button size="sm" onClick={() => setAdding({ name: defaultStripName, host: "" })}>
            + Add strip
          </Button>
        )}
        {!adding && (
          <>
            <Button size="sm" variant="destructive" onClick={removeSelected} disabled={!selected}>
              Remove
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setScale(null);
                setPos({ x: 0, y: 0 });
              }}
            >
              Fit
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
          </>
        )}
        {selected && !adding && (
          <>
            <Input
              className="h-7 w-28"
              value={selected.name}
              onChange={(e) => save({ ...selected, name: e.target.value })}
              aria-label="Strip name"
            />
            {/* host is saved on blur / Enter: every change reconnects to the device */}
            <Input
              key={selected.id}
              className="h-7 w-32"
              defaultValue={selected.host}
              onBlur={(e) => {
                const host = e.target.value.trim();
                if (host && host !== selected.host) save({ ...selected, host });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              aria-label="IP / host"
            />
            <NativeSelect
              className="w-20"
              value={selected.rotation}
              onChange={(e) => save({ ...selected, rotation: Number(e.target.value) })}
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
                value={selected.latencyMs}
                onChange={(e) => save({ ...selected, latencyMs: Number(e.target.value) })}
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
            <StripVariationFields device={selected} onChange={save} />
            <span className="text-xs text-muted-foreground">{selectedStatus}</span>
          </>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {strips.length === 0
            ? "Add a strip: one per WLED controller"
            : "Scroll: zoom · Drag: pan / move · R: rotate · Del: remove"}
        </span>
      </div>

      <div
        ref={containerRef}
        className="relative flex-1 min-h-0 overflow-hidden rounded-lg"
        style={{ background: colors.stageBg }}
      >
        {view.w > 0 && view.h > 0 && (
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
              if (e.target === e.target.getStage()) setSelectedId(null);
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
              {strips.map((device) => (
                <LedStripShape
                  key={device.id}
                  device={device}
                  catalog={catalogs.get(device.id)}
                  live={live}
                  colors={colors}
                  isSelected={device.id === selectedId}
                  onSelect={() => setSelectedId(device.id)}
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
      </div>
    </div>
  );
}

const NO_VARIATION = { mirror: false, offset: 0, swapColors: false };
/** Cycle shifts offered for a strip (share of a cycle). */
const OFFSETS = [0, 0.25, 0.5, 0.75];

/** A strip's variation of the show: mirrored, cycles shifted, colors swapped. */
function StripVariationFields({
  device,
  onChange
}: {
  device: PlacedDevice;
  onChange: (device: PlacedDevice) => void;
}) {
  const v = device.variation ?? NO_VARIATION;
  const set = (change: Partial<typeof v>) => {
    const next = { ...v, ...change };
    const plain = !next.mirror && !next.offset && !next.swapColors;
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
    </>
  );
}
