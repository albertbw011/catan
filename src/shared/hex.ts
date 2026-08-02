import type { Axial, VertexId, EdgeId, HexId } from './types';

/**
 * Pointy-top hex geometry on an exact integer lattice.
 *
 * The whole board is expressed in "lattice units" where
 *   x_real = X * (sqrt(3) / 2)
 *   y_real = Y * (1 / 2)
 *
 * In those units a hex at axial (q, r) has its centre at the integer point
 * (2q + r, 3r), and its six corners sit at integer offsets from that centre.
 * Because every vertex is an exact integer pair, the corner shared by three
 * different hexes produces byte-identical ids no matter which hex computes it —
 * no epsilon comparison, no float drift, no dedup bugs.
 */

export const SQRT3 = Math.sqrt(3);

/** Corner offsets in lattice units, clockwise from east-north-east (screen y-down). */
export const CORNER_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, -1],
  [1, 1],
  [0, 2],
  [-1, 1],
  [-1, -1],
  [0, -2],
];

/** The six axial neighbour directions. */
export const HEX_DIRECTIONS: ReadonlyArray<Axial> = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

/** Lattice coordinates of a hex centre. */
export function hexCentreLattice(q: number, r: number): [number, number] {
  return [2 * q + r, 3 * r];
}

/** Lattice coordinates of the six corners of a hex, clockwise. */
export function hexCornersLattice(q: number, r: number): Array<[number, number]> {
  const [cx, cy] = hexCentreLattice(q, r);
  return CORNER_OFFSETS.map(([dx, dy]) => [cx + dx, cy + dy] as [number, number]);
}

/** Convert lattice coordinates to render-space units (1 hex circumradius = 1). */
export function latticeToPoint(X: number, Y: number): { x: number; y: number } {
  return { x: (X * SQRT3) / 2, y: Y / 2 };
}

export function hexId(q: number, r: number): HexId {
  return `${q},${r}`;
}

export function parseHexId(id: HexId): Axial {
  const [q, r] = id.split(',').map(Number);
  return { q, r };
}

export function vertexId(X: number, Y: number): VertexId {
  return `${X},${Y}`;
}

/**
 * Edge ids are the two endpoint ids in a canonical (sorted) order, so the edge
 * between A and B is the same string whichever hex or direction discovers it.
 */
export function edgeId(a: VertexId, b: VertexId): EdgeId {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function edgeEnds(id: EdgeId): [VertexId, VertexId] {
  const [a, b] = id.split('|');
  return [a, b];
}

/** Cube distance between two axial coordinates. */
export function hexDistance(a: Axial, b: Axial): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}
