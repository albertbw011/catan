import type { GameSettings } from './types';
import type { GameAction } from './engine';
import type { GameStatePayload } from './view';

/**
 * The socket contract, shared verbatim by both ends.
 *
 * Typing the event maps means a renamed payload field is a compile error in the
 * server *and* the client rather than a silent runtime mismatch, which is the
 * usual way real-time games rot.
 */

export interface LobbyPlayer {
  id: string;
  name: string;
  colorIndex: number;
  connected: boolean;
  isHost: boolean;
}

export interface RoomView {
  code: string;
  phase: 'lobby' | 'playing' | 'finished';
  players: LobbyPlayer[];
  settings: GameSettings;
  /** Which board the current player count will produce, e.g. "Large (30 tiles)". */
  boardLabel: string;
  boardTiles: number;
  maxPlayers: number;
  hostId: string;
}

export interface ChatMessage {
  id: string;
  playerId: string;
  name: string;
  colorIndex: number;
  text: string;
  at: number;
}

/** Returned to a client on create/join so it can persist its seat. */
export type JoinResult =
  | { ok: true; code: string; playerId: string; token: string }
  | { ok: false; error: string };

export type Ack = { ok: true } | { ok: false; error: string };

export interface ServerToClientEvents {
  'room:update': (room: RoomView) => void;
  /** `board` is present only the first time a client sees a given `boardId`. */
  'game:state': (payload: GameStatePayload) => void;
  'game:error': (payload: { message: string }) => void;
  'chat:message': (message: ChatMessage) => void;
  'chat:history': (messages: ChatMessage[]) => void;
  'room:closed': (payload: { reason: string }) => void;
}

export interface ClientToServerEvents {
  'room:create': (
    payload: { name: string; seed?: string },
    ack: (result: JoinResult) => void,
  ) => void;
  'room:join': (
    payload: { code: string; name: string; token?: string },
    ack: (result: JoinResult) => void,
  ) => void;
  'room:settings': (payload: Partial<GameSettings>, ack?: (result: Ack) => void) => void;
  'room:start': (ack?: (result: Ack) => void) => void;
  'room:rematch': (ack?: (result: Ack) => void) => void;
  /** Host stops a game in progress; resolves to standings, not a win. */
  'room:endGame': (ack?: (result: Ack) => void) => void;
  'room:kick': (payload: { playerId: string }, ack?: (result: Ack) => void) => void;
  'room:leave': () => void;
  'game:action': (action: GameAction, ack?: (result: Ack) => void) => void;
  /**
   * Safety valve: a client that receives a boardless payload but has no cached
   * board asks for a full one. Should never fire in normal operation, but it
   * means a desynced client recovers instead of sitting on a blank screen.
   */
  'game:resync': () => void;
  'chat:send': (payload: { text: string }) => void;
}

/** Room codes are short, unambiguous, and safe to read aloud over voice chat. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 4;
