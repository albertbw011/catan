import type { Board, GameState, LogEntry, Player } from './types';
import { emptyResources } from './config';
import { publicVictoryPoints, totalVictoryPoints } from './rules';

/**
 * Per-player redaction.
 *
 * The server holds one authoritative `GameState` and derives one `GameView` per
 * connected socket. Anything a player could not see at a physical table is
 * removed here rather than merely hidden in the UI — an opponent's hand, the
 * order of the development deck, and which specific card a robber stole are
 * never serialised to a client that has no right to them.
 */

export interface PlayerView extends Player {
  /** Number of resource cards held. Exact composition is hidden for opponents. */
  resourceCount: number;
  /** Unplayed development cards in hand, including victory point cards. */
  devCardCount: number;
  /** Points anyone can count from the board. */
  publicVictoryPoints: number;
  /** True total including hidden victory point cards — only ever set for the viewer. */
  victoryPoints: number | null;
}

export interface GameView extends Omit<GameState, 'players' | 'devDeck'> {
  players: PlayerView[];
  /** Only the size of the deck crosses the wire, never its contents or order. */
  devDeck: { length: number };
  /** Who this view was built for; `null` for spectators. */
  viewerId: string | null;
}

/**
 * What actually goes over the socket.
 *
 * The board makes up ~93% of a serialised view (42 KB of 46 KB on a 37-tile,
 * 8-player game) and never changes once generated, so re-sending it on every
 * dice roll and build-window pass is pure waste. It is sent once per client per
 * board; afterwards `board` is omitted and the client re-attaches its cached
 * copy, keyed by `boardId`.
 */
export interface GameStatePayload extends Omit<GameView, 'board'> {
  board?: Board;
}

/** Drop the board from a view for a client that already has this `boardId`. */
export function withoutBoard(view: GameView): GameStatePayload {
  const { board, ...rest } = view;
  void board;
  return rest;
}

function redactLog(entries: LogEntry[], viewerId: string | null): LogEntry[] {
  return entries.map((entry) => {
    // A steal reveals the resource only to the thief and the victim.
    if (entry.type === 'steal' && entry.meta) {
      const involved = entry.playerId === viewerId || entry.meta.victim === viewerId;
      if (!involved) {
        const { resource, ...rest } = entry.meta as Record<string, unknown> & { resource?: unknown };
        void resource;
        return { ...entry, meta: rest };
      }
    }
    return entry;
  });
}

function redactPlayer(state: GameState, player: Player, viewerId: string | null): PlayerView {
  const isSelf = player.id === viewerId;
  const unplayed = player.devCards.filter((c) => !c.played);

  return {
    ...player,
    // Opponents' resources are replaced with zeroes, not merely omitted, so a
    // client that reads the wrong field shows an empty hand rather than a leak.
    resources: isSelf ? { ...player.resources } : emptyResources(),
    devCards: isSelf ? player.devCards.map((c) => ({ ...c })) : [],
    resourceCount: Object.values(player.resources).reduce((a, b) => a + b, 0),
    devCardCount: unplayed.length,
    publicVictoryPoints: publicVictoryPoints(state, player.id),
    victoryPoints: isSelf ? totalVictoryPoints(state, player.id) : null,
  };
}

export function redactStateFor(state: GameState, viewerId: string | null): GameView {
  const { players, devDeck, log, ...rest } = state;

  return {
    ...rest,
    players: players.map((p) => redactPlayer(state, p, viewerId)),
    devDeck: { length: devDeck.length },
    log: redactLog(log, viewerId),
    viewerId,
  };
}

/**
 * Once the game is over every hand is revealed, exactly as players would flip
 * their cards face up at the table.
 */
export function revealedStateFor(state: GameState, viewerId: string | null): GameView {
  const view = redactStateFor(state, viewerId);
  view.players = state.players.map((p) => ({
    ...p,
    resources: { ...p.resources },
    devCards: p.devCards.map((c) => ({ ...c })),
    resourceCount: Object.values(p.resources).reduce((a, b) => a + b, 0),
    devCardCount: p.devCards.filter((c) => !c.played).length,
    publicVictoryPoints: publicVictoryPoints(state, p.id),
    victoryPoints: totalVictoryPoints(state, p.id),
  }));
  return view;
}
