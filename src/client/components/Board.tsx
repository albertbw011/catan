import { useCallback, useMemo, useRef, useState } from 'react';
import type { EdgeId, HexId, Terrain, VertexId } from '@shared/types';
import type { GameView } from '@shared/view';
import { HEX_POLYGON } from '@shared/board';
import { PLAYER_COLORS, TERRAIN_INFO } from '@shared/config';

/**
 * The board, drawn as an admiralty sea chart.
 *
 * Everything is laid out in board units (one hex circumradius = 1) and scaled by
 * the SVG viewBox, so a 19-tile and a 37-tile board share identical geometry
 * code and identical stroke weights — the board simply gets denser as players
 * are added rather than needing a second renderer.
 */

export type PickKind = 'vertex' | 'edge' | 'hex';

interface BoardProps {
  game: GameView;
  legalVertices?: Set<VertexId>;
  legalEdges?: Set<EdgeId>;
  legalHexes?: Set<HexId>;
  onPick?: (kind: PickKind, id: string) => void;
}

const TERRAIN_FILL: Record<Terrain, string> = {
  lumber: 'var(--t-lumber)',
  brick: 'var(--t-brick)',
  wool: 'var(--t-wool)',
  grain: 'var(--t-grain)',
  ore: 'var(--t-ore)',
  desert: 'var(--t-desert)',
};

/** Probability dots: how many of the 36 dice combinations produce this number. */
function pipCount(n: number): number {
  return 6 - Math.abs(7 - n);
}

function hexPoints(cx: number, cy: number, inset = 0.975): string {
  return HEX_POLYGON.map((p) => `${cx + p.x * inset},${cy + p.y * inset}`).join(' ');
}

function colorOf(colorIndex: number): string {
  return PLAYER_COLORS[colorIndex % PLAYER_COLORS.length].hex;
}

export function Board({ game, legalVertices, legalEdges, legalHexes, onPick }: BoardProps) {
  const { board } = game;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; panX: number; panY: number; moved: boolean } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const base = useMemo(() => {
    const { minX, minY, maxX, maxY } = board.bounds;
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY };
  }, [board.bounds]);

  const viewBox = useMemo(() => {
    const w = base.w / zoom;
    const h = base.h / zoom;
    return `${base.cx + pan.x - w / 2} ${base.cy + pan.y - h / 2} ${w} ${h}`;
  }, [base, zoom, pan]);

  // Pointer panning. A click only counts as a pick if the pointer barely moved,
  // so dragging the board never places a settlement by accident.
  const onPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0) return;
      drag.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y, moved: false };
      // Deliberately no setPointerCapture here: capturing on pointerdown
      // retargets the subsequent click to the <svg>, so it would never reach the
      // vertex or edge hit target underneath. Capture starts once we know the
      // gesture is a drag, which is the only time we actually need it.
    },
    [pan],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.moved) {
        if (Math.hypot(dx, dy) < 4) return;
        d.moved = true;
        // Now it is unambiguously a pan — capture so it keeps tracking off-element.
        svgRef.current?.setPointerCapture(e.pointerId);
      }
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return;
      const unitsPerPx = base.w / zoom / rect.width;
      setPan({ x: d.panX - dx * unitsPerPx, y: d.panY - dy * unitsPerPx });
    },
    [base.w, zoom],
  );

  const onPointerUp = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if (svgRef.current?.hasPointerCapture(e.pointerId)) {
      svgRef.current.releasePointerCapture(e.pointerId);
    }
    // Cleared after the click handler runs, so `pick` can still see `moved`.
    setTimeout(() => {
      drag.current = null;
    }, 0);
  }, []);

  const pick = useCallback(
    (kind: PickKind, id: string) => {
      if (drag.current?.moved) return;
      onPick?.(kind, id);
    },
    [onPick],
  );

  const nudgeZoom = (delta: number) =>
    setZoom((z) => Math.min(3, Math.max(0.6, Number((z + delta).toFixed(2)))));

  const reset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <svg
        ref={svgRef}
        className="board"
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`Game board, ${Object.keys(board.hexes).length} tiles`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={(e) => nudgeZoom(e.deltaY > 0 ? -0.12 : 0.12)}
      >
        <defs>
          {/*
            Terrain hatching. Texture is a second channel alongside hue, so the
            six terrains stay distinguishable without relying on colour alone.
            Kept under 12% opacity so number tokens always win the foreground.
          */}
          <pattern id="hatch-lumber" width="0.16" height="0.16" patternUnits="userSpaceOnUse">
            <path d="M0.08 0 V0.16" stroke="#0b1a10" strokeWidth="0.028" opacity="0.16" />
          </pattern>
          <pattern id="hatch-brick" width="0.22" height="0.14" patternUnits="userSpaceOnUse">
            <path d="M0 0.07 H0.22 M0.11 0 V0.07 M0 0.07 V0.14" stroke="#3d1c0d" strokeWidth="0.02" opacity="0.16" />
          </pattern>
          <pattern id="hatch-wool" width="0.17" height="0.17" patternUnits="userSpaceOnUse">
            <circle cx="0.085" cy="0.085" r="0.028" fill="#2c3a13" opacity="0.16" />
          </pattern>
          <pattern id="hatch-grain" width="0.15" height="0.15" patternUnits="userSpaceOnUse">
            <path d="M0 0.15 L0.15 0" stroke="#5c4106" strokeWidth="0.026" opacity="0.16" />
          </pattern>
          <pattern id="hatch-ore" width="0.18" height="0.18" patternUnits="userSpaceOnUse">
            <path d="M0 0.09 L0.09 0 L0.18 0.09" fill="none" stroke="#242e36" strokeWidth="0.024" opacity="0.2" />
          </pattern>
          <pattern id="hatch-desert" width="0.19" height="0.19" patternUnits="userSpaceOnUse">
            <circle cx="0.05" cy="0.05" r="0.018" fill="#6b5a36" opacity="0.22" />
            <circle cx="0.14" cy="0.13" r="0.018" fill="#6b5a36" opacity="0.22" />
          </pattern>
          {/* The chart's graticule, drawn only on the water. */}
          <pattern id="graticule" width="1" height="1" patternUnits="userSpaceOnUse">
            <path d="M0 0 H1 M0 0 V1" stroke="#7ea6b0" strokeWidth="0.008" opacity="0.5" />
          </pattern>
        </defs>

        {/* Sea */}
        <rect
          x={base.cx - base.w}
          y={base.cy - base.h}
          width={base.w * 2}
          height={base.h * 2}
          fill="var(--sea)"
        />
        <rect
          x={base.cx - base.w}
          y={base.cy - base.h}
          width={base.w * 2}
          height={base.h * 2}
          fill="url(#graticule)"
        />

        {/* Harbour tick lines run under the tiles so they read as reaching the shore. */}
        <g>
          {board.ports.map((port) => {
            const edge = board.edges[port.edge];
            const mx = (edge.x1 + edge.x2) / 2;
            const my = (edge.y1 + edge.y2) / 2;
            return (
              <line key={`pl-${port.id}`} className="board__port-line" x1={mx} y1={my} x2={port.x} y2={port.y} />
            );
          })}
        </g>

        {/* Terrain */}
        <g>
          {Object.values(board.hexes).map((hex) => {
            const robbed = game.robber === hex.id;
            const clickable = legalHexes?.has(hex.id);
            return (
              <g key={hex.id} className={robbed ? 'board__hex--robbed' : undefined}>
                <polygon className="board__hex" points={hexPoints(hex.cx, hex.cy)} fill={TERRAIN_FILL[hex.terrain]}>
                  <title>
                    {TERRAIN_INFO[hex.terrain].label}
                    {hex.number ? ` — ${hex.number}` : ''}
                  </title>
                </polygon>
                <polygon
                  points={hexPoints(hex.cx, hex.cy)}
                  fill={`url(#hatch-${hex.terrain})`}
                  pointerEvents="none"
                />
                {clickable && (
                  <>
                    <polygon
                      className="board__hit"
                      points={hexPoints(hex.cx, hex.cy)}
                      onClick={() => pick('hex', hex.id)}
                    />
                    <polygon className="board__ghost" points={hexPoints(hex.cx, hex.cy, 0.85)} />
                  </>
                )}
              </g>
            );
          })}
        </g>

        {/* Number tokens */}
        <g pointerEvents="none">
          {Object.values(board.hexes).map((hex) => {
            if (hex.number === null) return null;
            const hot = hex.number === 6 || hex.number === 8;
            const pips = pipCount(hex.number);
            return (
              <g key={`n-${hex.id}`}>
                <circle className="board__token" cx={hex.cx} cy={hex.cy} r={0.3} />
                <text
                  className={`board__token-text${hot ? ' board__token-text--hot' : ''}`}
                  x={hex.cx}
                  y={hex.cy - 0.04}
                  fontSize={hex.number >= 10 ? 0.3 : 0.34}
                >
                  {hex.number}
                </text>
                {Array.from({ length: pips }).map((_, i) => (
                  <circle
                    key={i}
                    className={hot ? 'board__pips board__pips--hot' : 'board__pips'}
                    cx={hex.cx + (i - (pips - 1) / 2) * 0.055}
                    cy={hex.cy + 0.185}
                    r={0.019}
                  />
                ))}
              </g>
            );
          })}
        </g>

        {/* Harbours */}
        <g pointerEvents="none">
          {board.ports.map((port) => {
            const specific = port.type !== 'any';
            const fill = specific ? TERRAIN_FILL[port.type as Terrain] : 'var(--parchment)';
            const label = specific ? '2:1' : '3:1';
            return (
              <g key={port.id}>
                <rect
                  className="board__port"
                  x={port.x - 0.32}
                  y={port.y - 0.19}
                  width={0.64}
                  height={0.38}
                  rx={0.09}
                  fill={fill}
                />
                <text className="board__port-text" x={port.x} y={port.y} fontSize={0.23}>
                  {label}
                </text>
              </g>
            );
          })}
        </g>

        {/* Roads */}
        <g>
          {Object.entries(game.roads).map(([edgeId, road]) => {
            const edge = board.edges[edgeId];
            if (!edge) return null;
            const owner = game.players.find((p) => p.id === road.playerId);
            // Trim each end so roads meeting at an intersection stay legible.
            const t = 0.16;
            const dx = edge.x2 - edge.x1;
            const dy = edge.y2 - edge.y1;
            const ends = {
              x1: edge.x1 + dx * t,
              y1: edge.y1 + dy * t,
              x2: edge.x2 - dx * t,
              y2: edge.y2 - dy * t,
            };
            return (
              <g key={edgeId}>
                {/* A dark casing under every road keeps all eight seat colours
                    readable against any terrain, light or dark. */}
                <line className="board__road-casing" {...ends} strokeWidth={0.21} />
                <line className="board__road" {...ends} strokeWidth={0.14} stroke={colorOf(owner?.colorIndex ?? 0)}>
                  <title>{owner?.name} — road</title>
                </line>
              </g>
            );
          })}
        </g>

        {/* Settlements and cities */}
        <g>
          {Object.values(game.buildings).map((building) => {
            const vertex = board.vertices[building.vertex];
            if (!vertex) return null;
            const owner = game.players.find((p) => p.id === building.playerId);
            const fill = colorOf(owner?.colorIndex ?? 0);
            return (
              <g key={building.vertex} transform={`translate(${vertex.x} ${vertex.y})`}>
                {building.type === 'settlement' ? (
                  <polygon className="board__piece" fill={fill} points="-0.15,0.14 -0.15,-0.03 0,-0.17 0.15,-0.03 0.15,0.14" />
                ) : (
                  <polygon
                    className="board__piece"
                    fill={fill}
                    points="-0.22,0.17 -0.22,-0.06 -0.09,-0.06 -0.09,-0.15 0.03,-0.24 0.15,-0.15 0.15,-0.06 0.22,-0.06 0.22,0.17"
                  />
                )}
                <title>
                  {owner?.name} — {building.type}
                </title>
              </g>
            );
          })}
        </g>

        {/* Robber */}
        <g pointerEvents="none">
          {(() => {
            const hex = board.hexes[game.robber];
            if (!hex) return null;
            return (
              <g transform={`translate(${hex.cx} ${hex.cy - 0.02})`}>
                <ellipse className="board__robber" cx={0} cy={0.3} rx={0.19} ry={0.07} />
                <path className="board__robber" d="M-0.14 0.3 L-0.07 -0.06 L0.07 -0.06 L0.14 0.3 Z" />
                <circle className="board__robber" cx={0} cy={-0.14} r={0.11} />
              </g>
            );
          })()}
        </g>

        {/* Legal-move affordances sit on top so they are always clickable. */}
        <g>
          {legalEdges &&
            [...legalEdges].map((edgeId) => {
              const edge = board.edges[edgeId];
              if (!edge) return null;
              const dx = edge.x2 - edge.x1;
              const dy = edge.y2 - edge.y1;
              return (
                <g key={`le-${edgeId}`}>
                  <line
                    className="board__hit"
                    x1={edge.x1}
                    y1={edge.y1}
                    x2={edge.x2}
                    y2={edge.y2}
                    strokeWidth={0.26}
                    onClick={() => pick('edge', edgeId)}
                  />
                  <line
                    className="board__ghost"
                    x1={edge.x1 + dx * 0.18}
                    y1={edge.y1 + dy * 0.18}
                    x2={edge.x2 - dx * 0.18}
                    y2={edge.y2 - dy * 0.18}
                  />
                </g>
              );
            })}

          {legalVertices &&
            [...legalVertices].map((vertexId) => {
              const v = board.vertices[vertexId];
              if (!v) return null;
              return (
                <g key={`lv-${vertexId}`}>
                  <circle className="board__hit" cx={v.x} cy={v.y} r={0.24} onClick={() => pick('vertex', vertexId)} />
                  <circle className="board__ghost" cx={v.x} cy={v.y} r={0.17} />
                </g>
              );
            })}
        </g>
      </svg>

      <div className="board__zoom">
        <button className="btn btn--sm btn--ghost" onClick={() => nudgeZoom(0.2)} aria-label="Zoom in">
          +
        </button>
        <button className="btn btn--sm btn--ghost" onClick={() => nudgeZoom(-0.2)} aria-label="Zoom out">
          −
        </button>
        <button className="btn btn--sm btn--ghost" onClick={reset} aria-label="Reset view">
          Fit
        </button>
      </div>
    </div>
  );
}
