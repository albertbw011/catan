import type {
  EdgeId,
  GameLike,
  HexId,
  Player,
  PortType,
  Resource,
  ResourceCounts,
  VertexId,
} from './types';
import { RESOURCES } from './types';
import {
  BUILD_COSTS,
  Buildable,
  CITY_VP,
  LARGEST_ARMY_VP,
  LONGEST_ROAD_VP,
  MIN_LARGEST_ARMY,
  MIN_LONGEST_ROAD,
  SETTLEMENT_VP,
  emptyResources,
} from './config';

/**
 * Pure, side-effect-free rule queries.
 *
 * Both the server (to authorise an action) and the client (to grey out an
 * illegal button) call into this file. Running the identical predicate on both
 * sides is what keeps the UI honest: the client can never offer a move that the
 * server would reject, and the server never trusts that it didn't.
 */

// ---------------------------------------------------------------------------
// Resource helpers
// ---------------------------------------------------------------------------

export function totalCards(counts: Partial<ResourceCounts>): number {
  return RESOURCES.reduce((sum, r) => sum + (counts[r] ?? 0), 0);
}

export function canAfford(have: ResourceCounts, cost: Partial<ResourceCounts>): boolean {
  return RESOURCES.every((r) => have[r] >= (cost[r] ?? 0));
}

export function payFrom(have: ResourceCounts, cost: Partial<ResourceCounts>): void {
  for (const r of RESOURCES) have[r] -= cost[r] ?? 0;
}

export function addTo(have: ResourceCounts, gain: Partial<ResourceCounts>): void {
  for (const r of RESOURCES) have[r] += gain[r] ?? 0;
}

export function costOf(what: Buildable): Partial<ResourceCounts> {
  return BUILD_COSTS[what];
}

// ---------------------------------------------------------------------------
// Player lookup
// ---------------------------------------------------------------------------

export function playerById(state: GameLike, id: string): Player | undefined {
  return state.players.find((p) => p.id === id);
}

export function activePlayer(state: GameLike): Player | undefined {
  return state.players[state.currentPlayer];
}

/**
 * Whose input is the game waiting on? Usually the player whose turn it is, but
 * during a special build window it is whoever is at the head of the queue.
 */
export function actingPlayerId(state: GameLike): string | null {
  if (state.turnPhase === 'specialBuild') return state.specialBuildQueue[0] ?? null;
  return activePlayer(state)?.id ?? null;
}

// ---------------------------------------------------------------------------
// Placement legality
// ---------------------------------------------------------------------------

/**
 * The distance rule: a settlement needs an empty intersection whose immediate
 * neighbours are also empty. This is the single most important constraint on
 * the board and it applies identically in setup and in normal play.
 */
export function satisfiesDistanceRule(state: GameLike, vertex: VertexId): boolean {
  if (state.buildings[vertex]) return false;
  const v = state.board.vertices[vertex];
  if (!v) return false;
  return !v.adjacent.some((n) => state.buildings[n]);
}

/** Does this player have a road touching `vertex`? */
export function touchesOwnRoad(state: GameLike, playerId: string, vertex: VertexId): boolean {
  const v = state.board.vertices[vertex];
  if (!v) return false;
  return v.edges.some((e) => state.roads[e]?.playerId === playerId);
}

export function canPlaceSetupSettlement(state: GameLike, vertex: VertexId): boolean {
  return satisfiesDistanceRule(state, vertex);
}

export function legalSetupSettlements(state: GameLike): VertexId[] {
  return Object.keys(state.board.vertices).filter((v) => canPlaceSetupSettlement(state, v));
}

export function canPlaceSetupRoad(state: GameLike, edge: EdgeId): boolean {
  if (state.roads[edge]) return false;
  const e = state.board.edges[edge];
  if (!e) return false;
  // Must attach to the settlement that was just placed, not any old road.
  return state.setupLastVertex != null && e.ends.includes(state.setupLastVertex);
}

export function legalSetupRoads(state: GameLike): EdgeId[] {
  return Object.keys(state.board.edges).filter((e) => canPlaceSetupRoad(state, e));
}

/**
 * A road may extend from any of your roads or buildings, but an opponent's
 * settlement sitting on the connecting intersection blocks it.
 */
export function canBuildRoad(state: GameLike, playerId: string, edge: EdgeId): boolean {
  if (state.roads[edge]) return false;
  const e = state.board.edges[edge];
  if (!e) return false;

  return e.ends.some((end) => {
    const occupant = state.buildings[end];
    if (occupant) {
      if (occupant.playerId === playerId) return true;
      return false; // opponent's building severs the connection
    }
    return touchesOwnRoad(state, playerId, end);
  });
}

export function legalRoads(state: GameLike, playerId: string): EdgeId[] {
  return Object.keys(state.board.edges).filter((e) => canBuildRoad(state, playerId, e));
}

export function canBuildSettlement(state: GameLike, playerId: string, vertex: VertexId): boolean {
  if (!satisfiesDistanceRule(state, vertex)) return false;
  return touchesOwnRoad(state, playerId, vertex);
}

export function legalSettlements(state: GameLike, playerId: string): VertexId[] {
  return Object.keys(state.board.vertices).filter((v) => canBuildSettlement(state, playerId, v));
}

export function canBuildCity(state: GameLike, playerId: string, vertex: VertexId): boolean {
  const b = state.buildings[vertex];
  return !!b && b.playerId === playerId && b.type === 'settlement';
}

export function legalCities(state: GameLike, playerId: string): VertexId[] {
  return Object.keys(state.buildings).filter((v) => canBuildCity(state, playerId, v));
}

// ---------------------------------------------------------------------------
// Ports and trade ratios
// ---------------------------------------------------------------------------

/** Recompute which harbours a player has claimed by settling on them. */
export function portsFor(state: GameLike, playerId: string): PortType[] {
  const owned = new Set<PortType>();
  for (const port of state.board.ports) {
    if (port.vertices.some((v) => state.buildings[v]?.playerId === playerId)) {
      owned.add(port.type);
    }
  }
  return [...owned];
}

/** Cards you must give the bank to receive one card of your choice. */
export function bankTradeRatio(player: Player, give: Resource): number {
  if (player.ports.includes(give)) return 2;
  if (player.ports.includes('any')) return 3;
  return 4;
}

// ---------------------------------------------------------------------------
// Longest road
// ---------------------------------------------------------------------------

/**
 * Longest continuous road, in segments.
 *
 * This is a longest *simple path* over the player's road edges, which has no
 * shortcut — we depth-first search every route, marking edges (not vertices) as
 * used so legitimate figure-eight networks are explored correctly. An opponent's
 * settlement or city breaks the chain: you may end a path there, but not run
 * through it. Search space stays tiny because a player owns at most 15 roads.
 */
export function longestRoadLength(state: GameLike, playerId: string): number {
  const owned = Object.entries(state.roads)
    .filter(([, road]) => road.playerId === playerId)
    .map(([edgeId]) => edgeId);
  if (owned.length === 0) return 0;

  const ownedSet = new Set(owned);
  const adjacency = new Map<VertexId, EdgeId[]>();
  for (const edgeId of owned) {
    for (const end of state.board.edges[edgeId].ends) {
      const list = adjacency.get(end) ?? [];
      list.push(edgeId);
      adjacency.set(end, list);
    }
  }

  const blocked = (v: VertexId) => {
    const b = state.buildings[v];
    return !!b && b.playerId !== playerId;
  };
  const otherEnd = (edgeId: EdgeId, from: VertexId) => {
    const [a, b] = state.board.edges[edgeId].ends;
    return a === from ? b : a;
  };

  let best = 0;
  const used = new Set<EdgeId>();

  const walk = (arrivedAt: VertexId, length: number) => {
    if (length > best) best = length;
    // You may finish a road at a blocked intersection, but not continue past it.
    if (blocked(arrivedAt)) return;
    for (const next of adjacency.get(arrivedAt) ?? []) {
      if (used.has(next)) continue;
      used.add(next);
      walk(otherEnd(next, arrivedAt), length + 1);
      used.delete(next);
    }
  };

  for (const edgeId of owned) {
    if (!ownedSet.has(edgeId)) continue;
    for (const start of state.board.edges[edgeId].ends) {
      used.add(edgeId);
      walk(otherEnd(edgeId, start), 1);
      used.delete(edgeId);
    }
  }

  return best;
}

/**
 * Reassign the Longest Road card. The holder keeps it on a tie — a challenger
 * must strictly beat them, which matters when a road gets cut and re-extended.
 */
export function recomputeLongestRoad(state: GameLike): void {
  for (const player of state.players) {
    player.roadLength = longestRoadLength(state, player.id);
  }

  const current = state.longestRoad.playerId;
  const currentLength = current ? (playerById(state, current)?.roadLength ?? 0) : 0;

  let leader: string | null = null;
  let leaderLength = 0;
  for (const player of state.players) {
    if (player.roadLength > leaderLength) {
      leaderLength = player.roadLength;
      leader = player.id;
    } else if (player.roadLength === leaderLength) {
      leader = leader === null ? player.id : leader;
    }
  }

  if (leaderLength < MIN_LONGEST_ROAD) {
    state.longestRoad = { playerId: null, length: 0 };
    return;
  }

  // Holder retains the card unless someone strictly exceeds them.
  if (current && currentLength >= MIN_LONGEST_ROAD && currentLength >= leaderLength) {
    state.longestRoad = { playerId: current, length: currentLength };
    return;
  }

  // A tie between two challengers with no incumbent leaves the card unclaimed.
  const tied = state.players.filter((p) => p.roadLength === leaderLength);
  if (!current && tied.length > 1) {
    state.longestRoad = { playerId: null, length: 0 };
    return;
  }

  state.longestRoad = { playerId: leader, length: leaderLength };
}

export function recomputeLargestArmy(state: GameLike): void {
  const current = state.largestArmy.playerId;
  const currentSize = current ? (playerById(state, current)?.knightsPlayed ?? 0) : 0;

  let leader: string | null = current;
  let leaderSize = currentSize;

  for (const player of state.players) {
    if (player.knightsPlayed >= MIN_LARGEST_ARMY && player.knightsPlayed > leaderSize) {
      leaderSize = player.knightsPlayed;
      leader = player.id;
    }
  }

  state.largestArmy =
    leader && leaderSize >= MIN_LARGEST_ARMY ? { playerId: leader, size: leaderSize } : { playerId: null, size: 0 };
}

// ---------------------------------------------------------------------------
// Victory points
// ---------------------------------------------------------------------------

/** Points anyone at the table can count by looking at the board. */
export function publicVictoryPoints(state: GameLike, playerId: string): number {
  let vp = 0;
  for (const building of Object.values(state.buildings)) {
    if (building.playerId !== playerId) continue;
    vp += building.type === 'city' ? CITY_VP : SETTLEMENT_VP;
  }
  if (state.longestRoad.playerId === playerId) vp += LONGEST_ROAD_VP;
  if (state.largestArmy.playerId === playerId) vp += LARGEST_ARMY_VP;
  return vp;
}

/** Public points plus the victory-point cards still hidden in hand. */
export function totalVictoryPoints(state: GameLike, playerId: string): number {
  const player = playerById(state, playerId);
  if (!player) return 0;
  const hidden = player.devCards.filter((c) => c.type === 'victoryPoint').length;
  return publicVictoryPoints(state, playerId) + hidden;
}

// ---------------------------------------------------------------------------
// Production
// ---------------------------------------------------------------------------

export interface ProductionResult {
  /** playerId -> resources gained. */
  gains: Record<string, ResourceCounts>;
  /** Resources the bank ran short on, so nobody received them. */
  shortfalls: Resource[];
}

/**
 * Work out who collects what for a dice roll.
 *
 * Implements the official bank-shortage rule: if the bank cannot pay everyone
 * owed a given resource, nobody receives that resource at all — unless exactly
 * one player is owed it, in which case they take whatever is left.
 */
export function computeProduction(state: GameLike, roll: number): ProductionResult {
  const gains: Record<string, ResourceCounts> = {};
  const demand: Record<Resource, Record<string, number>> = {
    brick: {},
    lumber: {},
    wool: {},
    grain: {},
    ore: {},
  };

  for (const hex of Object.values(state.board.hexes)) {
    if (hex.number !== roll) continue;
    if (hex.id === state.robber) continue;
    if (hex.terrain === 'desert') continue;
    const resource = hex.terrain as Resource;

    for (const vertexId of hex.vertices) {
      const building = state.buildings[vertexId];
      if (!building) continue;
      const amount = building.type === 'city' ? 2 : 1;
      demand[resource][building.playerId] = (demand[resource][building.playerId] ?? 0) + amount;
    }
  }

  const shortfalls: Resource[] = [];

  for (const resource of RESOURCES) {
    const claims = demand[resource];
    const claimants = Object.keys(claims);
    if (claimants.length === 0) continue;

    const wanted = claimants.reduce((sum, id) => sum + claims[id], 0);
    const available = state.bank[resource];

    if (wanted <= available) {
      for (const id of claimants) {
        gains[id] ??= emptyResources();
        gains[id][resource] += claims[id];
      }
    } else if (claimants.length === 1) {
      // Sole claimant takes the remainder of the bank.
      const id = claimants[0];
      gains[id] ??= emptyResources();
      gains[id][resource] += available;
      if (available < claims[id]) shortfalls.push(resource);
    } else {
      shortfalls.push(resource);
    }
  }

  return { gains, shortfalls };
}

// ---------------------------------------------------------------------------
// Robber
// ---------------------------------------------------------------------------

/** Opponents with a building on `hex` who actually hold a card to steal. */
export function stealTargets(state: GameLike, hex: HexId, thiefId: string): string[] {
  const targets = new Set<string>();
  const h = state.board.hexes[hex];
  if (!h) return [];
  for (const vertexId of h.vertices) {
    const building = state.buildings[vertexId];
    if (!building || building.playerId === thiefId) continue;
    const owner = playerById(state, building.playerId);
    if (owner && totalCards(owner.resources) > 0) targets.add(owner.id);
  }
  return [...targets];
}

export function discardCountFor(player: Player, limit: number): number {
  const held = totalCards(player.resources);
  return held > limit ? Math.floor(held / 2) : 0;
}

// ---------------------------------------------------------------------------
// Affordability summary (drives the client's build bar)
// ---------------------------------------------------------------------------

export interface BuildAvailability {
  affordable: boolean;
  hasPieces: boolean;
  hasSpot: boolean;
  /** All three conditions met, and the turn phase allows building. */
  allowed: boolean;
}

export function buildAvailability(
  state: GameLike,
  playerId: string,
  what: Buildable,
): BuildAvailability {
  const player = playerById(state, playerId);
  if (!player) {
    return { affordable: false, hasPieces: false, hasSpot: false, allowed: false };
  }

  const phaseAllows =
    (state.turnPhase === 'main' && actingPlayerId(state) === playerId) ||
    (state.turnPhase === 'specialBuild' && state.specialBuildQueue[0] === playerId);

  const affordable = canAfford(player.resources, costOf(what));

  switch (what) {
    case 'road': {
      const hasPieces = player.pieces.roads > 0;
      const hasSpot = legalRoads(state, playerId).length > 0;
      return { affordable, hasPieces, hasSpot, allowed: phaseAllows && affordable && hasPieces && hasSpot };
    }
    case 'settlement': {
      const hasPieces = player.pieces.settlements > 0;
      const hasSpot = legalSettlements(state, playerId).length > 0;
      return { affordable, hasPieces, hasSpot, allowed: phaseAllows && affordable && hasPieces && hasSpot };
    }
    case 'city': {
      const hasPieces = player.pieces.cities > 0;
      const hasSpot = legalCities(state, playerId).length > 0;
      return { affordable, hasPieces, hasSpot, allowed: phaseAllows && affordable && hasPieces && hasSpot };
    }
    case 'devCard': {
      const hasPieces = state.devDeck.length > 0;
      return { affordable, hasPieces, hasSpot: hasPieces, allowed: phaseAllows && affordable && hasPieces };
    }
  }
}
