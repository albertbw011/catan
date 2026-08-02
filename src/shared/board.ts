import type { Board, Edge, Hex, HexId, Port, PortType, Terrain, Vertex, VertexId } from './types';
import { RESOURCES } from './types';
import type { BoardConfig } from './config';
import type { Rng } from './rng';
import {
  CORNER_OFFSETS,
  edgeId,
  hexCentreLattice,
  hexCornersLattice,
  hexId,
  latticeToPoint,
  vertexId,
} from './hex';

/** Numbers that must never touch, per the standard setup rules. */
const HOT_NUMBERS = new Set([6, 8]);

/**
 * Turn a list of row lengths into axial coordinates.
 *
 * Each row sits at a fixed `r`, and `q` is chosen so the row is centred
 * horizontally. When a row's parity makes exact centring impossible the whole
 * row shifts by half a hex — which is what a real board does too — and since
 * `Math.round` biases every half-value the same direction, all rows stay in
 * consistent alignment with each other.
 */
export function axialsFromRows(rows: number[]): Array<{ q: number; r: number }> {
  const midRow = Math.floor(rows.length / 2);
  const out: Array<{ q: number; r: number }> = [];
  rows.forEach((length, index) => {
    const r = index - midRow;
    const qStart = Math.round(-(r + length - 1) / 2);
    for (let i = 0; i < length; i++) out.push({ q: qStart + i, r });
  });
  return out;
}

interface Topology {
  hexes: Record<HexId, Hex>;
  vertices: Record<VertexId, Vertex>;
  edges: Record<string, Edge>;
}

/**
 * Derive every vertex and edge from the hex list.
 *
 * A corner is discovered up to three times (once per touching hex) and an edge
 * up to twice, but because ids come from the exact integer lattice, repeats
 * collapse onto the same key automatically.
 */
function buildTopology(axials: Array<{ q: number; r: number }>): Topology {
  const hexes: Record<HexId, Hex> = {};
  const vertices: Record<VertexId, Vertex> = {};
  const edges: Record<string, Edge> = {};

  for (const { q, r } of axials) {
    const id = hexId(q, r);
    const corners = hexCornersLattice(q, r);
    const cornerIds = corners.map(([X, Y]) => vertexId(X, Y));
    const [lx, ly] = hexCentreLattice(q, r);
    const centre = latticeToPoint(lx, ly);

    const hexEdgeIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const a = cornerIds[i];
      const b = cornerIds[(i + 1) % 6];
      hexEdgeIds.push(edgeId(a, b));
    }

    hexes[id] = {
      id,
      q,
      r,
      terrain: 'desert',
      number: null,
      vertices: cornerIds,
      edges: hexEdgeIds,
      cx: centre.x,
      cy: centre.y,
    };

    // Register corners.
    corners.forEach(([X, Y], i) => {
      const vid = cornerIds[i];
      if (!vertices[vid]) {
        const p = latticeToPoint(X, Y);
        vertices[vid] = { id: vid, hexes: [], adjacent: [], edges: [], x: p.x, y: p.y };
      }
      vertices[vid].hexes.push(id);
    });

    // Register edges.
    for (let i = 0; i < 6; i++) {
      const eid = hexEdgeIds[i];
      const a = cornerIds[i];
      const b = cornerIds[(i + 1) % 6];
      if (!edges[eid]) {
        const va = vertices[a] ?? { x: 0, y: 0 };
        const vb = vertices[b] ?? { x: 0, y: 0 };
        edges[eid] = {
          id: eid,
          ends: [a, b],
          hexes: [],
          x1: va.x,
          y1: va.y,
          x2: vb.x,
          y2: vb.y,
        };
      }
      edges[eid].hexes.push(id);
    }
  }

  // Second pass: wire vertex adjacency from the edges we now know about.
  for (const edge of Object.values(edges)) {
    const [a, b] = edge.ends;
    vertices[a].edges.push(edge.id);
    vertices[b].edges.push(edge.id);
    vertices[a].adjacent.push(b);
    vertices[b].adjacent.push(a);
  }

  return { hexes, vertices, edges };
}

/** Hexes sharing at least one vertex with `hex` (i.e. the six neighbours present on the board). */
function neighbourHexIds(hex: Hex, vertices: Record<VertexId, Vertex>): HexId[] {
  const found = new Set<HexId>();
  for (const vid of hex.vertices) {
    for (const other of vertices[vid].hexes) {
      if (other !== hex.id) found.add(other);
    }
  }
  return [...found];
}

/**
 * Deal dice tokens to the producing tiles such that no two red numbers (6 and 8)
 * are adjacent. Reshuffling is overwhelmingly likely to succeed within a few
 * tries; the swap-repair loop below is a guaranteed-termination backstop so
 * board generation can never hang.
 */
function assignNumbers(
  hexes: Record<HexId, Hex>,
  vertices: Record<VertexId, Vertex>,
  numbers: number[],
  rng: Rng,
): void {
  const producing = Object.values(hexes).filter((h) => h.terrain !== 'desert');
  const neighbours = new Map<HexId, HexId[]>();
  for (const hex of producing) neighbours.set(hex.id, neighbourHexIds(hex, vertices));

  const violations = () => {
    const bad: HexId[] = [];
    for (const hex of producing) {
      if (!HOT_NUMBERS.has(hex.number!)) continue;
      const clash = neighbours
        .get(hex.id)!
        .some((n) => hexes[n]?.number != null && HOT_NUMBERS.has(hexes[n].number!));
      if (clash) bad.push(hex.id);
    }
    return bad;
  };

  for (let attempt = 0; attempt < 200; attempt++) {
    const deck = rng.shuffle(numbers);
    producing.forEach((hex, i) => {
      hex.number = deck[i];
    });
    if (violations().length === 0) return;
  }

  // Backstop: swap each offending tile with a cool tile that has no hot neighbours.
  for (let guard = 0; guard < 1000; guard++) {
    const bad = violations();
    if (bad.length === 0) return;
    const hot = hexes[bad[0]];
    const candidate = rng
      .shuffle(producing)
      .find(
        (h) =>
          !HOT_NUMBERS.has(h.number!) &&
          !neighbours.get(h.id)!.some((n) => hexes[n]?.number != null && HOT_NUMBERS.has(hexes[n].number!)),
      );
    if (!candidate) return;
    const tmp = hot.number;
    hot.number = candidate.number;
    candidate.number = tmp;
  }
}

/**
 * Order the coastline into a single cycle.
 *
 * Every coastal edge touches exactly one land hex, and every coastal vertex
 * touches exactly two coastal edges, so the coastline forms a simple loop that
 * we can walk edge to edge. Having it in order is what lets us space harbours
 * evenly instead of clustering them randomly.
 */
export function coastlineLoop(edges: Record<string, Edge>): string[] {
  const coastal = Object.values(edges).filter((e) => e.hexes.length === 1);
  if (coastal.length === 0) return [];

  const byVertex = new Map<VertexId, string[]>();
  for (const edge of coastal) {
    for (const end of edge.ends) {
      const list = byVertex.get(end) ?? [];
      list.push(edge.id);
      byVertex.set(end, list);
    }
  }

  const start = coastal[0];
  const order = [start.id];
  const seen = new Set([start.id]);
  let cursor = start.ends[1];

  while (order.length < coastal.length) {
    const next = (byVertex.get(cursor) ?? []).find((id) => !seen.has(id));
    if (!next) break;
    seen.add(next);
    order.push(next);
    const [a, b] = edges[next].ends;
    cursor = a === cursor ? b : a;
  }

  return order;
}

/**
 * Space harbours evenly around the coastline. Specific (2:1) and generic (3:1)
 * harbours keep the retail 5:4 proportion at every board size, so 2:1 ports
 * stay just as scarce and contested on a 37-tile board as on a 19-tile one.
 */
function placePorts(
  hexes: Record<HexId, Hex>,
  edges: Record<string, Edge>,
  count: number,
  rng: Rng,
): Port[] {
  const loop = coastlineLoop(edges);
  if (loop.length === 0) return [];

  const specificCount = Math.min(count, Math.round((count * 5) / 9));
  const types: PortType[] = [];
  // One of each resource first, then keep cycling a fresh shuffle for any extras.
  let pool = rng.shuffle(RESOURCES);
  for (let i = 0; i < specificCount; i++) {
    if (i > 0 && i % RESOURCES.length === 0) pool = rng.shuffle(RESOURCES);
    types.push(pool[i % RESOURCES.length]);
  }
  while (types.length < count) types.push('any');

  const shuffledTypes = rng.shuffle(types);
  const offset = rng.int(loop.length);
  const ports: Port[] = [];

  for (let i = 0; i < count; i++) {
    const index = (offset + Math.round((i * loop.length) / count)) % loop.length;
    const edge = edges[loop[index]];
    const hex = hexes[edge.hexes[0]];

    const mx = (edge.x1 + edge.x2) / 2;
    const my = (edge.y1 + edge.y2) / 2;
    // Push the marker away from the land hex so it floats on the water.
    const dx = mx - hex.cx;
    const dy = my - hex.cy;
    const len = Math.hypot(dx, dy) || 1;

    ports.push({
      id: `port-${i}`,
      type: shuffledTypes[i],
      edge: edge.id,
      vertices: [...edge.ends],
      x: mx + (dx / len) * 0.5,
      y: my + (dy / len) * 0.5,
      angle: (Math.atan2(dy, dx) * 180) / Math.PI,
    });
  }

  return ports;
}

export function generateBoard(config: BoardConfig, rng: Rng): Board {
  const axials = axialsFromRows(config.rows);
  const { hexes, vertices, edges } = buildTopology(axials);

  // Deal terrain.
  const terrainDeck: Terrain[] = [];
  for (const [terrain, count] of Object.entries(config.terrain) as Array<[Terrain, number]>) {
    for (let i = 0; i < count; i++) terrainDeck.push(terrain);
  }
  const dealt = rng.shuffle(terrainDeck);
  const hexList = Object.values(hexes);
  hexList.forEach((hex, i) => {
    hex.terrain = dealt[i] ?? 'desert';
  });

  assignNumbers(hexes, vertices, config.numbers, rng);

  const ports = placePorts(hexes, edges, config.portCount, rng);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const v of Object.values(vertices)) {
    minX = Math.min(minX, v.x);
    minY = Math.min(minY, v.y);
    maxX = Math.max(maxX, v.x);
    maxY = Math.max(maxY, v.y);
  }
  // Leave room for harbour markers sitting outside the coastline.
  const pad = 1.1;

  return {
    hexes,
    vertices,
    edges,
    ports,
    rows: config.rows,
    bounds: { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
  };
}

/** Every corner offset index, exported for renderers that draw hex outlines. */
export const HEX_POLYGON = CORNER_OFFSETS.map(([dx, dy]) => latticeToPoint(dx, dy));
