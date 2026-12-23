import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";
import { CSSProperties, FC, useEffect, useRef, useState } from "react";
import { PHASE_STYLE } from "./TrackBits";

/** Slots shown past the set's end (room for a previewed track going in last). */
export const LOOKAHEAD_SLOTS = 4;

const PAD = { left: 28, right: 36, top: 10, bottom: 20 };
const HEIGHT = 170;
/** Room a two-digit slot number needs (px). */
const MIN_LABEL_PX = 14;

/**
 * The set's energy flow: energy (1-10) per track as a line, phase colours on the
 * points, BPM as a faint second line (right axis); a click on a point picks that track.
 *
 * The track in the preview player shows too: a set track gets a ring, one not in
 * the set a ghost point at the slot it would go into (`insertAt`), with the flow
 * as it would become dashed over the current one. Both pulse on the track's beat
 * while it plays.
 */
export const EnergyCurve: FC<{
  tracks: LibraryTrack[];
  onSelect?: (index: number) => void;
  /** The track in the preview player. */
  preview?: LibraryTrack | null;
  /** Slot a previewed track that is not in the set would go into (default: after the last). */
  insertAt?: number;
  /** The preview is playing: its point pulses. */
  playing?: boolean;
}> = ({ tracks, onSelect, preview = null, insertAt, playing = false }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(200, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const slots = Math.max(tracks.length + LOOKAHEAD_SLOTS, 8);
  const innerW = width - PAD.left - PAD.right;
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (slots === 1 ? innerW / 2 : (i / (slots - 1)) * innerW);
  // slot numbers thinned out on a long set, so they never run into each other
  const labelStep =
    [1, 2, 5, 10, 20, 50].find((s) => (s * innerW) / (slots - 1) >= MIN_LABEL_PX) ?? 100;
  const y = (energy: number) => PAD.top + (1 - (energy - 1) / 9) * innerH;

  const bpms = tracks.map((t) => t.bpm).filter((b): b is number => b !== null);
  const bpmLo = bpms.length ? Math.floor(Math.min(...bpms) - 2) : 120;
  const bpmHi = bpms.length ? Math.ceil(Math.max(...bpms) + 2) : 135;
  const yBpm = (bpm: number) => PAD.top + (1 - (bpm - bpmLo) / Math.max(1, bpmHi - bpmLo)) * innerH;

  const energyPath = tracks
    .map((t, i) => (t.energy === null ? null : `${x(i)},${y(t.energy)}`))
    .filter(Boolean)
    .join(" L ");
  const bpmPath = tracks
    .map((t, i) => (t.bpm === null ? null : `${x(i)},${yBpm(t.bpm)}`))
    .filter(Boolean)
    .join(" L ");

  // the previewed track: in the set (ring), or where it would go (ghost + the flow it makes)
  const previewIndex = preview ? tracks.findIndex((t) => t.id === preview.id) : -1;
  const ghost = preview && previewIndex < 0 ? preview : null;
  const at = Math.min(Math.max(insertAt ?? tracks.length, 0), tracks.length);
  const flow = ghost ? [...tracks.slice(0, at), ghost, ...tracks.slice(at)] : tracks;
  // from the track before the insert on: what changes
  const ghostPath = ghost
    ? flow
        .map((t, i) => (i < at - 1 || t.energy === null ? null : `${x(i)},${y(t.energy)}`))
        .filter(Boolean)
        .join(" L ")
    : "";
  const before = ghost ? (flow[at - 1]?.energy ?? null) : null;
  const after = ghost ? (flow[at + 1]?.energy ?? null) : null;
  const delta = (from: number | null, to: number | null) =>
    from === null || to === null ? "" : to - from > 0 ? `+${to - from}` : `${to - from || "±0"}`;
  const pulseStyle = {
    "--beat": `${(60 / (preview?.bpm || 120)).toFixed(3)}s`
  } as CSSProperties;
  const pulse = playing ? "energy-ping" : "hidden";

  return (
    <div ref={wrapRef} className="w-full select-none">
      <svg width={width} height={HEIGHT} className="block">
        {/* grid: energy 1-10 */}
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((e) => (
          <g key={e}>
            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y(e)}
              y2={y(e)}
              stroke="var(--border)"
              strokeWidth={e % 5 === 0 ? 1 : 0.5}
            />
            {e % 2 === 0 || e === 1 ? (
              <text
                x={PAD.left - 6}
                y={y(e) + 3}
                textAnchor="end"
                fontSize={9}
                fill="var(--muted-foreground)"
              >
                {e}
              </text>
            ) : null}
          </g>
        ))}
        <text x={width - PAD.right + 4} y={PAD.top + 8} fontSize={9} fill="var(--muted-foreground)">
          {bpmHi}
        </text>
        <text
          x={width - PAD.right + 4}
          y={PAD.top + innerH}
          fontSize={9}
          fill="var(--muted-foreground)"
        >
          {bpmLo}
        </text>
        <text
          x={width - PAD.right + 4}
          y={PAD.top + innerH / 2 + 3}
          fontSize={9}
          fill="var(--muted-foreground)"
        >
          BPM
        </text>

        {/* slot columns, the set's end marked */}
        {Array.from({ length: slots }, (_, i) =>
          i === 0 || (i + 1) % labelStep === 0 ? (
            <text
              key={i}
              x={x(i)}
              y={HEIGHT - 6}
              textAnchor="middle"
              fontSize={9}
              fill="var(--muted-foreground)"
            >
              {i + 1}
            </text>
          ) : null
        )}
        {tracks.length > 0 && (
          <line
            x1={x(tracks.length - 0.5)}
            x2={x(tracks.length - 0.5)}
            y1={PAD.top}
            y2={PAD.top + innerH}
            stroke="var(--border)"
            strokeDasharray="2 3"
          />
        )}

        {bpmPath && (
          <path
            d={`M ${bpmPath}`}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeOpacity={0.5}
            strokeWidth={1}
          />
        )}

        {energyPath && (
          <path
            d={`M ${energyPath}`}
            fill="none"
            stroke="var(--primary)"
            strokeWidth={2.5}
            strokeLinejoin="round"
          />
        )}
        {tracks.map((t, i) =>
          t.energy === null ? null : (
            <circle
              key={`e${i}`}
              cx={x(i)}
              cy={y(t.energy)}
              r={5}
              fill={
                t.phases.length
                  ? PHASE_STYLE[t.phases[t.phases.length - 1]].color
                  : "var(--primary)"
              }
              stroke="var(--card)"
              strokeWidth={1.5}
              className="cursor-pointer"
              onClick={() => onSelect?.(i)}
            >
              <title>{`${i + 1}. ${t.title} — E${t.energy}, ${t.bpm ?? "?"} BPM, ${t.camelot ?? "?"}`}</title>
            </circle>
          )
        )}

        {/* the set track in the player */}
        {previewIndex >= 0 && tracks[previewIndex].energy !== null && (
          <g data-testid="energy-playing" style={pulseStyle} pointerEvents="none">
            <circle
              className={pulse}
              cx={x(previewIndex)}
              cy={y(tracks[previewIndex].energy!)}
              r={6}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={2}
            />
            <circle
              cx={x(previewIndex)}
              cy={y(tracks[previewIndex].energy!)}
              r={8.5}
              fill="none"
              stroke="var(--foreground)"
              strokeWidth={1.5}
            />
          </g>
        )}

        {/* a track not in the set: where it would go, and the flow it would make */}
        {ghost && (
          <g data-testid="energy-ghost" style={pulseStyle} pointerEvents="none">
            {ghost.energy === null ? (
              <line
                className={playing ? "energy-breathe" : undefined}
                x1={x(at)}
                x2={x(at)}
                y1={PAD.top}
                y2={PAD.top + innerH}
                stroke="var(--primary)"
                strokeWidth={1.5}
                strokeDasharray="3 3"
              />
            ) : (
              <>
                {ghostPath.includes(" L ") && (
                  <path
                    data-testid="energy-ghost-flow"
                    className={playing ? "energy-breathe" : undefined}
                    d={`M ${ghostPath}`}
                    fill="none"
                    stroke="var(--primary)"
                    strokeOpacity={0.75}
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    strokeLinejoin="round"
                  />
                )}
                <circle
                  className={pulse}
                  cx={x(at)}
                  cy={y(ghost.energy)}
                  r={6}
                  fill="var(--primary)"
                  fillOpacity={0.35}
                  stroke="var(--primary)"
                  strokeWidth={1.5}
                />
                <circle
                  cx={x(at)}
                  cy={y(ghost.energy)}
                  r={5}
                  fill="var(--card)"
                  stroke="var(--primary)"
                  strokeWidth={2}
                  strokeDasharray="2 2"
                />
              </>
            )}
            <text
              x={x(at)}
              y={ghost.energy === null ? PAD.top + 8 : y(ghost.energy) - 10}
              textAnchor="middle"
              fontSize={10}
              fontWeight={600}
              fill="var(--foreground)"
              stroke="var(--card)"
              strokeWidth={3}
              paintOrder="stroke"
            >
              {ghost.energy === null
                ? "E?"
                : [`E${ghost.energy}`, delta(before, ghost.energy)].filter(Boolean).join(" ")}
            </text>
            <title>
              {`${ghost.title} would be #${at + 1}: ` +
                [before, ghost.energy, after]
                  .map((e, i) =>
                    (i === 0 && at === 0) || (i === 2 && at >= tracks.length)
                      ? null
                      : `E${e ?? "?"}`
                  )
                  .filter(Boolean)
                  .join(" → ") +
                (after !== null && ghost.energy !== null
                  ? ` (then ${delta(ghost.energy, after)})`
                  : "")}
            </title>
          </g>
        )}
      </svg>
    </div>
  );
};
