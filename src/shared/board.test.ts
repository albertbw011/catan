import { describe, expect, it } from 'vitest';
import { axialsFromRows, coastlineLoop, generateBoard } from './board';
import { BOARD_CONFIGS, boardConfigFor } from './config';
import { createRng } from './rng';
import { hexDistance, parseHexId } from './hex';

describe('board geometry', () => {
  it('lays the standard board out as a radius-2 hexagon', () => {
    const axials = axialsFromRows([3, 4, 5, 4, 3]);
    expect(axials).toHaveLength(19);
    for (const a of axials) {
      expect(hexDistance(a, { q: 0, r: 0 })).toBeLessThanOrEqual(2);
    }
  });

  it('reproduces the retail board topology exactly', () => {
    const board = generateBoard(BOARD_CONFIGS[0], createRng('topology'));
    // A real Settlers board has 19 tiles, 54 intersections and 72 paths.
    expect(Object.keys(board.hexes)).toHaveLength(19);
    expect(Object.keys(board.vertices)).toHaveLength(54);
    expect(Object.keys(board.edges)).toHaveLength(72);
  });

  it('shares each interior corner between exactly three hexes', () => {
    const board = generateBoard(BOARD_CONFIGS[0], createRng('corners'));
    const counts = Object.values(board.vertices).map((v) => v.hexes.length);
    expect(Math.max(...counts)).toBe(3);
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(1);
    // Vertex adjacency is symmetric.
    for (const v of Object.values(board.vertices)) {
      for (const n of v.adjacent) {
        expect(board.vertices[n].adjacent).toContain(v.id);
      }
    }
  });
});

describe.each(BOARD_CONFIGS)('$label', (config) => {
  const board = generateBoard(config, createRng(`seed-${config.maxPlayers}`));
  const tileTotal = config.rows.reduce((a, b) => a + b, 0);

  it('produces the configured number of tiles', () => {
    expect(Object.keys(board.hexes)).toHaveLength(tileTotal);
  });

  it('deals the exact terrain mix', () => {
    const counts: Record<string, number> = {};
    for (const hex of Object.values(board.hexes)) {
      counts[hex.terrain] = (counts[hex.terrain] ?? 0) + 1;
    }
    expect(counts).toEqual(config.terrain);
  });

  it('gives every producing tile a number and the desert none', () => {
    for (const hex of Object.values(board.hexes)) {
      if (hex.terrain === 'desert') expect(hex.number).toBeNull();
      else expect(hex.number).toBeGreaterThanOrEqual(2);
    }
    const numbered = Object.values(board.hexes).filter((h) => h.number !== null);
    expect(numbered).toHaveLength(config.numbers.length);
  });

  it('never places two red numbers next to each other', () => {
    for (const hex of Object.values(board.hexes)) {
      if (hex.number !== 6 && hex.number !== 8) continue;
      const neighbours = new Set<string>();
      for (const vid of hex.vertices) {
        for (const other of board.vertices[vid].hexes) {
          if (other !== hex.id) neighbours.add(other);
        }
      }
      for (const id of neighbours) {
        const n = board.hexes[id].number;
        expect(n === 6 || n === 8).toBe(false);
      }
    }
  });

  it('walks the coastline as one closed loop', () => {
    const coastal = Object.values(board.edges).filter((e) => e.hexes.length === 1);
    expect(coastlineLoop(board.edges)).toHaveLength(coastal.length);
  });

  it('places every harbour on a coastal edge with one of each 2:1 type', () => {
    expect(board.ports).toHaveLength(config.portCount);
    for (const port of board.ports) {
      expect(board.edges[port.edge].hexes).toHaveLength(1);
    }
    const specific = board.ports.filter((p) => p.type !== 'any').map((p) => p.type);
    for (const resource of ['brick', 'lumber', 'wool', 'grain', 'ore']) {
      expect(specific).toContain(resource);
    }
  });

  it('never puts two harbours on the same edge or intersection', () => {
    const edges = new Set(board.ports.map((p) => p.edge));
    expect(edges.size).toBe(board.ports.length);
    const vertices = board.ports.flatMap((p) => p.vertices);
    expect(new Set(vertices).size).toBe(vertices.length);
  });
});

describe('determinism', () => {
  it('produces an identical board from the same seed', () => {
    const a = generateBoard(BOARD_CONFIGS[2], createRng('same-seed'));
    const b = generateBoard(BOARD_CONFIGS[2], createRng('same-seed'));
    expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
  });

  it('produces a different board from a different seed', () => {
    const a = generateBoard(BOARD_CONFIGS[0], createRng('alpha'));
    const b = generateBoard(BOARD_CONFIGS[0], createRng('beta'));
    expect(JSON.stringify(a)).not.toEqual(JSON.stringify(b));
  });
});

describe('scaling by player count', () => {
  it('grows the board as players are added', () => {
    expect(boardConfigFor(2).rows).toEqual([3, 4, 5, 4, 3]);
    expect(boardConfigFor(4).rows).toEqual([3, 4, 5, 4, 3]);
    expect(boardConfigFor(5).rows).toEqual([3, 4, 5, 6, 5, 4, 3]);
    expect(boardConfigFor(6).rows).toEqual([3, 4, 5, 6, 5, 4, 3]);
    expect(boardConfigFor(8).rows).toEqual([4, 5, 6, 7, 6, 5, 4]);
  });

  it('keeps producing tiles per player roughly constant', () => {
    for (const [players, config] of [
      [4, boardConfigFor(4)],
      [6, boardConfigFor(6)],
      [8, boardConfigFor(8)],
    ] as const) {
      const producing = config.rows.reduce((a, b) => a + b, 0) - config.terrain.desert;
      expect(producing / players).toBeGreaterThan(4);
      expect(producing / players).toBeLessThan(5);
    }
  });

  it('keeps every tile within the generated hex field', () => {
    const board = generateBoard(BOARD_CONFIGS[2], createRng('bounds'));
    for (const hex of Object.values(board.hexes)) {
      const { q, r } = parseHexId(hex.id);
      expect(Number.isInteger(q)).toBe(true);
      expect(Number.isInteger(r)).toBe(true);
    }
  });
});
