/**
 * Bot harness.
 *
 * Connects N automated players to a running server so a full table can be
 * exercised end to end — including the eight-player board and the special
 * building phase — without opening eight browsers. Bots make legal but
 * unsophisticated moves; the point is to drive the protocol, not to play well.
 *
 *   npx tsx scripts/bots.ts --count 7 --join ABCD     # fill an existing room
 *   npx tsx scripts/bots.ts --count 8 --host          # run a whole table
 */

import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, JoinResult, ServerToClientEvents } from '../src/shared/protocol';
import type { GameView } from '../src/shared/view';
import type { GameAction } from '../src/shared/engine';
import {
  actingPlayerId,
  canAfford,
  costOf,
  discardCountFor,
  legalCities,
  legalRoads,
  legalSettlements,
  legalSetupRoads,
  legalSetupSettlements,
} from '../src/shared/rules';
import { RESOURCES, type ResourceCounts } from '../src/shared/types';

type BotSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const args = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const URL = flag('url', 'http://localhost:3001')!;
const COUNT = Number(flag('count', '3'));
const JOIN_CODE = flag('join');
const HOST_MODE = args.includes('--host');
const AUTOSTART = args.includes('--host');
const DELAY = Number(flag('delay', '350'));
/** Lower the victory target to finish a full game quickly in CI or a smoke test. */
const VP = flag('vp');

const NAMES = ['Marek', 'Ines', 'Tobias', 'Rhea', 'Osman', 'Lena', 'Casper', 'Nadia'];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)];

interface Bot {
  socket: BotSocket;
  playerId: string;
  name: string;
  busy: boolean;
  /**
   * Latest view received. Bots act off this on a timer rather than directly
   * from the event, because a state that arrives while a bot is mid-action
   * would otherwise be dropped — and if that was the state needing its
   * response, the whole table would wait forever.
   */
  view: GameView | null;
  /** Last state version this bot emitted on, so a poll never double-acts. */
  actedOn: number;
}

const bots: Bot[] = [];
let roomCode = JOIN_CODE ?? '';

async function spawn(name: string, index: number): Promise<Bot> {
  const socket: BotSocket = io(URL, { transports: ['websocket'] });
  await new Promise<void>((resolve) => socket.on('connect', () => resolve()));

  const result = await new Promise<JoinResult>((resolve) => {
    if (index === 0 && HOST_MODE && !JOIN_CODE) {
      socket.emit('room:create', { name }, resolve);
    } else {
      socket.emit('room:join', { code: roomCode, name }, resolve);
    }
  });

  if (!result.ok) throw new Error(`${name} could not join: ${result.error}`);
  roomCode = result.code;

  const bot: Bot = { socket, playerId: result.playerId, name, busy: false, view: null, actedOn: -1 };

  socket.on('game:error', ({ message }) => console.log(`  ! ${name}: ${message}`));
  socket.on('game:state', (view) => {
    bot.view = view;
  });

  return bot;
}

/** Choose the simplest legal move that keeps the game advancing. */
function decide(bot: Bot, game: GameView): GameAction | null {
  const me = game.players.find((p) => p.id === bot.playerId);
  if (!me) return null;

  // Discarding is not gated on whose turn it is.
  if (game.turnPhase === 'discard' && game.pendingDiscards.includes(bot.playerId)) {
    const required = discardCountFor(me, game.settings.discardLimit);
    const bundle: Partial<ResourceCounts> = {};
    let left = required;
    for (const r of RESOURCES) {
      const take = Math.min(left, me.resources[r]);
      if (take > 0) bundle[r] = take;
      left -= take;
      if (left === 0) break;
    }
    return { type: 'discard', resources: bundle };
  }

  // A live offer from someone else: decline so the table does not stall.
  if (game.trade && game.trade.from !== bot.playerId && !game.trade.declinedBy.includes(bot.playerId)) {
    return { type: 'respondTrade', accept: false };
  }

  if (actingPlayerId(game) !== bot.playerId) return null;

  switch (game.turnPhase) {
    case 'setupSettlement': {
      const spots = legalSetupSettlements(game);
      return spots.length ? { type: 'placeSetupSettlement', vertex: pick(spots) } : null;
    }
    case 'setupRoad': {
      const spots = legalSetupRoads(game);
      return spots.length ? { type: 'placeSetupRoad', edge: pick(spots) } : null;
    }
    case 'roll':
      return { type: 'rollDice' };
    case 'moveRobber': {
      const hexes = Object.keys(game.board.hexes).filter((h) => h !== game.robber);
      return { type: 'moveRobber', hex: pick(hexes) };
    }
    case 'steal':
      return { type: 'steal', target: game.stealCandidates[0] ?? null };
    case 'specialBuild':
    case 'main': {
      // Free roads owed by a Road Building card must be placed first.
      if (game.freeRoads > 0) {
        const roads = legalRoads(game, bot.playerId);
        if (roads.length) return { type: 'buildRoad', edge: pick(roads) };
      }

      // Upgrade, settle, then extend — a crude but legal build priority.
      if (canAfford(me.resources, costOf('city')) && me.pieces.cities > 0) {
        const spots = legalCities(game, bot.playerId);
        if (spots.length) return { type: 'buildCity', vertex: pick(spots) };
      }
      if (canAfford(me.resources, costOf('settlement')) && me.pieces.settlements > 0) {
        const spots = legalSettlements(game, bot.playerId);
        if (spots.length) return { type: 'buildSettlement', vertex: pick(spots) };
      }
      if (canAfford(me.resources, costOf('road')) && me.pieces.roads > 0 && Math.random() < 0.7) {
        const spots = legalRoads(game, bot.playerId);
        if (spots.length) return { type: 'buildRoad', edge: pick(spots) };
      }
      if (canAfford(me.resources, costOf('devCard')) && game.devDeck.length > 0 && Math.random() < 0.5) {
        return { type: 'buyDevCard' };
      }

      // Play a knight now and then so Largest Army actually gets contested.
      const knight = me.devCards.find((c) => c.type === 'knight' && !c.played && c.boughtOnTurn < game.turn);
      if (knight && !game.playedDevCardThisTurn && game.turnPhase === 'main' && Math.random() < 0.4) {
        return { type: 'playKnight' };
      }

      return game.turnPhase === 'specialBuild' ? { type: 'specialBuildPass' } : { type: 'endTurn' };
    }
    default:
      return null;
  }
}

async function think(bot: Bot): Promise<void> {
  const game = bot.view;
  if (bot.busy || !game || game.phase === 'finished') return;
  // One action per state version. Without this the poll fires again before the
  // next broadcast lands and the bot repeats a move the server has moved past.
  if (game.version === bot.actedOn) return;

  const action = decide(bot, game);
  if (!action) return;

  bot.busy = true;
  bot.actedOn = game.version;
  try {
    await wait(DELAY);
    // Re-check against the newest view: the situation may have moved on while
    // we were pausing, and acting on a stale decision just draws a rejection.
    if (bot.view?.version === game.version) {
      bot.socket.emit('game:action', action);
    }
  } finally {
    bot.busy = false;
  }
}

async function main(): Promise<void> {
  console.log(`Spawning ${COUNT} bots against ${URL}${JOIN_CODE ? ` (joining ${JOIN_CODE})` : ''}`);

  for (let i = 0; i < COUNT; i++) {
    const bot = await spawn(NAMES[i % NAMES.length] + (i >= NAMES.length ? `-${i}` : ''), i);
    bots.push(bot);
    console.log(`  + ${bot.name} seated`);
    await wait(120);
  }

  console.log(`Room code: ${roomCode}`);

  if (AUTOSTART) {
    await wait(400);
    if (VP) {
      bots[0].socket.emit('room:settings', { victoryPoints: Number(VP) });
      console.log(`  > victory target set to ${VP}`);
      await wait(300);
    }
    bots[0].socket.emit('room:start', (ack) => {
      if (ack && !ack.ok) console.log(`  ! start failed: ${ack.error}`);
      else console.log('  > game started');
    });
  } else {
    console.log('  Waiting for the human host to start the game.');
  }

  // Drive every bot off its latest view on a fixed tick. Polling rather than
  // reacting means no state update can be missed, so the table cannot wedge.
  setInterval(() => {
    for (const bot of bots) void think(bot);
  }, Math.max(30, DELAY));

  // Progress line every few turns, so a stalled table is obvious rather than
  // looking identical to a quiet one.
  let reportedTurn = 0;
  bots[0].socket.on('game:state', (view) => {
    if (view.phase === 'playing' && view.turn >= reportedTurn + 5) {
      reportedTurn = view.turn;
      const best = [...view.players].sort((a, b) => b.publicVictoryPoints - a.publicVictoryPoints)[0];
      console.log(
        `  turn ${String(view.turn).padStart(3)} · leader ${best.name} ${best.publicVictoryPoints} VP · deck ${view.devDeck.length}`,
      );
    }
  });

  // Report the finish so a scripted run has something to assert on.
  bots[0].socket.on('game:state', (view) => {
    if (view.phase === 'finished') {
      const winner = view.players.find((p) => p.id === view.winner);
      console.log(`\nGame over on turn ${view.turn}: ${winner?.name} wins.`);
      console.log(
        view.players
          .map((p) => `  ${p.name.padEnd(10)} ${String(p.victoryPoints ?? p.publicVictoryPoints).padStart(2)} VP`)
          .join('\n'),
      );
      process.exit(0);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
