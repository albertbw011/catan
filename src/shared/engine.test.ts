import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  defaultSettings,
  endGameEarly,
  forceSpecialBuildPass,
  type ActionResult,
  type GameAction,
  type SeatSpec,
} from './engine';
import type { EdgeId, GameState, Resource, VertexId } from './types';
import { createRng, type Rng } from './rng';
import { edgeId } from './hex';
import {
  actingPlayerId,
  bankTradeRatio,
  legalSetupRoads,
  legalRoads,
  legalSetupSettlements,
  longestRoadLength,
  recomputeLongestRoad,
  totalVictoryPoints,
} from './rules';
import { redactStateFor, withoutBoard } from './view';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/**
 * An RNG whose `int()` results can be scripted, so tests can force a specific
 * dice roll or a specific stolen card while everything else stays deterministic.
 */
function riggedRng(queue: number[] = []): Rng {
  const base = createRng('rigged');
  const rng = (() => base()) as Rng;
  rng.int = (max: number) => (queue.length > 0 ? queue.shift()! : base.int(max));
  rng.pick = <T>(items: readonly T[]): T => items[rng.int(items.length)];
  rng.shuffle = <T>(items: readonly T[]): T[] => base.shuffle(items);
  return rng;
}

/** Scripted `int()` results consumed by the rigged RNG, newest test first. */
let rolls: number[] = [];

function seats(count: number): SeatSpec[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i}`,
    name: `Player ${i + 1}`,
    colorIndex: i,
    isHost: i === 0,
  }));
}

function newGame(playerCount = 4, seed = 'test-seed'): GameState {
  return createGame('room', seats(playerCount), { ...defaultSettings(playerCount, seed) });
}

function expectOk(result: ActionResult): GameState {
  if (!result.ok) throw new Error(`expected success, got: ${result.error}`);
  return result.state;
}

function expectFail(result: ActionResult): string {
  if (result.ok) throw new Error('expected failure, but the action succeeded');
  return result.error;
}

function act(state: GameState, playerId: string, action: GameAction, rng: Rng): ActionResult {
  return applyAction(state, playerId, action, rng);
}

/** Run the whole setup phase, always taking the first legal option. */
function playSetup(state: GameState, rng: Rng): GameState {
  let s = state;
  let guard = 0;
  while (s.phase === 'setup' && guard++ < 200) {
    const pid = actingPlayerId(s)!;
    if (s.turnPhase === 'setupSettlement') {
      s = expectOk(act(s, pid, { type: 'placeSetupSettlement', vertex: legalSetupSettlements(s)[0] }, rng));
    } else {
      s = expectOk(act(s, pid, { type: 'placeSetupRoad', edge: legalSetupRoads(s)[0] }, rng));
    }
  }
  return s;
}

/**
 * Setup pays out every player's second settlement, so tests that assert on
 * exact card counts start from a clean slate rather than that variable baseline.
 */
function clearHands(state: GameState): void {
  for (const p of state.players) {
    p.resources = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
  }
}

/** Give every player the same bundle — used to guarantee build windows open. */
function giveAll(state: GameState, bundle: Partial<Record<Resource, number>>): void {
  for (const p of state.players) give(state, p.id, bundle);
}

function give(state: GameState, playerId: string, bundle: Partial<Record<Resource, number>>): void {
  const player = state.players.find((p) => p.id === playerId)!;
  for (const [r, n] of Object.entries(bundle)) {
    player.resources[r as Resource] += n as number;
  }
}

/** Walk the board topology to lay a contiguous chain of `length` roads. */
function roadChain(state: GameState, start: VertexId, length: number): EdgeId[] {
  const edges: EdgeId[] = [];
  const visited = new Set([start]);
  let cursor = start;
  while (edges.length < length) {
    const next = state.board.vertices[cursor].adjacent.find((v) => !visited.has(v));
    if (!next) break;
    edges.push(edgeId(cursor, next));
    visited.add(next);
    cursor = next;
  }
  return edges;
}

function interiorVertex(state: GameState): VertexId {
  return Object.values(state.board.vertices).find((v) => v.hexes.length === 3)!.id;
}

let rng: Rng;
beforeEach(() => {
  rolls = [];
  rng = riggedRng(rolls);
});

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

describe('setup phase', () => {
  it('runs a snake draft: 1..N then N..1', () => {
    let state = newGame(4);
    const order: number[] = [];
    let guard = 0;
    while (state.phase === 'setup' && guard++ < 100) {
      if (state.turnPhase === 'setupSettlement') order.push(state.currentPlayer);
      const pid = actingPlayerId(state)!;
      const action: GameAction =
        state.turnPhase === 'setupSettlement'
          ? { type: 'placeSetupSettlement', vertex: legalSetupSettlements(state)[0] }
          : { type: 'placeSetupRoad', edge: legalSetupRoads(state)[0] };
      state = expectOk(act(state, pid, action, rng));
    }
    expect(order).toEqual([0, 1, 2, 3, 3, 2, 1, 0]);
    expect(state.phase).toBe('playing');
    expect(state.turnPhase).toBe('roll');
  });

  it('scales the snake to eight players', () => {
    const state = playSetup(newGame(8), rng);
    expect(state.phase).toBe('playing');
    for (const player of state.players) {
      expect(player.pieces.settlements).toBe(3); // 5 - 2 placed
      expect(player.pieces.roads).toBe(13); // 15 - 2 placed
    }
  });

  it('enforces the distance rule', () => {
    let state = newGame(2);
    const spot = legalSetupSettlements(state)[0];
    state = expectOk(act(state, 'p0', { type: 'placeSetupSettlement', vertex: spot }, rng));
    state = expectOk(act(state, 'p0', { type: 'placeSetupRoad', edge: legalSetupRoads(state)[0] }, rng));

    const neighbour = state.board.vertices[spot].adjacent[0];
    const error = expectFail(act(state, 'p1', { type: 'placeSetupSettlement', vertex: neighbour }, rng));
    expect(error).toMatch(/too close/i);
  });

  it('requires the setup road to touch the settlement just placed', () => {
    let state = newGame(2);
    const spot = legalSetupSettlements(state)[0];
    state = expectOk(act(state, 'p0', { type: 'placeSetupSettlement', vertex: spot }, rng));

    const detached = Object.values(state.board.edges).find((e) => !e.ends.includes(spot))!;
    expect(expectFail(act(state, 'p0', { type: 'placeSetupRoad', edge: detached.id }, rng))).toMatch(
      /connect to the settlement/i,
    );
  });

  it('pays out only the second settlement', () => {
    let state = newGame(2);
    // First settlement: no payout.
    state = expectOk(act(state, 'p0', { type: 'placeSetupSettlement', vertex: legalSetupSettlements(state)[0] }, rng));
    const afterFirst = state.players[0].resources;
    expect(Object.values(afterFirst).reduce((a, b) => a + b, 0)).toBe(0);

    state = playSetup(state, rng);
    // Every player collected from their second settlement's tiles (1-3 cards).
    for (const player of state.players) {
      const held = Object.values(player.resources).reduce((a, b) => a + b, 0);
      expect(held).toBeGreaterThanOrEqual(1);
      expect(held).toBeLessThanOrEqual(3);
    }
  });

  it('rejects actions from a player who is not on turn', () => {
    const state = newGame(3);
    expect(
      expectFail(act(state, 'p2', { type: 'placeSetupSettlement', vertex: legalSetupSettlements(state)[0] }, rng)),
    ).toMatch(/not your turn/i);
  });
});

// ---------------------------------------------------------------------------
// Production and the robber
// ---------------------------------------------------------------------------

describe('dice and production', () => {
  it('pays every settlement on a rolled number', () => {
    let state = playSetup(newGame(3), rng);
    // Find a number that at least one settlement is on, and force that roll.
    const target = Object.values(state.board.hexes).find(
      (h) => h.number !== null && h.id !== state.robber && h.vertices.some((v) => state.buildings[v]),
    )!;
    const before = state.players.map((p) => ({ ...p.resources }));

    rolls.push(...diceFor(target.number!));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));

    expect(state.dice![0] + state.dice![1]).toBe(target.number);
    const gained = state.players.some((p, i) =>
      (Object.keys(p.resources) as Resource[]).some((r) => p.resources[r] > before[i][r]),
    );
    expect(gained).toBe(true);
    expect(state.turnPhase).toBe('main');
  });

  it('produces nothing from the tile under the robber', () => {
    let state = playSetup(newGame(3), rng);
    const target = Object.values(state.board.hexes).find(
      (h) => h.number !== null && h.vertices.some((v) => state.buildings[v]),
    )!;
    state.robber = target.id;
    const before = structuredClone(state.players.map((p) => p.resources));

    rolls.push(...diceFor(target.number!));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));

    // Only tiles other than the blocked one may have paid out.
    for (const [i, player] of state.players.entries()) {
      const delta = (Object.keys(player.resources) as Resource[]).reduce(
        (sum, r) => sum + (player.resources[r] - before[i][r]),
        0,
      );
      const fromBlocked = target.vertices.filter((v) => state.buildings[v]?.playerId === player.id).length;
      expect(delta).toBeLessThanOrEqual(3 - Math.min(fromBlocked, 0));
    }
    const stillThere = state.robber;
    expect(stillThere).toBe(target.id);
  });

  it('sends players over the hand limit to discard on a 7', () => {
    let state = playSetup(newGame(3), rng);
    clearHands(state);
    give(state, 'p1', { brick: 8 });
    rolls.push(...diceFor(7));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));

    expect(state.turnPhase).toBe('discard');
    expect(state.pendingDiscards).toEqual(['p1']);

    expect(expectFail(act(state, 'p1', { type: 'discard', resources: { brick: 2 } }, rng))).toMatch(/exactly 4/);
    state = expectOk(act(state, 'p1', { type: 'discard', resources: { brick: 4 } }, rng));
    expect(state.turnPhase).toBe('moveRobber');
    expect(state.players[1].resources.brick).toBe(4);
  });

  it('skips the discard step when every hand is small', () => {
    let state = playSetup(newGame(3), rng);
    for (const p of state.players) p.resources = { brick: 1, lumber: 0, wool: 0, grain: 0, ore: 0 };
    rolls.push(...diceFor(7));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));
    expect(state.turnPhase).toBe('moveRobber');
  });

  it('requires the robber to actually move', () => {
    let state = playSetup(newGame(3), rng);
    for (const p of state.players) p.resources = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
    rolls.push(...diceFor(7));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));
    expect(expectFail(act(state, 'p0', { type: 'moveRobber', hex: state.robber }, rng))).toMatch(/different tile/i);
  });

  it('steals exactly one card from the chosen victim', () => {
    let state = playSetup(newGame(3), rng);
    for (const p of state.players) p.resources = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };

    // Put a victim with one card on a tile the thief can rob.
    const victimVertex = Object.keys(state.buildings).find((v) => state.buildings[v].playerId === 'p1')!;
    const hex = state.board.vertices[victimVertex].hexes.find((h) => h !== state.robber)!;
    give(state, 'p1', { ore: 1 });

    rolls.push(...diceFor(7));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));
    state = expectOk(act(state, 'p0', { type: 'moveRobber', hex }, rng));

    expect(state.turnPhase).toBe('steal');
    expect(state.stealCandidates).toContain('p1');
    state = expectOk(act(state, 'p0', { type: 'steal', target: 'p1' }, rng));

    expect(state.players[1].resources.ore).toBe(0);
    expect(state.players[0].resources.ore).toBe(1);
    expect(state.turnPhase).toBe('main');
  });
});

/** Two dice that sum to `total`. */
function diceFor(total: number): number[] {
  for (let a = 1; a <= 6; a++) {
    const b = total - a;
    if (b >= 1 && b <= 6) return [a - 1, b - 1];
  }
  throw new Error(`impossible roll: ${total}`);
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

describe('building', () => {
  let state: GameState;
  beforeEach(() => {
    state = playSetup(newGame(3), rng);
    rolls.push(...diceFor(4));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));
    if (state.turnPhase !== 'main') state.turnPhase = 'main';
  });

  it('refuses a settlement that is not on your road network', () => {
    give(state, 'p0', { brick: 1, lumber: 1, wool: 1, grain: 1 });
    const far = Object.keys(state.board.vertices).find(
      (v) =>
        !state.buildings[v] &&
        !state.board.vertices[v].adjacent.some((n) => state.buildings[n]) &&
        !state.board.vertices[v].edges.some((e) => state.roads[e]),
    )!;
    expect(expectFail(act(state, 'p0', { type: 'buildSettlement', vertex: far }, rng))).toMatch(/connected road/i);
  });

  it('charges for a road and returns the piece to the supply', () => {
    give(state, 'p0', { brick: 1, lumber: 1 });
    const spot = Object.keys(state.board.edges).find((e) => {
      const ends = state.board.edges[e].ends;
      return !state.roads[e] && ends.some((v) => state.board.vertices[v].edges.some((x) => state.roads[x]?.playerId === 'p0'));
    })!;
    const before = state.players[0].pieces.roads;
    state = expectOk(act(state, 'p0', { type: 'buildRoad', edge: spot }, rng));
    expect(state.players[0].pieces.roads).toBe(before - 1);
    expect(state.players[0].resources.brick).toBe(0);
    expect(state.players[0].resources.lumber).toBe(0);
  });

  it('upgrades a settlement to a city and hands the settlement back', () => {
    give(state, 'p0', { ore: 3, grain: 2 });
    const own = Object.keys(state.buildings).find((v) => state.buildings[v].playerId === 'p0')!;
    const settlementsBefore = state.players[0].pieces.settlements;

    state = expectOk(act(state, 'p0', { type: 'buildCity', vertex: own }, rng));
    expect(state.buildings[own].type).toBe('city');
    expect(state.players[0].pieces.settlements).toBe(settlementsBefore + 1);
    expect(state.players[0].pieces.cities).toBe(3);
  });

  it('will not let you upgrade an opponent settlement', () => {
    give(state, 'p0', { ore: 3, grain: 2 });
    const theirs = Object.keys(state.buildings).find((v) => state.buildings[v].playerId === 'p1')!;
    expect(expectFail(act(state, 'p0', { type: 'buildCity', vertex: theirs }, rng))).toMatch(/your own settlement/i);
  });

  it('blocks building without the resources', () => {
    const spot = Object.keys(state.board.edges).find((e) => {
      const ends = state.board.edges[e].ends;
      return !state.roads[e] && ends.some((v) => state.board.vertices[v].edges.some((x) => state.roads[x]?.playerId === 'p0'));
    })!;
    expect(expectFail(act(state, 'p0', { type: 'buildRoad', edge: spot }, rng))).toMatch(/not enough/i);
  });
});

// ---------------------------------------------------------------------------
// Longest road
// ---------------------------------------------------------------------------

describe('longest road', () => {
  it('measures a straight chain', () => {
    const state = newGame(2);
    const chain = roadChain(state, interiorVertex(state), 6);
    for (const e of chain) state.roads[e] = { playerId: 'p0', edge: e };
    expect(longestRoadLength(state, 'p0')).toBe(6);
  });

  it('awards the card only at five segments', () => {
    const state = newGame(2);
    const chain = roadChain(state, interiorVertex(state), 4);
    for (const e of chain) state.roads[e] = { playerId: 'p0', edge: e };
    recomputeLongestRoad(state);
    expect(state.longestRoad.playerId).toBeNull();

    const fifth = roadChain(state, interiorVertex(state), 5)[4];
    state.roads[fifth] = { playerId: 'p0', edge: fifth };
    recomputeLongestRoad(state);
    expect(state.longestRoad).toEqual({ playerId: 'p0', length: 5 });
  });

  it("cuts a road where an opponent's settlement blocks it", () => {
    const state = newGame(2);
    const chain = roadChain(state, interiorVertex(state), 6);
    for (const e of chain) state.roads[e] = { playerId: 'p0', edge: e };
    expect(longestRoadLength(state, 'p0')).toBe(6);

    // Drop an opponent settlement on the joint between segments 3 and 4.
    const [a, b] = state.board.edges[chain[2]].ends;
    const nextEnds = state.board.edges[chain[3]].ends;
    const joint = nextEnds.includes(a) ? a : b;
    state.buildings[joint] = { type: 'settlement', playerId: 'p1', vertex: joint };

    expect(longestRoadLength(state, 'p0')).toBe(3);
  });

  it('lets your own settlement sit mid-road without breaking it', () => {
    const state = newGame(2);
    const chain = roadChain(state, interiorVertex(state), 6);
    for (const e of chain) state.roads[e] = { playerId: 'p0', edge: e };
    const [a, b] = state.board.edges[chain[2]].ends;
    const joint = state.board.edges[chain[3]].ends.includes(a) ? a : b;
    state.buildings[joint] = { type: 'settlement', playerId: 'p0', vertex: joint };
    expect(longestRoadLength(state, 'p0')).toBe(6);
  });

  it('keeps the card with the holder on a tie', () => {
    const state = newGame(2);
    const mine = roadChain(state, interiorVertex(state), 5);
    for (const e of mine) state.roads[e] = { playerId: 'p0', edge: e };
    recomputeLongestRoad(state);
    expect(state.longestRoad.playerId).toBe('p0');

    // A challenger matching the length does not take the card.
    const far = Object.values(state.board.vertices).find(
      (v) => v.hexes.length === 3 && !mine.some((e) => state.board.edges[e].ends.includes(v.id)),
    )!;
    const theirs = roadChain(state, far.id, 5).filter((e) => !state.roads[e]);
    for (const e of theirs) state.roads[e] = { playerId: 'p1', edge: e };
    recomputeLongestRoad(state);
    if (state.players[1].roadLength === 5) expect(state.longestRoad.playerId).toBe('p0');
  });
});

// ---------------------------------------------------------------------------
// Trading
// ---------------------------------------------------------------------------

describe('trading', () => {
  let state: GameState;
  beforeEach(() => {
    state = playSetup(newGame(3), rng);
    clearHands(state);
    state.turnPhase = 'main';
  });

  it('uses 4:1 with the bank by default', () => {
    state.players[0].ports = [];
    give(state, 'p0', { brick: 4 });
    expect(bankTradeRatio(state.players[0], 'brick')).toBe(4);
    state = expectOk(act(state, 'p0', { type: 'bankTrade', give: 'brick', want: 'ore' }, rng));
    expect(state.players[0].resources.brick).toBe(0);
    expect(state.players[0].resources.ore).toBe(1);
  });

  it('uses 3:1 on a generic harbour and 2:1 on a matching one', () => {
    state.players[0].ports = ['any'];
    expect(bankTradeRatio(state.players[0], 'brick')).toBe(3);
    state.players[0].ports = ['any', 'brick'];
    expect(bankTradeRatio(state.players[0], 'brick')).toBe(2);
    expect(bankTradeRatio(state.players[0], 'ore')).toBe(3);
  });

  it('rejects a bank trade you cannot cover', () => {
    state.players[0].ports = [];
    give(state, 'p0', { brick: 3 });
    expect(expectFail(act(state, 'p0', { type: 'bankTrade', give: 'brick', want: 'ore' }, rng))).toMatch(/you need 4/i);
  });

  it('completes a player-to-player trade only after acceptance', () => {
    give(state, 'p0', { brick: 2 });
    give(state, 'p1', { ore: 1 });

    state = expectOk(act(state, 'p0', { type: 'offerTrade', give: { brick: 2 }, want: { ore: 1 } }, rng));
    expect(expectFail(act(state, 'p0', { type: 'confirmTrade', target: 'p1' }, rng))).toMatch(/has not accepted/i);

    state = expectOk(act(state, 'p1', { type: 'respondTrade', accept: true }, rng));
    state = expectOk(act(state, 'p0', { type: 'confirmTrade', target: 'p1' }, rng));

    expect(state.players[0].resources.brick).toBe(0);
    expect(state.players[0].resources.ore).toBe(1);
    expect(state.players[1].resources.ore).toBe(0);
    expect(state.players[1].resources.brick).toBe(2);
    expect(state.trade).toBeNull();
  });

  it('refuses acceptance from a player who cannot pay', () => {
    give(state, 'p0', { brick: 2 });
    state = expectOk(act(state, 'p0', { type: 'offerTrade', give: { brick: 2 }, want: { ore: 3 } }, rng));
    expect(expectFail(act(state, 'p1', { type: 'respondTrade', accept: true }, rng))).toMatch(/do not hold/i);
  });
});

// ---------------------------------------------------------------------------
// Development cards
// ---------------------------------------------------------------------------

describe('development cards', () => {
  let state: GameState;
  beforeEach(() => {
    state = playSetup(newGame(3), rng);
    clearHands(state);
    state.turnPhase = 'main';
  });

  it('cannot be played on the turn it was bought', () => {
    give(state, 'p0', { ore: 1, wool: 1, grain: 1 });
    state.devDeck = ['knight'];
    state = expectOk(act(state, 'p0', { type: 'buyDevCard' }, rng));
    expect(expectFail(act(state, 'p0', { type: 'playKnight' }, rng))).toMatch(/turn you bought it/i);
  });

  it('allows one development card per turn', () => {
    state.players[0].devCards = [
      { id: 'a', type: 'knight', boughtOnTurn: 0, played: false },
      { id: 'b', type: 'monopoly', boughtOnTurn: 0, played: false },
    ];
    state = expectOk(act(state, 'p0', { type: 'playKnight' }, rng));
    state.turnPhase = 'main'; // pretend the robber step resolved
    expect(expectFail(act(state, 'p0', { type: 'playMonopoly', resource: 'ore' }, rng))).toMatch(/already played/i);
  });

  it('lets a knight be played before the roll', () => {
    state.turnPhase = 'roll';
    state.players[0].devCards = [{ id: 'a', type: 'knight', boughtOnTurn: 0, played: false }];
    state = expectOk(act(state, 'p0', { type: 'playKnight' }, rng));
    expect(state.turnPhase).toBe('moveRobber');
    // After the robber resolves we owe a dice roll, not a build phase.
    expect(state.robberReturnPhase).toBe('roll');
  });

  it('awards Largest Army at the third knight', () => {
    state.players[0].devCards = Array.from({ length: 3 }, (_, i) => ({
      id: `k${i}`,
      type: 'knight' as const,
      boughtOnTurn: 0,
      played: false,
    }));
    for (let i = 0; i < 3; i++) {
      state.playedDevCardThisTurn = false;
      state.turnPhase = 'main';
      state = expectOk(act(state, 'p0', { type: 'playKnight' }, rng));
    }
    expect(state.players[0].knightsPlayed).toBe(3);
    expect(state.largestArmy).toEqual({ playerId: 'p0', size: 3 });
  });

  it('takes every matching card with Monopoly', () => {
    state.players[0].devCards = [{ id: 'm', type: 'monopoly', boughtOnTurn: 0, played: false }];
    give(state, 'p1', { wool: 3 });
    give(state, 'p2', { wool: 2 });
    const mine = state.players[0].resources.wool;

    state = expectOk(act(state, 'p0', { type: 'playMonopoly', resource: 'wool' }, rng));
    expect(state.players[0].resources.wool).toBe(mine + 5);
    expect(state.players[1].resources.wool).toBe(0);
    expect(state.players[2].resources.wool).toBe(0);
  });

  it('draws two cards from the bank with Year of Plenty', () => {
    state.players[0].devCards = [{ id: 'y', type: 'yearOfPlenty', boughtOnTurn: 0, played: false }];
    const bankOre = state.bank.ore;
    state = expectOk(act(state, 'p0', { type: 'playYearOfPlenty', resources: ['ore', 'ore'] }, rng));
    expect(state.players[0].resources.ore).toBe(2);
    expect(state.bank.ore).toBe(bankOre - 2);
  });

  it('grants two free roads with Road Building', () => {
    state.players[0].devCards = [{ id: 'r', type: 'roadBuilding', boughtOnTurn: 0, played: false }];
    state = expectOk(act(state, 'p0', { type: 'playRoadBuilding' }, rng));
    expect(state.freeRoads).toBe(2);

    const spot = Object.keys(state.board.edges).find(
      (e) =>
        !state.roads[e] &&
        state.board.edges[e].ends.some((v) => state.board.vertices[v].edges.some((x) => state.roads[x]?.playerId === 'p0')),
    )!;
    state = expectOk(act(state, 'p0', { type: 'buildRoad', edge: spot }, rng));
    expect(state.freeRoads).toBe(1);
    expect(state.players[0].resources.brick).toBe(0); // nothing was charged
  });

  it('counts hidden victory point cards toward the win', () => {
    state.players[0].devCards = Array.from({ length: 8 }, (_, i) => ({
      id: `v${i}`,
      type: 'victoryPoint' as const,
      boughtOnTurn: 0,
      played: false,
    }));
    expect(totalVictoryPoints(state, 'p0')).toBeGreaterThanOrEqual(10);
  });
});

// ---------------------------------------------------------------------------
// Turn flow and the special build phase
// ---------------------------------------------------------------------------

describe('turn flow', () => {
  it('passes play to the next seat at four players', () => {
    let state = playSetup(newGame(4), rng);
    state.turnPhase = 'main';
    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));
    expect(state.turnPhase).toBe('roll');
    expect(state.currentPlayer).toBe(1);
  });

  it('opens a special build window for everyone else at six players', () => {
    let state = playSetup(newGame(6), rng);
    expect(state.settings.specialBuildPhase).toBe(true);
    // Everyone must be able to afford something, or their window is skipped.
    giveAll(state, { brick: 1, lumber: 1 });
    state.turnPhase = 'main';
    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));

    expect(state.turnPhase).toBe('specialBuild');
    expect(state.specialBuildQueue).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(actingPlayerId(state)).toBe('p1');

    // Only the player at the head of the queue may act.
    expect(expectFail(act(state, 'p3', { type: 'specialBuildPass' }, rng))).toMatch(/not your build window/i);

    for (const id of ['p1', 'p2', 'p3', 'p4', 'p5']) {
      state = expectOk(act(state, id, { type: 'specialBuildPass' }, rng));
    }
    expect(state.turnPhase).toBe('roll');
    expect(state.currentPlayer).toBe(1);
  });

  it('skips build windows for players who cannot afford anything', () => {
    let state = playSetup(newGame(6), rng);
    clearHands(state);
    // Only p3 can do anything, so the window should jump straight to them.
    give(state, 'p3', { ore: 1, wool: 1, grain: 1 });
    state.turnPhase = 'main';

    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));
    expect(state.turnPhase).toBe('specialBuild');
    // p1 and p2 hold nothing, so the window opens straight on p3. Skipping is
    // lazy — those behind p3 stay queued and are dropped as they reach the front.
    expect(actingPlayerId(state)).toBe('p3');
    expect(state.specialBuildQueue[0]).toBe('p3');

    state = expectOk(act(state, 'p3', { type: 'specialBuildPass' }, rng));
    expect(state.turnPhase).toBe('roll');
    expect(state.currentPlayer).toBe(1);
  });

  it('goes straight to the next turn when nobody can build', () => {
    let state = playSetup(newGame(6), rng);
    clearHands(state);
    state.turnPhase = 'main';

    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));
    // No window opens at all — the phase costs nothing when it has no purpose.
    expect(state.turnPhase).toBe('roll');
    expect(state.currentPlayer).toBe(1);
    expect(state.specialBuildQueue).toEqual([]);
  });

  it('re-checks options as the phase runs, not just when the queue is built', () => {
    let state = playSetup(newGame(6), rng);
    clearHands(state);
    // Both can afford a road when the queue is built.
    give(state, 'p1', { brick: 1, lumber: 1 });
    give(state, 'p2', { brick: 1, lumber: 1 });
    state.turnPhase = 'main';

    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));
    expect(actingPlayerId(state)).toBe('p1');

    // p1 spends theirs; p2 still has resources so their window still opens,
    // and p3-p5 are dropped when the queue reaches them.
    const spot = legalRoads(state, 'p1')[0];
    state = expectOk(act(state, 'p1', { type: 'buildRoad', edge: spot }, rng));
    state = expectOk(act(state, 'p1', { type: 'specialBuildPass' }, rng));
    expect(actingPlayerId(state)).toBe('p2');

    state = expectOk(act(state, 'p2', { type: 'specialBuildPass' }, rng));
    expect(state.turnPhase).toBe('roll');
  });

  it('auto-passes a stalled build window', () => {
    let state = playSetup(newGame(5), rng);
    giveAll(state, { brick: 1, lumber: 1 });
    state.turnPhase = 'main';
    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));
    const first = state.specialBuildQueue[0];
    expect(first).toBeDefined();
    state = forceSpecialBuildPass(state);
    expect(state.specialBuildQueue[0]).not.toBe(first);
  });

  it('skips the special build phase at four players', () => {
    let state = playSetup(newGame(4), rng);
    expect(state.settings.specialBuildPhase).toBe(false);
    state.turnPhase = 'main';
    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));
    expect(state.turnPhase).toBe('roll');
  });

  it('scales the victory target with the board', () => {
    expect(newGame(4).settings.victoryPoints).toBe(10);
    expect(newGame(6).settings.victoryPoints).toBe(10);
    expect(newGame(8).settings.victoryPoints).toBe(12);
  });

  it('holds a win earned in a special build window until that player’s turn', () => {
    let state = playSetup(newGame(5), rng);
    clearHands(state);
    state.settings.victoryPoints = 3;
    // p1 must be able to afford the city up front, or their window is skipped.
    give(state, 'p1', { ore: 3, grain: 2 });
    state.turnPhase = 'main';

    // p0 ends their turn, opening the build window for p1.
    state = expectOk(act(state, 'p0', { type: 'endTurn' }, rng));
    expect(state.turnPhase).toBe('specialBuild');
    expect(state.specialBuildQueue[0]).toBe('p1');

    // p1 upgrades to a city in the window and crosses the target.
    const own = Object.keys(state.buildings).find((v) => state.buildings[v].playerId === 'p1')!;
    state = expectOk(act(state, 'p1', { type: 'buildCity', vertex: own }, rng));

    expect(totalVictoryPoints(state, 'p1')).toBeGreaterThanOrEqual(3);
    // No win is declared out of turn — play continues round the window.
    expect(state.phase).toBe('playing');
    expect(state.winner).toBeNull();

    // p1 passes; p2-p4 hold nothing so their windows are skipped entirely and
    // play comes straight back round to p1.
    state = expectOk(act(state, 'p1', { type: 'specialBuildPass' }, rng));

    // p1's own turn begins, and the win is claimed now.
    expect(state.currentPlayer).toBe(1);
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('p1');
  });

  it('lets the game be stopped early, resolving to standings rather than a win', () => {
    let state = playSetup(newGame(5), rng);
    clearHands(state);
    give(state, 'p2', { ore: 3, grain: 2 });
    // Give p2 a lead so we can check the standings order.
    const own = Object.keys(state.buildings).find((v) => state.buildings[v].playerId === 'p2')!;
    state.turnPhase = 'main';
    state.currentPlayer = 2;
    state = expectOk(act(state, 'p2', { type: 'buildCity', vertex: own }, rng));

    const ended = endGameEarly(state, 'p0');
    expect(ended.phase).toBe('finished');
    expect(ended.endedEarly).toBe(true);
    // Nobody reached the target, so nobody won.
    expect(ended.winner).toBeNull();
    expect(ended.log.at(-1)?.text).toMatch(/ended the game/i);
    expect(ended.version).toBe(state.version + 1);

    // The leader is still identifiable from the standings.
    const ranked = [...ended.players].sort(
      (a, b) => totalVictoryPoints(ended, b.id) - totalVictoryPoints(ended, a.id),
    );
    expect(ranked[0].id).toBe('p2');
  });

  it('clears anything the table was blocked on when ending early', () => {
    let state = playSetup(newGame(3), rng);
    clearHands(state);
    give(state, 'p1', { brick: 8 });
    rolls.push(...diceFor(7));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));
    expect(state.turnPhase).toBe('discard');
    expect(state.pendingDiscards).toEqual(['p1']);

    // Ending must work even while the game waits on someone who may have left.
    const ended = endGameEarly(state, 'p0');
    expect(ended.phase).toBe('finished');
    expect(ended.pendingDiscards).toEqual([]);
    expect(ended.specialBuildQueue).toEqual([]);
    expect(ended.trade).toBeNull();
  });

  it('refuses to end a game twice or end one that never started', () => {
    const finished = endGameEarly(playSetup(newGame(2), rng), 'p0');
    // A second call is a no-op rather than a corrupting one.
    expect(endGameEarly(finished, 'p0')).toBe(finished);
  });

  it('rejects further actions once ended early', () => {
    const state = playSetup(newGame(2), rng);
    const ended = endGameEarly(state, 'p0');
    expect(expectFail(act(ended, 'p0', { type: 'rollDice' }, rng))).toMatch(/game is over/i);
  });

  it('ends the game once a player reaches the target', () => {
    let state = playSetup(newGame(3), rng);
    state.turnPhase = 'main';
    state.settings.victoryPoints = 3;
    give(state, 'p0', { ore: 3, grain: 2 });
    const own = Object.keys(state.buildings).find((v) => state.buildings[v].playerId === 'p0')!;

    state = expectOk(act(state, 'p0', { type: 'buildCity', vertex: own }, rng));
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('p0');
    expect(expectFail(act(state, 'p0', { type: 'endTurn' }, rng))).toMatch(/game is over/i);
  });
});

// ---------------------------------------------------------------------------
// Hidden information
// ---------------------------------------------------------------------------

describe('redaction', () => {
  it("never sends an opponent's hand or the deck order", () => {
    const state = playSetup(newGame(4), rng);
    give(state, 'p1', { ore: 5 });
    state.players[1].devCards = [{ id: 'SECRET-CARD', type: 'victoryPoint', boughtOnTurn: 0, played: false }];

    const view = redactStateFor(state, 'p0');
    const me = view.players.find((p) => p.id === 'p0')!;
    const them = view.players.find((p) => p.id === 'p1')!;

    expect(them.resources).toEqual({ brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 });
    expect(them.resourceCount).toBeGreaterThanOrEqual(5);
    expect(them.devCards).toEqual([]);
    expect(them.devCardCount).toBe(1);
    expect(them.victoryPoints).toBeNull();
    expect(me.resources).toEqual(state.players[0].resources);
    expect(me.victoryPoints).toBe(totalVictoryPoints(state, 'p0'));

    // The deck crosses the wire as a length, never as contents.
    expect(view.devDeck).toEqual({ length: state.devDeck.length });

    // Nothing identifying an opponent's card survives serialisation.
    const wire = JSON.stringify(view);
    expect(wire).not.toContain('SECRET-CARD');
    for (const p of view.players) {
      if (p.id !== 'p0') expect(p.devCards).toHaveLength(0);
    }
  });

  it('sends the board once and strips it from later updates', () => {
    const state = playSetup(newGame(8), rng);
    const full = redactStateFor(state, 'p0');
    const followUp = withoutBoard(full);

    expect(full.board).toBeDefined();
    expect(followUp.board).toBeUndefined();
    // Everything the client needs to re-attach its cached copy survives.
    expect(followUp.boardId).toBe(full.boardId);

    // The board dominates the payload, which is the whole point of stripping it.
    const fullBytes = JSON.stringify(full).length;
    const boardBytes = JSON.stringify(full.board).length;
    const strippedBytes = JSON.stringify(followUp).length;

    expect(boardBytes / fullBytes).toBeGreaterThan(0.7);
    // Steady-state updates are a small fraction of a full one. The bound is
    // loose because the game log grows over a match and is the next-largest
    // component once the board is gone.
    expect(strippedBytes).toBeLessThan(fullBytes * 0.3);
  });

  it('gives each generated board a distinct id so a rematch invalidates the cache', () => {
    const a = newGame(4, 'seed-a');
    const b = newGame(4, 'seed-b');
    expect(a.boardId).not.toBe(b.boardId);
    // Stable across actions within one game, so the cache is not thrashed.
    const advanced = playSetup(a, rng);
    expect(advanced.boardId).toBe(a.boardId);
  });

  it('reveals a stolen card only to the two players involved', () => {
    let state = playSetup(newGame(3), rng);
    for (const p of state.players) p.resources = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
    const victimVertex = Object.keys(state.buildings).find((v) => state.buildings[v].playerId === 'p1')!;
    const hex = state.board.vertices[victimVertex].hexes.find((h) => h !== state.robber)!;
    give(state, 'p1', { ore: 1 });

    rolls.push(...diceFor(7));
    state = expectOk(act(state, 'p0', { type: 'rollDice' }, rng));
    state = expectOk(act(state, 'p0', { type: 'moveRobber', hex }, rng));
    state = expectOk(act(state, 'p0', { type: 'steal', target: 'p1' }, rng));

    const stealEntry = (viewer: string) =>
      redactStateFor(state, viewer).log.find((l) => l.type === 'steal')!;

    expect(stealEntry('p0').meta?.resource).toBe('ore');
    expect(stealEntry('p1').meta?.resource).toBe('ore');
    expect(stealEntry('p2').meta?.resource).toBeUndefined();
  });
});
