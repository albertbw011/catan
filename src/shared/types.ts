/**
 * Core domain types shared by the server (authoritative) and the client (view).
 *
 * Everything here is plain data — structurally cloneable and JSON-serialisable —
 * so the exact same objects travel over Socket.IO without any custom codec.
 */

export const RESOURCES = ['brick', 'lumber', 'wool', 'grain', 'ore'] as const;
export type Resource = (typeof RESOURCES)[number];

/** A desert produces nothing; every other terrain maps 1:1 onto a resource. */
export type Terrain = Resource | 'desert';

export type ResourceCounts = Record<Resource, number>;

export const DEV_CARD_TYPES = [
  'knight',
  'roadBuilding',
  'yearOfPlenty',
  'monopoly',
  'victoryPoint',
] as const;
export type DevCardType = (typeof DEV_CARD_TYPES)[number];

export type PortType = Resource | 'any';

// ---------------------------------------------------------------------------
// Board geometry
// ---------------------------------------------------------------------------

/** Axial hex coordinate (pointy-top layout). */
export interface Axial {
  q: number;
  r: number;
}

/**
 * Vertex / edge ids are derived deterministically from integer lattice
 * coordinates, so both sides of the wire agree on them without negotiation.
 * Format: vertex `"x,y"`, edge `"x1,y1|x2,y2"` (endpoints in sorted order).
 */
export type VertexId = string;
export type EdgeId = string;
export type HexId = string;

export interface Hex {
  id: HexId;
  q: number;
  r: number;
  terrain: Terrain;
  /** Dice number 2-12 (never 7). `null` on the desert. */
  number: number | null;
  /** Corner vertices, in clockwise order starting from the east-north-east corner. */
  vertices: VertexId[];
  edges: EdgeId[];
  /** Pixel-ish centre in board units (1 hex = radius 1). Used directly by the SVG renderer. */
  cx: number;
  cy: number;
}

export interface Vertex {
  id: VertexId;
  /** Hexes touching this corner (1-3; fewer than 3 means it is on the coast). */
  hexes: HexId[];
  /** Vertices exactly one road-edge away. */
  adjacent: VertexId[];
  edges: EdgeId[];
  x: number;
  y: number;
}

export interface Edge {
  id: EdgeId;
  ends: [VertexId, VertexId];
  /** Hexes flanking this edge (1-2; exactly 1 means it is a coastline edge). */
  hexes: HexId[];
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Port {
  id: string;
  type: PortType;
  /** The coastal edge the harbour sits on. */
  edge: EdgeId;
  /** The two vertices that can claim this port's trade ratio. */
  vertices: VertexId[];
  /** Where to draw the harbour marker (just outside the coast). */
  x: number;
  y: number;
  /** Rotation in degrees so the marker points at the shore. */
  angle: number;
}

export interface Board {
  hexes: Record<HexId, Hex>;
  vertices: Record<VertexId, Vertex>;
  edges: Record<EdgeId, Edge>;
  ports: Port[];
  /** Row lengths that generated this board, e.g. [3,4,5,4,3]. */
  rows: number[];
  /** Bounding box in board units, for the SVG viewBox. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

export interface Building {
  type: 'settlement' | 'city';
  playerId: string;
  vertex: VertexId;
}

export interface Road {
  playerId: string;
  edge: EdgeId;
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

export interface DevCard {
  id: string;
  type: DevCardType;
  /** Turn number the card was bought on — it cannot be played the same turn. */
  boughtOnTurn: number;
  played: boolean;
}

export interface Player {
  id: string;
  name: string;
  /** Index into PLAYER_COLORS. */
  colorIndex: number;
  seat: number;
  connected: boolean;
  isHost: boolean;
  resources: ResourceCounts;
  devCards: DevCard[];
  /** Knights moved to the army (face up). */
  knightsPlayed: number;
  /** Remaining plastic — 15 roads, 5 settlements, 4 cities. */
  pieces: { roads: number; settlements: number; cities: number };
  /** Longest contiguous road segment, recomputed after every road build. */
  roadLength: number;
  /** Ratios this player has unlocked via ports, e.g. { any: 3, ore: 2 }. */
  ports: PortType[];
}

// ---------------------------------------------------------------------------
// Game phases
// ---------------------------------------------------------------------------

export type GamePhase = 'lobby' | 'setup' | 'playing' | 'finished';

/**
 * What the game is waiting for right now. Exactly one of these is true at a
 * time and it fully determines which actions the server will accept.
 */
export type TurnPhase =
  /** Setup: current player must place a settlement. */
  | 'setupSettlement'
  /** Setup: current player must place a road touching the settlement just placed. */
  | 'setupRoad'
  /** Main: current player must roll (or play a knight before rolling). */
  | 'roll'
  /** Main: current player may build, trade, play cards, then end turn. */
  | 'main'
  /** A 7 was rolled — waiting on players over the hand limit to discard. */
  | 'discard'
  /** Robber must be moved (after a 7 or a knight). */
  | 'moveRobber'
  /** Robber placed, waiting for the mover to pick a victim. */
  | 'steal'
  /** 5+ player games: non-active players get a build window between turns. */
  | 'specialBuild';

export interface TradeOffer {
  id: string;
  from: string;
  /** Resources the offering player gives away. */
  give: Partial<ResourceCounts>;
  /** Resources the offering player wants back. */
  want: Partial<ResourceCounts>;
  /** Player ids who have accepted so far. */
  acceptedBy: string[];
  /** Player ids who have explicitly declined. */
  declinedBy: string[];
}

export interface LogEntry {
  id: number;
  /** Structured so the client can render icons rather than parse prose. */
  type: string;
  playerId?: string;
  text: string;
  at: number;
  meta?: Record<string, unknown>;
}

export interface GameSettings {
  victoryPoints: number;
  /** Hand size above which a 7 forces a discard. */
  discardLimit: number;
  /** Give non-active players a build window between turns (official 5-6p rule). */
  specialBuildPhase: boolean;
  /** Seconds before a special-build window auto-passes. 0 disables the timer. */
  specialBuildSeconds: number;
  /** Seed for deterministic board generation; also makes tests reproducible. */
  seed: string;
}

export interface GameState {
  id: string;
  phase: GamePhase;
  settings: GameSettings;
  board: Board;
  /**
   * Identifies this particular generated board. The board is immutable, so it
   * is sent to a client once and cached; this id is how both ends agree on
   * whether the cached copy is still the right one (a rematch makes a new one).
   */
  boardId: string;
  players: Player[];
  /** Seat index of the player whose turn it is. */
  currentPlayer: number;
  turnPhase: TurnPhase;
  turn: number;
  dice: [number, number] | null;
  buildings: Record<VertexId, Building>;
  roads: Record<EdgeId, Road>;
  robber: HexId;
  bank: ResourceCounts;
  /** Face-down dev card deck (redacted to a count for clients). */
  devDeck: DevCardType[];
  /** True once the current player has bought or played a card this turn. */
  playedDevCardThisTurn: boolean;
  /** Free roads still owed by an active Road Building card. */
  freeRoads: number;
  longestRoad: { playerId: string | null; length: number };
  largestArmy: { playerId: string | null; size: number };
  /** Player ids who still owe a discard. */
  pendingDiscards: string[];
  /** Candidate victims after the robber lands, for the 'steal' phase. */
  stealCandidates: string[];
  /** Where to return once the robber is resolved — 'roll' if a knight preceded the roll. */
  robberReturnPhase: 'roll' | 'main';
  trade: TradeOffer | null;
  /** Seat order for the special build phase, consumed front to back. */
  specialBuildQueue: string[];
  specialBuildDeadline: number | null;
  /** Direction of the setup snake: +1 out, -1 back. */
  setupDirection: 1 | -1;
  /** The settlement just placed in setup; the following road must touch it. */
  setupLastVertex: VertexId | null;
  log: LogEntry[];
  winner: string | null;
  /**
   * True when the host stopped the game before anyone reached the target.
   * The result is standings rather than a win, so `winner` stays null.
   */
  endedEarly: boolean;
  /** Monotonic counter; the client drops any state older than what it has. */
  version: number;
}

/**
 * The shape the pure rule functions actually need.
 *
 * Both the authoritative `GameState` and the per-player `GameView` satisfy it,
 * which is what lets the client run the exact same legality checks the server
 * runs — over a state where the deck is only a count and opponents' hands have
 * been stripped. Widening `devDeck` to `{ length }` is the whole trick: the
 * rules only ever ask whether the deck is empty, never what is in it.
 */
export type GameLike = Omit<GameState, 'devDeck'> & {
  devDeck: { length: number };
};
