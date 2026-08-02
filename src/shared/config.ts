import type { DevCardType, Resource, ResourceCounts, Terrain } from './types';

// ---------------------------------------------------------------------------
// Costs
// ---------------------------------------------------------------------------

export const BUILD_COSTS = {
  road: { brick: 1, lumber: 1 },
  settlement: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  city: { ore: 3, grain: 2 },
  devCard: { ore: 1, wool: 1, grain: 1 },
} as const satisfies Record<string, Partial<ResourceCounts>>;

export type Buildable = keyof typeof BUILD_COSTS;

/** Plastic in the box, per player. Identical at every player count. */
export const STARTING_PIECES = { roads: 15, settlements: 5, cities: 4 };

export const SETTLEMENT_VP = 1;
export const CITY_VP = 2;
export const LONGEST_ROAD_VP = 2;
export const LARGEST_ARMY_VP = 2;
/** You need at least this many road segments before Longest Road is awarded. */
export const MIN_LONGEST_ROAD = 5;
/** You need at least this many knights before Largest Army is awarded. */
export const MIN_LARGEST_ARMY = 3;

// ---------------------------------------------------------------------------
// Board scaling
// ---------------------------------------------------------------------------

export interface BoardConfig {
  /** Inclusive player-count range this configuration covers. */
  maxPlayers: number;
  label: string;
  /** Hexes per row, top to bottom. Sum is the total tile count. */
  rows: number[];
  terrain: Record<Terrain, number>;
  /** Multiset of dice numbers, one per non-desert tile. */
  numbers: number[];
  portCount: number;
  /** Cards of each resource in the bank. */
  bankPerResource: number;
  devCards: Record<DevCardType, number>;
  victoryPoints: number;
}

/** Expand a `{ number: count }` map into a flat array. */
function tokens(spec: Record<number, number>): number[] {
  const out: number[] = [];
  for (const [num, count] of Object.entries(spec)) {
    for (let i = 0; i < count; i++) out.push(Number(num));
  }
  return out;
}

/**
 * Three board sizes. The 19- and 30-tile boards reproduce the retail base game
 * and its 5-6 player extension exactly. The 37-tile board extends the same
 * progression: its terrain keeps the canonical 4:4:4:3:3 ratio precisely
 * (8 lumber / 8 wool / 8 grain / 6 brick / 6 ore + 1 desert = 37), which works
 * out to 4.5 producing tiles per player at 8 players — the same density a
 * 4-player game gets on the standard board.
 */
export const BOARD_CONFIGS: BoardConfig[] = [
  {
    maxPlayers: 4,
    label: 'Standard (19 tiles)',
    rows: [3, 4, 5, 4, 3],
    terrain: { lumber: 4, wool: 4, grain: 4, brick: 3, ore: 3, desert: 1 },
    numbers: tokens({ 2: 1, 3: 2, 4: 2, 5: 2, 6: 2, 8: 2, 9: 2, 10: 2, 11: 2, 12: 1 }),
    portCount: 9,
    bankPerResource: 19,
    devCards: { knight: 14, victoryPoint: 5, roadBuilding: 2, yearOfPlenty: 2, monopoly: 2 },
    victoryPoints: 10,
  },
  {
    maxPlayers: 6,
    label: 'Large (30 tiles)',
    rows: [3, 4, 5, 6, 5, 4, 3],
    terrain: { lumber: 6, wool: 6, grain: 6, brick: 5, ore: 5, desert: 2 },
    numbers: tokens({ 2: 2, 3: 3, 4: 3, 5: 3, 6: 3, 8: 3, 9: 3, 10: 3, 11: 3, 12: 2 }),
    portCount: 11,
    bankPerResource: 24,
    devCards: { knight: 20, victoryPoint: 6, roadBuilding: 3, yearOfPlenty: 3, monopoly: 3 },
    victoryPoints: 10,
  },
  {
    maxPlayers: 8,
    label: 'Huge (37 tiles)',
    rows: [4, 5, 6, 7, 6, 5, 4],
    terrain: { lumber: 8, wool: 8, grain: 8, brick: 6, ore: 6, desert: 1 },
    numbers: tokens({ 2: 2, 3: 4, 4: 4, 5: 4, 6: 4, 8: 4, 9: 4, 10: 4, 11: 4, 12: 2 }),
    portCount: 13,
    bankPerResource: 30,
    devCards: { knight: 26, victoryPoint: 8, roadBuilding: 4, yearOfPlenty: 4, monopoly: 4 },
    victoryPoints: 12,
  },
];

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;
export const DEFAULT_DISCARD_LIMIT = 7;

export function boardConfigFor(playerCount: number): BoardConfig {
  const clamped = Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, playerCount));
  return BOARD_CONFIGS.find((c) => clamped <= c.maxPlayers) ?? BOARD_CONFIGS[BOARD_CONFIGS.length - 1];
}

/**
 * The special building phase is an official 5-6 player rule: without it, the
 * wait between your turns roughly doubles and the game stalls. We turn it on by
 * default for any game above four players.
 */
export function defaultSpecialBuild(playerCount: number): boolean {
  return playerCount >= 5;
}

// ---------------------------------------------------------------------------
// Presentation constants (shared so server-side log text matches client labels)
// ---------------------------------------------------------------------------

/**
 * Eight seat colours chosen for pairwise separation, not prettiness — at a full
 * table every road on the board must be attributable at a glance. Pieces are
 * additionally drawn with a dark ink outline and distinct silhouettes, so hue is
 * never the only channel carrying the information.
 */
export const PLAYER_COLORS = [
  { name: 'Crimson', hex: '#d94436', ink: '#ffffff' },
  { name: 'Cobalt', hex: '#3a72d4', ink: '#ffffff' },
  { name: 'Saffron', hex: '#eda92b', ink: '#241903' },
  { name: 'Jade', hex: '#2ba05f', ink: '#ffffff' },
  { name: 'Violet', hex: '#9061f0', ink: '#ffffff' },
  { name: 'Rose', hex: '#ef6fa5', ink: '#2c0d1c' },
  { name: 'Chalk', hex: '#eae4d6', ink: '#20262a' },
  { name: 'Cyan', hex: '#1fb6cf', ink: '#032a30' },
];

export const TERRAIN_INFO: Record<Terrain, { label: string; produces: Resource | null }> = {
  lumber: { label: 'Forest', produces: 'lumber' },
  brick: { label: 'Hills', produces: 'brick' },
  wool: { label: 'Pasture', produces: 'wool' },
  grain: { label: 'Fields', produces: 'grain' },
  ore: { label: 'Mountains', produces: 'ore' },
  desert: { label: 'Desert', produces: null },
};

export const RESOURCE_LABEL: Record<Resource, string> = {
  brick: 'Brick',
  lumber: 'Lumber',
  wool: 'Wool',
  grain: 'Grain',
  ore: 'Ore',
};

export const DEV_CARD_LABEL: Record<DevCardType, string> = {
  knight: 'Knight',
  roadBuilding: 'Road Building',
  yearOfPlenty: 'Year of Plenty',
  monopoly: 'Monopoly',
  victoryPoint: 'Victory Point',
};

export function emptyResources(): ResourceCounts {
  return { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
}
