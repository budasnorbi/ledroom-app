import Konva from "konva";
import { useEffect, useRef, useState } from "react";
import { Group, Layer, Line, Rect, Stage, Text } from "react-konva";

const GRID_SIZE = 20;
const STAGE_HEIGHT = 600;
const ZOOM_MAX = 2.5;
const ZOOM_FACTOR = 1.1;

const LED_COUNT = 144;
const LED_STRIP_WIDTH = LED_COUNT;
const LED_STRIP_HEIGHT = 20;

function snapToGrid(value: number): number {
  return Math.round(value / GRID_SIZE) * GRID_SIZE;
}

function clampStagePos(
  x: number,
  y: number,
  scale: number,
  stageWidth: number,
  worldWidth: number,
  worldHeight: number
) {
  return {
    x: Math.min(0, Math.max(stageWidth - worldWidth * scale, x)),
    y: Math.min(0, Math.max(STAGE_HEIGHT - worldHeight * scale, y))
  };
}

interface LedStrip {
  id: string;
  x: number;
  y: number;
  rotation: number;
  label: string;
}

function LedStripShape({
  strip,
  isSelected,
  worldWidth,
  worldHeight,
  onSelect,
  onDragEnd
}: {
  strip: LedStrip;
  isSelected: boolean;
  worldWidth: number;
  worldHeight: number;
  onSelect: () => void;
  onDragEnd: (x: number, y: number) => void;
}) {
  return (
    <Group
      x={strip.x}
      y={strip.y}
      offsetX={LED_STRIP_WIDTH / 2}
      offsetY={LED_STRIP_HEIGHT / 2}
      rotation={strip.rotation}
      draggable
      onClick={onSelect}
      onTap={onSelect}
      onDragMove={(e) => {
        const node = e.target;
        const pad = GRID_SIZE;
        const hw = LED_STRIP_WIDTH / 2;
        const hh = LED_STRIP_HEIGHT / 2;
        node.x(Math.max(pad + hw, Math.min(worldWidth - pad - hw, snapToGrid(node.x()))));
        node.y(Math.max(pad + hh, Math.min(worldHeight - pad - hh, snapToGrid(node.y()))));
      }}
      onDragEnd={(e) => {
        const node = e.target;
        const pad = GRID_SIZE;
        const hw = LED_STRIP_WIDTH / 2;
        const hh = LED_STRIP_HEIGHT / 2;
        onDragEnd(
          Math.max(pad + hw, Math.min(worldWidth - pad - hw, snapToGrid(node.x()))),
          Math.max(pad + hh, Math.min(worldHeight - pad - hh, snapToGrid(node.y())))
        );
      }}
    >
      <Rect
        width={LED_STRIP_WIDTH}
        height={LED_STRIP_HEIGHT}
        fill="#1a1a1a"
        stroke={isSelected ? "#60a5fa" : "#444"}
        strokeWidth={isSelected ? 2 : 1}
        cornerRadius={2}
        shadowColor={isSelected ? "#60a5fa" : "transparent"}
        shadowBlur={isSelected ? 8 : 0}
        shadowOpacity={0.6}
      />
      {Array.from({ length: LED_COUNT }, (_, i) => (
        <Rect
          key={i}
          x={i}
          y={(LED_STRIP_HEIGHT - 6) / 2}
          width={1}
          height={6}
          fill="#ff4400"
          strokeEnabled={false}
          opacity={0.9}
        />
      ))}
      <Text
        x={0}
        y={LED_STRIP_HEIGHT + 3}
        text={strip.label}
        fontSize={10}
        fill={isSelected ? "#60a5fa" : "#888"}
        fontFamily="monospace"
      />
    </Group>
  );
}

function screenToWorld(screenPx: number): number {
  return Math.floor(screenPx / 2 / GRID_SIZE) * GRID_SIZE;
}

export function LedStageEditor() {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const [stageWidth, setStageWidth] = useState(600);
  const [scale, setScale] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  const [worldWidth, setWorldWidth] = useState(() => screenToWorld(window.innerWidth));
  const worldHeight = Math.floor(STAGE_HEIGHT / GRID_SIZE) * GRID_SIZE;

  const zoomMin = stageWidth / worldWidth;

  useEffect(() => {
    const onResize = () => setWorldWidth(screenToWorld(window.innerWidth));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      setStageWidth(entry.contentRect.width);
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [strips, setStrips] = useState<LedStrip[]>([
    {
      id: "strip-1",
      x: snapToGrid(screenToWorld(window.innerWidth) / 2),
      y: STAGE_HEIGHT / 2,
      rotation: 0,
      label: "LED Strip 1"
    }
  ]);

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

    const direction = e.evt.deltaY < 0 ? 1 : -1;
    const newScale = Math.min(
      ZOOM_MAX,
      Math.max(zoomMin, oldScale * (direction > 0 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR))
    );

    const rawPos = {
      x: pointer.x - mousePointTo.x * newScale,
      y: pointer.y - mousePointTo.y * newScale
    };

    setScale(newScale);
    setPos(clampStagePos(rawPos.x, rawPos.y, newScale, stageWidth, worldWidth, worldHeight));
  };

  const handleStageClick = (e: Konva.KonvaEventObject<MouseEvent>) => {
    if (e.target === e.target.getStage()) setSelectedId(null);
  };

  const handleDragEnd = (id: string, x: number, y: number) => {
    setStrips((prev) => prev.map((s) => (s.id === id ? { ...s, x, y } : s)));
  };

  const addStrip = () => {
    const id = `strip-${Date.now()}`;
    setStrips((prev) => [
      ...prev,
      {
        id,
        x: snapToGrid(worldWidth / 2),
        y: STAGE_HEIGHT / 2,
        rotation: 0,
        label: `LED Strip ${prev.length + 1}`
      }
    ]);
    setSelectedId(id);
  };

  const removeSelected = () => {
    if (!selectedId) return;
    setStrips((prev) => prev.filter((s) => s.id !== selectedId));
    setSelectedId(null);
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedId) removeSelected();
      } else if ((e.key === "r" || e.key === "R") && selectedId) {
        setStrips((prev) =>
          prev.map((s) => (s.id === selectedId ? { ...s, rotation: (s.rotation + 45) % 360 } : s))
        );
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedId]);

  const gridLines: React.ReactNode[] = [];
  for (let x = 0; x <= worldWidth; x += GRID_SIZE) {
    gridLines.push(
      <Line
        key={`v${x}`}
        points={[x, 0, x, worldHeight]}
        stroke="#2a2a2a"
        strokeWidth={1 / scale}
      />
    );
  }
  for (let y = 0; y <= worldHeight; y += GRID_SIZE) {
    gridLines.push(
      <Line key={`h${y}`} points={[0, y, worldWidth, y]} stroke="#2a2a2a" strokeWidth={1 / scale} />
    );
  }

  return (
    <div className="flex flex-col w-1/2 gap-2">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-1">
        <button
          onClick={addStrip}
          className="px-3 py-1 text-xs text-white bg-blue-600 rounded hover:bg-blue-500"
        >
          + Add Strip
        </button>
        <button
          onClick={removeSelected}
          disabled={!selectedId}
          className="px-3 py-1 text-xs text-white bg-red-700 rounded hover:bg-red-600 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Remove Selected
        </button>
        <button
          onClick={() => {
            setScale(1);
            setPos({ x: 0, y: 0 });
          }}
          className="px-3 py-1 text-xs text-white bg-gray-700 rounded hover:bg-gray-600"
        >
          Reset View
        </button>
        <span className="text-xs text-gray-500">{Math.round(scale * 100)}%</span>
        <span className="ml-auto text-xs text-gray-500">
          {selectedId
            ? `Selected: ${strips.find((s) => s.id === selectedId)?.label} · R to rotate 90°`
            : "Scroll to zoom · Drag to pan · Del to remove"}
        </span>
      </div>

      {/* Canvas */}
      <div ref={containerRef} className="w-full overflow-hidden border border-gray-700 rounded">
        <Stage
          ref={stageRef}
          width={stageWidth}
          height={STAGE_HEIGHT}
          style={{ background: "#111", cursor: "grab" }}
          scaleX={scale}
          scaleY={scale}
          x={pos.x}
          y={pos.y}
          draggable
          onWheel={handleWheel}
          onClick={handleStageClick}
          dragBoundFunc={(p) => clampStagePos(p.x, p.y, scale, stageWidth, worldWidth, worldHeight)}
          onDragEnd={(e) => {
            const stage = e.target.getStage();
            if (!stage) return;
            setPos(clampStagePos(stage.x(), stage.y(), scale, stageWidth, worldWidth, worldHeight));
          }}
        >
          <Layer listening={false}>{gridLines}</Layer>
          <Layer>
            {strips.map((strip) => (
              <LedStripShape
                key={strip.id}
                strip={strip}
                isSelected={strip.id === selectedId}
                worldWidth={worldWidth}
                worldHeight={worldHeight}
                onSelect={() => setSelectedId(strip.id)}
                onDragEnd={(x, y) => handleDragEnd(strip.id, x, y)}
              />
            ))}
          </Layer>
        </Stage>
      </div>
    </div>
  );
}
