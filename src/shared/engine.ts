import type {
  DevCard,
  DevCardType,
  EdgeId,
  GameSettings,
  GameState,
  HexId,
  LogEntry,
  Player,
  Resource,
  ResourceCounts,
  VertexId,
} from './types';
import { RESOURCES } from './types';
import {
  DEFAULT_DISCARD_LIMIT,
  DEV_CARD_LABEL,
  RESOURCE_LABEL,
  STARTING_PIECES,
  boardConfigFor,
  defaultSpecialBuild,
  emptyResources,
} from './config';
import { generateBoard } from './board';
import { createRng, randomSeed, type Rng } from './rng';
import {
  actingPlayerId,
  addTo,
  bankTradeRatio,
  canAfford,
  canBuildCity,
  canBuildRoad,
  canBuildSettlement,
  canPlaceSetupRoad,
  canPlaceSetupSettlement,
  computeProduction,
  costOf,
  discardCountFor,
  legalCities,
  legalRoads,
  legalSettlements,
  payFrom,
  playerById,
  portsFor,
  recomputeLargestArmy,
  recomputeLongestRoad,
  stealTargets,
  totalCards,
  totalVictoryPoints,
} from './rules';

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type GameAction =
  | { type: 'placeSetupSettlement'; vertex: VertexId }
  | { type: 'placeSetupRoad'; edge: EdgeId }
  | { type: 'rollDice' }
  | { type: 'buildRoad'; edge: EdgeId }
  | { type: 'buildSettlement'; vertex: VertexId }
  | { type: 'buildCity'; vertex: VertexId }
  | { type: 'buyDevCard' }
  | { type: 'playKnight' }
  | { type: 'playRoadBuilding' }
  | { type: 'playYearOfPlenty'; resources: Resource[] }
  | { type: 'playMonopoly'; resource: Resource }
  | { type: 'moveRobber'; hex: HexId }
  | { type: 'steal'; target: string | null }
  | { type: 'discard'; resources: Partial<ResourceCounts> }
  | { type: 'bankTrade'; give: Resource; want: Resource }
  | { type: 'offerTrade'; give: Partial<ResourceCounts>; want: Partial<ResourceCounts> }
  | { type: 'respondTrade'; accept: boolean }
  | { type: 'confirmTrade'; target: string }
  | { type: 'cancelTrade' }
  | { type: 'endTurn' }
  | { type: 'specialBuildPass' };

export type ActionResult = { ok: true; state: GameState } | { ok: false; error: string };

class RuleError extends Error {}

/** Reject the action with a message the client can show verbatim. */
function reject(message: string): never {
  throw new RuleError(message);
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

export interface SeatSpec {
  id: string;
  name: string;
  colorIndex: number;
  isHost: boolean;
}

export function defaultSettings(playerCount: number, seed = randomSeed()): GameSettings {
  const config = boardConfigFor(playerCount);
  return {
    victoryPoints: config.victoryPoints,
    discardLimit: DEFAULT_DISCARD_LIMIT,
    specialBuildPhase: defaultSpecialBuild(playerCount),
    specialBuildSeconds: 25,
    seed,
  };
}

function makePlayer(spec: SeatSpec, seat: number): Player {
  return {
    id: spec.id,
    name: spec.name,
    colorIndex: spec.colorIndex,
    seat,
    connected: true,
    isHost: spec.isHost,
    resources: emptyResources(),
    devCards: [],
    knightsPlayed: 0,
    pieces: { ...STARTING_PIECES },
    roadLength: 0,
    ports: [],
  };
}

export function createGame(id: string, seats: SeatSpec[], settings: GameSettings): GameState {
  const config = boardConfigFor(seats.length);
  const rng = createRng(settings.seed);
  const board = generateBoard(config, rng);

  const desert = Object.values(board.hexes).find((h) => h.terrain === 'desert');

  const deck: DevCardType[] = [];
  for (const [type, count] of Object.entries(config.devCards) as Array<[DevCardType, number]>) {
    for (let i = 0; i < count; i++) deck.push(type);
  }

  const bank = emptyResources();
  for (const r of RESOURCES) bank[r] = config.bankPerResource;

  return {
    id,
    phase: 'setup',
    settings,
    board,
    boardId: `${id}:${settings.seed}:${rng.int(1e9)}`,
    players: seats.map(makePlayer),
    currentPlayer: 0,
    turnPhase: 'setupSettlement',
    turn: 1,
    dice: null,
    buildings: {},
    roads: {},
    robber: desert?.id ?? Object.keys(board.hexes)[0],
    bank,
    devDeck: rng.shuffle(deck),
    playedDevCardThisTurn: false,
    freeRoads: 0,
    longestRoad: { playerId: null, length: 0 },
    largestArmy: { playerId: null, size: 0 },
    pendingDiscards: [],
    stealCandidates: [],
    robberReturnPhase: 'main',
    trade: null,
    specialBuildQueue: [],
    specialBuildDeadline: null,
    setupDirection: 1,
    setupLastVertex: null,
    log: [],
    winner: null,
    endedEarly: false,
    version: 0,
  };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const MAX_LOG = 300;

/**
 * Clone only the mutable slice. `board` is generated once and never mutated —
 * the robber's location lives in `state.robber`, not on a hex — so sharing the
 * reference is safe and saves deep-cloning ~230 vertices and edges per action.
 */
function cloneState(state: GameState): GameState {
  const { board, ...mutable } = state;
  return { ...(structuredClone(mutable) as Omit<GameState, 'board'>), board };
}

function pushLog(
  state: GameState,
  type: string,
  text: string,
  playerId?: string,
  meta?: Record<string, unknown>,
): void {
  const entry: LogEntry = {
    id: (state.log[state.log.length - 1]?.id ?? 0) + 1,
    type,
    text,
    playerId,
    at: Date.now(),
    meta,
  };
  state.log.push(entry);
  if (state.log.length > MAX_LOG) state.log.splice(0, state.log.length - MAX_LOG);
}

function requireActing(state: GameState, playerId: string): Player {
  if (actingPlayerId(state) !== playerId) reject("It is not your turn.");
  const player = playerById(state, playerId);
  if (!player) reject('You are not in this game.');
  return player;
}

function requirePhase(state: GameState, ...phases: GameState['turnPhase'][]): void {
  if (!phases.includes(state.turnPhase)) reject(`You cannot do that right now.`);
}

/** True while the acting player is allowed to spend resources on buildings. */
function inBuildWindow(state: GameState, playerId: string): boolean {
  if (state.turnPhase === 'main') return actingPlayerId(state) === playerId;
  if (state.turnPhase === 'specialBuild') return state.specialBuildQueue[0] === playerId;
  return false;
}

function requireBuildWindow(state: GameState, playerId: string): Player {
  if (!inBuildWindow(state, playerId)) reject('You can only build on your turn.');
  return playerById(state, playerId)!;
}

function payToBank(state: GameState, player: Player, cost: Partial<ResourceCounts>): void {
  payFrom(player.resources, cost);
  addTo(state.bank, cost);
}

function refreshPorts(state: GameState, playerId: string): void {
  const player = playerById(state, playerId);
  if (player) player.ports = portsFor(state, playerId);
}

/**
 * Declare a winner if this player has reached the target.
 *
 * You may only win on your own turn. That is normally automatic — points are
 * only ever gained on your turn — but the special building phase lets a player
 * buy a victory point card or complete a longest road during somebody else's
 * turn. In that case the win is simply held until their turn comes round, which
 * `beginNextTurn` checks for.
 */
function checkVictory(state: GameState, playerId: string): void {
  if (state.phase === 'finished') return;
  if (state.turnPhase === 'specialBuild') return;
  if (totalVictoryPoints(state, playerId) >= state.settings.victoryPoints) {
    state.phase = 'finished';
    state.winner = playerId;
    state.turnPhase = 'main';
    pushLog(state, 'win', `${playerById(state, playerId)?.name} wins the game!`, playerId);
  }
}

/** Move to the next seat and reset per-turn flags. */
function beginNextTurn(state: GameState): void {
  state.currentPlayer = (state.currentPlayer + 1) % state.players.length;
  state.turn += 1;
  state.turnPhase = 'roll';
  state.dice = null;
  state.playedDevCardThisTurn = false;
  state.freeRoads = 0;
  state.trade = null;
  state.specialBuildQueue = [];
  state.specialBuildDeadline = null;
  pushLog(
    state,
    'turn',
    `${state.players[state.currentPlayer].name}'s turn.`,
    state.players[state.currentPlayer].id,
  );
  // Points banked during a special build window are claimed here, on their turn.
  checkVictory(state, state.players[state.currentPlayer].id);
}

/**
 * The official 5-6 player special building phase: after a turn ends, every other
 * player in seat order gets one window to build or buy a development card
 * (no dice, no card play, no trading). Without it the wait between turns at
 * seven or eight players roughly doubles.
 */
/**
 * Could this player actually do anything if the window opened for them?
 *
 * Trading and card play are not allowed in a build window, so the only
 * question is whether they can afford something they have both a piece and a
 * legal spot for.
 */
function hasBuildOption(state: GameState, playerId: string): boolean {
  const player = playerById(state, playerId);
  if (!player) return false;

  if (state.devDeck.length > 0 && canAfford(player.resources, costOf('devCard'))) return true;
  if (player.pieces.cities > 0 && canAfford(player.resources, costOf('city')) && legalCities(state, playerId).length > 0) {
    return true;
  }
  if (
    player.pieces.settlements > 0 &&
    canAfford(player.resources, costOf('settlement')) &&
    legalSettlements(state, playerId).length > 0
  ) {
    return true;
  }
  if (player.pieces.roads > 0 && canAfford(player.resources, costOf('road')) && legalRoads(state, playerId).length > 0) {
    return true;
  }
  return false;
}

/**
 * Drop players from the front of the queue who have nothing they could build.
 *
 * This is what keeps the phase bearable at eight players. Someone who cannot
 * afford anything has no decision to make, so holding the table for their timer
 * is pure dead time — most of the waiting the phase used to cause was people
 * passing on an empty hand. Options can only shrink while the phase runs (a
 * settlement built ahead of you may take your last legal spot), so this is
 * re-checked on every advance rather than filtered once up front.
 */
function skipIdleBuildWindows(state: GameState): void {
  while (state.specialBuildQueue.length > 0 && !hasBuildOption(state, state.specialBuildQueue[0])) {
    state.specialBuildQueue.shift();
  }
}

function openBuildWindow(state: GameState, opening: boolean): void {
  skipIdleBuildWindows(state);
  if (state.specialBuildQueue.length === 0) {
    beginNextTurn(state);
    return;
  }
  state.specialBuildDeadline =
    state.settings.specialBuildSeconds > 0 ? Date.now() + state.settings.specialBuildSeconds * 1000 : null;
  const name = playerById(state, state.specialBuildQueue[0])?.name;
  pushLog(
    state,
    'specialBuild',
    opening ? `Special building phase — ${name} may build.` : `${name} may build.`,
    state.specialBuildQueue[0],
  );
}

function startSpecialBuildOrAdvance(state: GameState): void {
  const usePhase = state.settings.specialBuildPhase && state.players.length >= 5;
  if (!usePhase) {
    beginNextTurn(state);
    return;
  }

  const n = state.players.length;
  const queue: string[] = [];
  for (let offset = 1; offset < n; offset++) {
    queue.push(state.players[(state.currentPlayer + offset) % n].id);
  }

  state.specialBuildQueue = queue;
  state.turnPhase = 'specialBuild';
  state.trade = null;
  state.freeRoads = 0;
  openBuildWindow(state, true);
}

function advanceSpecialBuild(state: GameState): void {
  state.specialBuildQueue.shift();
  openBuildWindow(state, false);
}

/**
 * Setup runs as a snake draft: seats 1..N place a settlement and road, then
 * N..1 place their second pair, with the second settlement paying out its
 * surrounding hexes immediately.
 */
function advanceSetup(state: GameState): void {
  const last = state.players.length - 1;
  if (state.setupDirection === 1) {
    if (state.currentPlayer < last) {
      state.currentPlayer += 1;
    } else {
      state.setupDirection = -1; // same player places again, then we walk back
    }
    state.turnPhase = 'setupSettlement';
    return;
  }

  if (state.currentPlayer > 0) {
    state.currentPlayer -= 1;
    state.turnPhase = 'setupSettlement';
    return;
  }

  state.phase = 'playing';
  state.currentPlayer = 0;
  state.turnPhase = 'roll';
  state.turn = 1;
  pushLog(state, 'phase', `Setup complete. ${state.players[0].name} rolls first.`, state.players[0].id);
}

function grantSetupResources(state: GameState, player: Player, vertex: VertexId): void {
  const gained = emptyResources();
  for (const hexId of state.board.vertices[vertex].hexes) {
    const hex = state.board.hexes[hexId];
    if (!hex || hex.terrain === 'desert') continue;
    const resource = hex.terrain as Resource;
    if (state.bank[resource] <= 0) continue;
    gained[resource] += 1;
    state.bank[resource] -= 1;
  }
  addTo(player.resources, gained);
  const summary = RESOURCES.filter((r) => gained[r] > 0)
    .map((r) => `${gained[r]} ${RESOURCE_LABEL[r]}`)
    .join(', ');
  if (summary) pushLog(state, 'gain', `${player.name} collects ${summary}.`, player.id, { gained });
}

function drawResourceAtRandom(player: Player, rng: Rng): Resource | null {
  const pool: Resource[] = [];
  for (const r of RESOURCES) for (let i = 0; i < player.resources[r]; i++) pool.push(r);
  if (pool.length === 0) return null;
  return rng.pick(pool);
}

function describeBundle(bundle: Partial<ResourceCounts>): string {
  return (
    RESOURCES.filter((r) => (bundle[r] ?? 0) > 0)
      .map((r) => `${bundle[r]} ${RESOURCE_LABEL[r]}`)
      .join(', ') || 'nothing'
  );
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

export function applyAction(
  prev: GameState,
  playerId: string,
  action: GameAction,
  rng: Rng,
): ActionResult {
  if (prev.phase === 'finished') return { ok: false, error: 'The game is over.' };
  if (prev.phase === 'lobby') return { ok: false, error: 'The game has not started.' };

  const state = cloneState(prev);

  try {
    handle(state, playerId, action, rng);
  } catch (err) {
    if (err instanceof RuleError) return { ok: false, error: err.message };
    throw err;
  }

  state.version = prev.version + 1;
  return { ok: true, state };
}

function handle(state: GameState, playerId: string, action: GameAction, rng: Rng): void {
  switch (action.type) {
    // -- Setup ------------------------------------------------------------
    case 'placeSetupSettlement': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'setupSettlement');
      if (!canPlaceSetupSettlement(state, action.vertex)) {
        reject('That intersection is too close to another settlement.');
      }
      if (player.pieces.settlements <= 0) reject('No settlements left.');

      state.buildings[action.vertex] = { type: 'settlement', playerId, vertex: action.vertex };
      player.pieces.settlements -= 1;
      state.setupLastVertex = action.vertex;
      state.turnPhase = 'setupRoad';
      refreshPorts(state, playerId);
      pushLog(state, 'build', `${player.name} places a settlement.`, playerId);

      // The second settlement (the way back down the snake) pays out at once.
      if (state.setupDirection === -1) grantSetupResources(state, player, action.vertex);
      return;
    }

    case 'placeSetupRoad': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'setupRoad');
      if (!canPlaceSetupRoad(state, action.edge)) {
        reject('That road must connect to the settlement you just placed.');
      }
      if (player.pieces.roads <= 0) reject('No roads left.');

      state.roads[action.edge] = { playerId, edge: action.edge };
      player.pieces.roads -= 1;
      state.setupLastVertex = null;
      recomputeLongestRoad(state);
      pushLog(state, 'build', `${player.name} builds a road.`, playerId);
      advanceSetup(state);
      return;
    }

    // -- Dice -------------------------------------------------------------
    case 'rollDice': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'roll');

      const d1 = rng.int(6) + 1;
      const d2 = rng.int(6) + 1;
      state.dice = [d1, d2];
      const roll = d1 + d2;
      pushLog(state, 'roll', `${player.name} rolls ${roll}.`, playerId, { dice: [d1, d2] });

      if (roll === 7) {
        state.pendingDiscards = state.players
          .filter((p) => discardCountFor(p, state.settings.discardLimit) > 0)
          .map((p) => p.id);
        state.robberReturnPhase = 'main';
        state.turnPhase = state.pendingDiscards.length > 0 ? 'discard' : 'moveRobber';
        if (state.pendingDiscards.length > 0) {
          pushLog(state, 'discard', `Players over ${state.settings.discardLimit} cards must discard half.`);
        }
        return;
      }

      const { gains, shortfalls } = computeProduction(state, roll);
      for (const [id, gained] of Object.entries(gains)) {
        const target = playerById(state, id);
        if (!target) continue;
        addTo(target.resources, gained);
        for (const r of RESOURCES) state.bank[r] -= gained[r];
        const summary = describeBundle(gained);
        if (summary !== 'nothing') {
          pushLog(state, 'gain', `${target.name} collects ${summary}.`, id, { gained });
        }
      }
      for (const short of shortfalls) {
        pushLog(state, 'shortfall', `The bank is out of ${RESOURCE_LABEL[short]} — nobody collects it.`);
      }
      state.turnPhase = 'main';
      return;
    }

    // -- Discarding after a 7 ---------------------------------------------
    case 'discard': {
      const player = playerById(state, playerId);
      if (!player) reject('You are not in this game.');
      requirePhase(state, 'discard');
      if (!state.pendingDiscards.includes(playerId)) reject('You do not need to discard.');

      const required = discardCountFor(player, state.settings.discardLimit);
      const offered = totalCards(action.resources);
      if (offered !== required) reject(`You must discard exactly ${required} cards.`);
      if (!canAfford(player.resources, action.resources)) reject('You do not hold those cards.');

      payToBank(state, player, action.resources);
      state.pendingDiscards = state.pendingDiscards.filter((id) => id !== playerId);
      pushLog(state, 'discard', `${player.name} discards ${required} cards.`, playerId);

      if (state.pendingDiscards.length === 0) state.turnPhase = 'moveRobber';
      return;
    }

    // -- Robber -----------------------------------------------------------
    case 'moveRobber': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'moveRobber');
      if (!state.board.hexes[action.hex]) reject('No such tile.');
      if (action.hex === state.robber) reject('The robber must move to a different tile.');

      state.robber = action.hex;
      pushLog(state, 'robber', `${player.name} moves the robber.`, playerId, { hex: action.hex });

      const targets = stealTargets(state, action.hex, playerId);
      if (targets.length === 0) {
        state.stealCandidates = [];
        state.turnPhase = state.robberReturnPhase;
        return;
      }
      state.stealCandidates = targets;
      state.turnPhase = 'steal';
      return;
    }

    case 'steal': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'steal');
      if (!action.target || !state.stealCandidates.includes(action.target)) {
        reject('Pick a player to steal from.');
      }
      const victim = playerById(state, action.target)!;
      const stolen = drawResourceAtRandom(victim, rng);
      if (stolen) {
        victim.resources[stolen] -= 1;
        player.resources[stolen] += 1;
        // Only the two players involved learn which card moved; see redact().
        pushLog(state, 'steal', `${player.name} steals a card from ${victim.name}.`, playerId, {
          victim: victim.id,
          resource: stolen,
        });
      }
      state.stealCandidates = [];
      state.turnPhase = state.robberReturnPhase;
      return;
    }

    // -- Building ---------------------------------------------------------
    case 'buildRoad': {
      const player = requireBuildWindow(state, playerId);
      if (!canBuildRoad(state, playerId, action.edge)) reject('A road must connect to your network.');
      if (player.pieces.roads <= 0) reject('No roads left.');

      const free = state.freeRoads > 0;
      if (!free) {
        if (!canAfford(player.resources, costOf('road'))) reject('Not enough resources for a road.');
        payToBank(state, player, costOf('road'));
      } else {
        state.freeRoads -= 1;
      }

      state.roads[action.edge] = { playerId, edge: action.edge };
      player.pieces.roads -= 1;
      recomputeLongestRoad(state);
      pushLog(state, 'build', `${player.name} builds a road${free ? ' (free)' : ''}.`, playerId);
      checkVictory(state, playerId);
      return;
    }

    case 'buildSettlement': {
      const player = requireBuildWindow(state, playerId);
      if (!canBuildSettlement(state, playerId, action.vertex)) {
        reject('You need a connected road and two clear intersections either side.');
      }
      if (player.pieces.settlements <= 0) reject('No settlements left.');
      if (!canAfford(player.resources, costOf('settlement'))) reject('Not enough resources for a settlement.');

      payToBank(state, player, costOf('settlement'));
      state.buildings[action.vertex] = { type: 'settlement', playerId, vertex: action.vertex };
      player.pieces.settlements -= 1;
      refreshPorts(state, playerId);
      // A new settlement can cut an opponent's road in half.
      recomputeLongestRoad(state);
      pushLog(state, 'build', `${player.name} builds a settlement.`, playerId);
      checkVictory(state, playerId);
      return;
    }

    case 'buildCity': {
      const player = requireBuildWindow(state, playerId);
      if (!canBuildCity(state, playerId, action.vertex)) reject('You can only upgrade your own settlement.');
      if (player.pieces.cities <= 0) reject('No cities left.');
      if (!canAfford(player.resources, costOf('city'))) reject('Not enough resources for a city.');

      payToBank(state, player, costOf('city'));
      state.buildings[action.vertex] = { type: 'city', playerId, vertex: action.vertex };
      player.pieces.cities -= 1;
      player.pieces.settlements += 1; // the settlement returns to your supply
      pushLog(state, 'build', `${player.name} upgrades to a city.`, playerId);
      checkVictory(state, playerId);
      return;
    }

    case 'buyDevCard': {
      const player = requireBuildWindow(state, playerId);
      if (state.devDeck.length === 0) reject('The development card deck is empty.');
      if (!canAfford(player.resources, costOf('devCard'))) reject('Not enough resources for a card.');

      payToBank(state, player, costOf('devCard'));
      const type = state.devDeck.pop()!;
      const card: DevCard = {
        id: `dc-${state.turn}-${player.id}-${player.devCards.length}-${rng.int(1e6)}`,
        type,
        boughtOnTurn: state.turn,
        played: false,
      };
      player.devCards.push(card);
      pushLog(state, 'devCard', `${player.name} buys a development card.`, playerId);
      // A victory point card can win the game the instant it is drawn.
      checkVictory(state, playerId);
      return;
    }

    // -- Development cards -------------------------------------------------
    case 'playKnight': {
      const player = requireActing(state, playerId);
      // Knights may be played before rolling — the classic "block the 8 first" play.
      requirePhase(state, 'roll', 'main');
      const card = takePlayableCard(state, player, 'knight');
      card.played = true;
      player.knightsPlayed += 1;
      state.playedDevCardThisTurn = true;
      recomputeLargestArmy(state);
      state.robberReturnPhase = state.turnPhase === 'roll' ? 'roll' : 'main';
      state.turnPhase = 'moveRobber';
      pushLog(state, 'devCard', `${player.name} plays a Knight.`, playerId);
      checkVictory(state, playerId);
      return;
    }

    case 'playRoadBuilding': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'main');
      if (player.pieces.roads <= 0) reject('No roads left to place.');
      const card = takePlayableCard(state, player, 'roadBuilding');
      card.played = true;
      state.playedDevCardThisTurn = true;
      state.freeRoads = Math.min(2, player.pieces.roads);
      pushLog(state, 'devCard', `${player.name} plays Road Building.`, playerId);
      return;
    }

    case 'playYearOfPlenty': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'main');
      if (action.resources.length !== 2) reject('Choose exactly two resources.');
      const wanted = emptyResources();
      for (const r of action.resources) {
        if (!RESOURCES.includes(r)) reject('Unknown resource.');
        wanted[r] += 1;
      }
      if (!canAfford(state.bank, wanted)) reject('The bank cannot supply both of those.');

      const card = takePlayableCard(state, player, 'yearOfPlenty');
      card.played = true;
      state.playedDevCardThisTurn = true;
      payFrom(state.bank, wanted);
      addTo(player.resources, wanted);
      pushLog(state, 'devCard', `${player.name} takes ${describeBundle(wanted)} (Year of Plenty).`, playerId);
      return;
    }

    case 'playMonopoly': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'main');
      if (!RESOURCES.includes(action.resource)) reject('Unknown resource.');
      const card = takePlayableCard(state, player, 'monopoly');
      card.played = true;
      state.playedDevCardThisTurn = true;

      let taken = 0;
      for (const other of state.players) {
        if (other.id === playerId) continue;
        taken += other.resources[action.resource];
        other.resources[action.resource] = 0;
      }
      player.resources[action.resource] += taken;
      pushLog(
        state,
        'devCard',
        `${player.name} monopolises ${RESOURCE_LABEL[action.resource]} and takes ${taken}.`,
        playerId,
        { resource: action.resource, taken },
      );
      return;
    }

    // -- Trading ----------------------------------------------------------
    case 'bankTrade': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'main');
      if (action.give === action.want) reject('Pick two different resources.');
      const ratio = bankTradeRatio(player, action.give);
      if (player.resources[action.give] < ratio) {
        reject(`You need ${ratio} ${RESOURCE_LABEL[action.give]} for that trade.`);
      }
      if (state.bank[action.want] < 1) reject(`The bank has no ${RESOURCE_LABEL[action.want]} left.`);

      player.resources[action.give] -= ratio;
      state.bank[action.give] += ratio;
      player.resources[action.want] += 1;
      state.bank[action.want] -= 1;
      pushLog(
        state,
        'trade',
        `${player.name} trades ${ratio} ${RESOURCE_LABEL[action.give]} for 1 ${RESOURCE_LABEL[action.want]}.`,
        playerId,
      );
      return;
    }

    case 'offerTrade': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'main');
      if (totalCards(action.give) === 0 && totalCards(action.want) === 0) reject('Offer something.');
      if (!canAfford(player.resources, action.give)) reject('You do not hold what you are offering.');

      state.trade = {
        id: `trade-${state.turn}-${state.version}`,
        from: playerId,
        give: action.give,
        want: action.want,
        acceptedBy: [],
        declinedBy: [],
      };
      pushLog(
        state,
        'trade',
        `${player.name} offers ${describeBundle(action.give)} for ${describeBundle(action.want)}.`,
        playerId,
      );
      return;
    }

    case 'respondTrade': {
      const trade = state.trade;
      if (!trade) reject('There is no offer on the table.');
      if (trade.from === playerId) reject('You made this offer.');
      const player = playerById(state, playerId);
      if (!player) reject('You are not in this game.');

      trade.acceptedBy = trade.acceptedBy.filter((id) => id !== playerId);
      trade.declinedBy = trade.declinedBy.filter((id) => id !== playerId);
      if (action.accept) {
        if (!canAfford(player.resources, trade.want)) reject('You do not hold what they asked for.');
        trade.acceptedBy.push(playerId);
      } else {
        trade.declinedBy.push(playerId);
      }
      return;
    }

    case 'confirmTrade': {
      const player = requireActing(state, playerId);
      requirePhase(state, 'main');
      const trade = state.trade;
      if (!trade || trade.from !== playerId) reject('You have no offer to confirm.');
      if (!trade.acceptedBy.includes(action.target)) reject('That player has not accepted.');

      const partner = playerById(state, action.target);
      if (!partner) reject('That player has left.');
      // Re-check both hands: either side may have spent cards since accepting.
      if (!canAfford(player.resources, trade.give)) reject('You no longer hold what you offered.');
      if (!canAfford(partner.resources, trade.want)) reject('They no longer hold what you asked for.');

      payFrom(player.resources, trade.give);
      addTo(partner.resources, trade.give);
      payFrom(partner.resources, trade.want);
      addTo(player.resources, trade.want);

      pushLog(
        state,
        'trade',
        `${player.name} trades ${describeBundle(trade.give)} to ${partner.name} for ${describeBundle(trade.want)}.`,
        playerId,
      );
      state.trade = null;
      return;
    }

    case 'cancelTrade': {
      if (!state.trade) return;
      if (state.trade.from !== playerId) reject('That is not your offer.');
      state.trade = null;
      return;
    }

    // -- Turn flow --------------------------------------------------------
    case 'endTurn': {
      requireActing(state, playerId);
      requirePhase(state, 'main');
      if (state.freeRoads > 0) state.freeRoads = 0; // unplaced free roads are forfeited
      state.trade = null;
      state.playedDevCardThisTurn = false;
      startSpecialBuildOrAdvance(state);
      return;
    }

    case 'specialBuildPass': {
      requirePhase(state, 'specialBuild');
      if (state.specialBuildQueue[0] !== playerId) reject('It is not your build window.');
      advanceSpecialBuild(state);
      return;
    }
  }
}

/** Find an unplayed card of `type` that is legal to play this turn. */
function takePlayableCard(state: GameState, player: Player, type: DevCardType): DevCard {
  if (state.playedDevCardThisTurn) reject('You have already played a development card this turn.');
  const card = player.devCards.find((c) => c.type === type && !c.played && c.boughtOnTurn < state.turn);
  if (!card) {
    const owned = player.devCards.some((c) => c.type === type && !c.played);
    reject(
      owned
        ? `You cannot play a ${DEV_CARD_LABEL[type]} on the turn you bought it.`
        : `You have no ${DEV_CARD_LABEL[type]} to play.`,
    );
  }
  return card;
}

// ---------------------------------------------------------------------------
// Server-side helpers that mutate outside the normal action flow
// ---------------------------------------------------------------------------

/**
 * Stop the game before anyone has won.
 *
 * Host authority, not turn authority, so this deliberately sits outside
 * `applyAction` — it must work whoever the game is currently waiting on,
 * including a player who has dropped mid-discard. No winner is declared: the
 * result is the standings as they stood, with every hand revealed.
 */
export function endGameEarly(prev: GameState, byPlayerId: string): GameState {
  if (prev.phase === 'finished' || prev.phase === 'lobby') return prev;

  const state = cloneState(prev);
  state.phase = 'finished';
  state.endedEarly = true;
  state.winner = null;
  state.turnPhase = 'main';

  // Clear anything the table was blocked on, so nothing dangles.
  state.trade = null;
  state.pendingDiscards = [];
  state.stealCandidates = [];
  state.specialBuildQueue = [];
  state.specialBuildDeadline = null;
  state.freeRoads = 0;

  pushLog(state, 'end', `${playerById(state, byPlayerId)?.name ?? 'The host'} ended the game.`, byPlayerId);
  state.version = prev.version + 1;
  return state;
}

/** Auto-pass a stalled special build window. Returns the next state. */
export function forceSpecialBuildPass(prev: GameState): GameState {
  if (prev.turnPhase !== 'specialBuild') return prev;
  const state = cloneState(prev);
  const passing = playerById(state, state.specialBuildQueue[0]);
  if (passing) pushLog(state, 'specialBuild', `${passing.name}'s build window expired.`, passing.id);
  advanceSpecialBuild(state);
  state.version = prev.version + 1;
  return state;
}

/** Discard at random on behalf of a player who left mid-discard. */
export function forceDiscard(prev: GameState, playerId: string, rng: Rng): GameState {
  const state = cloneState(prev);
  const player = playerById(state, playerId);
  if (!player || !state.pendingDiscards.includes(playerId)) return prev;

  let remaining = discardCountFor(player, state.settings.discardLimit);
  while (remaining > 0) {
    const r = drawResourceAtRandom(player, rng);
    if (!r) break;
    player.resources[r] -= 1;
    state.bank[r] += 1;
    remaining -= 1;
  }
  state.pendingDiscards = state.pendingDiscards.filter((id) => id !== playerId);
  pushLog(state, 'discard', `${player.name} discards automatically.`, playerId);
  if (state.pendingDiscards.length === 0) state.turnPhase = 'moveRobber';
  state.version = prev.version + 1;
  return state;
}

export { pushLog, cloneState };
