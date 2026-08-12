import { randomUUID } from 'node:crypto';
import type { GameSettings, GameState } from '../shared/types';
import type { ChatMessage, LobbyPlayer, RoomView } from '../shared/protocol';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../shared/protocol';
import {
  applyAction,
  createGame,
  defaultSettings,
  endGameEarly,
  forceDiscard,
  forceSpecialBuildPass,
  type GameAction,
  type SeatSpec,
} from '../shared/engine';
import { boardConfigFor, MAX_PLAYERS, MIN_PLAYERS, PLAYER_COLORS } from '../shared/config';
import { createRng, randomSeed, type Rng } from '../shared/rng';
import { actingPlayerId, discardCountFor, playerById } from '../shared/rules';

/**
 * In-memory room registry.
 *
 * A seat is identified by a secret token the server issues on join and the
 * client keeps in localStorage. Sockets come and go — a refresh, a tunnel drop,
 * a phone locking — but the seat and everything in its hand persists until the
 * room is reaped, which is what makes "rejoin and carry on" work.
 */

export interface Seat {
  id: string;
  token: string;
  name: string;
  colorIndex: number;
  socketId: string | null;
  connected: boolean;
  disconnectedAt: number | null;
}

export interface Room {
  code: string;
  hostId: string;
  seats: Seat[];
  settings: GameSettings;
  /**
   * Settings the host has explicitly chosen.
   *
   * Defaults track the seat count, so they have to be recomputed whenever
   * someone joins or leaves — but recomputing must not throw away a deliberate
   * choice. Anything in here is re-applied on top of the fresh defaults.
   */
  overrides: Partial<GameSettings>;
  state: GameState | null;
  rng: Rng;
  chat: ChatMessage[];
  createdAt: number;
  lastActivity: number;
}

/** How long a disconnected player blocks the table before the server plays for them. */
const AUTOPLAY_GRACE_MS = 45_000;
const AUTO_DISCARD_GRACE_MS = 20_000;
/** Rooms with nobody connected are reaped after this long. */
export const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_CHAT = 100;

export type Broadcast = (room: Room) => void;

export class RoomStore {
  private rooms = new Map<string, Room>();

  constructor(private readonly onChange: Broadcast) {}

  get size(): number {
    return this.rooms.size;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  private newCode(): string {
    for (let attempt = 0; attempt < 500; attempt++) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    // Fall back to a longer code rather than ever colliding.
    return randomUUID().slice(0, 8).toUpperCase();
  }

  private nextColour(room: Room): number {
    const taken = new Set(room.seats.map((s) => s.colorIndex));
    for (let i = 0; i < PLAYER_COLORS.length; i++) if (!taken.has(i)) return i;
    return 0;
  }

  private makeSeat(room: Room, name: string): Seat {
    return {
      id: randomUUID(),
      token: randomUUID(),
      name: sanitiseName(name),
      colorIndex: this.nextColour(room),
      socketId: null,
      connected: false,
      disconnectedAt: null,
    };
  }

  create(name: string, socketId: string, seed?: string): { room: Room; seat: Seat } {
    const code = this.newCode();
    const room: Room = {
      code,
      hostId: '',
      seats: [],
      settings: defaultSettings(MIN_PLAYERS, seed || randomSeed()),
      overrides: {},
      state: null,
      rng: createRng(randomSeed()),
      chat: [],
      createdAt: Date.now(),
      lastActivity: Date.now(),
    };

    const seat = this.makeSeat(room, name);
    seat.socketId = socketId;
    seat.connected = true;
    room.seats.push(seat);
    room.hostId = seat.id;

    this.rooms.set(code, room);
    this.resyncSettings(room);
    return { room, seat };
  }

  /**
   * Join by code. A matching token reclaims the existing seat (reconnect);
   * otherwise a new seat is created, which is only allowed before the game
   * starts and while there is room at the table.
   */
  join(
    code: string,
    name: string,
    socketId: string,
    token?: string,
  ): { ok: true; room: Room; seat: Seat } | { ok: false; error: string } {
    const room = this.get(code);
    if (!room) return { ok: false, error: 'No game with that code.' };

    if (token) {
      const existing = room.seats.find((s) => s.token === token);
      if (existing) {
        existing.socketId = socketId;
        existing.connected = true;
        existing.disconnectedAt = null;
        if (name.trim()) existing.name = sanitiseName(name);
        this.syncNames(room);
        room.lastActivity = Date.now();
        return { ok: true, room, seat: existing };
      }
    }

    if (room.state && room.state.phase !== 'lobby') {
      return { ok: false, error: 'That game has already started.' };
    }
    if (room.seats.length >= MAX_PLAYERS) {
      return { ok: false, error: `That game is full (${MAX_PLAYERS} players).` };
    }

    const seat = this.makeSeat(room, name);
    seat.socketId = socketId;
    seat.connected = true;
    room.seats.push(seat);
    this.resyncSettings(room);
    room.lastActivity = Date.now();
    return { ok: true, room, seat };
  }

  /**
   * Keep host-visible defaults in step with the seat count, so adding a fifth
   * player switches the board and turns the special build phase on without the
   * host having to know the rule exists.
   */
  private resyncSettings(room: Room): void {
    if (room.state) return;
    const fresh = defaultSettings(room.seats.length, room.settings.seed);
    // Host choices win over the seat-count defaults, so a friend joining the
    // lobby never silently undoes something the host deliberately set.
    room.settings = { ...fresh, ...room.overrides, seed: room.settings.seed };
  }

  private syncNames(room: Room): void {
    if (!room.state) return;
    for (const seat of room.seats) {
      const player = playerById(room.state, seat.id);
      if (player) {
        player.name = seat.name;
        player.connected = seat.connected;
        player.isHost = seat.id === room.hostId;
      }
    }
  }

  rename(room: Room, seatId: string, name: string): void {
    const seat = room.seats.find((s) => s.id === seatId);
    if (!seat) return;
    seat.name = sanitiseName(name);
    this.syncNames(room);
  }

  /**
   * Apply a host settings change.
   *
   * Pacing settings — the special build phase and its timer — carry no rules
   * consequences, and you only find out whether the window is the right length
   * once you are playing. So those stay editable mid-game; everything that
   * changes how the game is scored or dealt is locked once it starts.
   */
  updateSettings(room: Room, seatId: string, patch: Partial<GameSettings>): string | null {
    if (room.hostId !== seatId) return 'Only the host can change settings.';

    const running = !!room.state && room.state.phase !== 'lobby';
    const next: GameSettings = { ...room.settings };
    const applied: Partial<GameSettings> = {};

    if (typeof patch.specialBuildPhase === 'boolean') {
      next.specialBuildPhase = patch.specialBuildPhase;
      applied.specialBuildPhase = next.specialBuildPhase;
    }
    if (typeof patch.specialBuildSeconds === 'number') {
      next.specialBuildSeconds = clamp(Math.round(patch.specialBuildSeconds), 0, 120);
      applied.specialBuildSeconds = next.specialBuildSeconds;
    }

    if (running) {
      // Reject an attempt to change a locked setting rather than silently ignore it.
      const locked = (['victoryPoints', 'discardLimit', 'seed'] as const).filter(
        (key) => patch[key] !== undefined,
      );
      if (locked.length > 0) {
        return 'Only the build window can be changed once the game has started.';
      }
    } else {
      if (typeof patch.victoryPoints === 'number') {
        next.victoryPoints = clamp(Math.round(patch.victoryPoints), 5, 20);
        applied.victoryPoints = next.victoryPoints;
      }
      if (typeof patch.discardLimit === 'number') {
        next.discardLimit = clamp(Math.round(patch.discardLimit), 5, 20);
        applied.discardLimit = next.discardLimit;
      }
      if (typeof patch.seed === 'string' && patch.seed.trim()) {
        next.seed = patch.seed.trim().slice(0, 32);
        applied.seed = next.seed;
      }
    }

    room.settings = next;
    // Remember the choice so a later join/leave cannot reset it to a default.
    room.overrides = { ...room.overrides, ...applied };

    // A running game holds its own copy of the settings; keep it in step. The
    // new duration takes effect at the next window, not the one already open.
    if (room.state) room.state.settings = { ...room.state.settings, ...applied };

    room.lastActivity = Date.now();
    return null;
  }

  start(room: Room, seatId: string): string | null {
    if (room.hostId !== seatId) return 'Only the host can start the game.';
    if (room.state && room.state.phase !== 'lobby') return 'The game is already running.';
    if (room.seats.length < MIN_PLAYERS) return `You need at least ${MIN_PLAYERS} players.`;

    const specs: SeatSpec[] = room.seats.map((s) => ({
      id: s.id,
      name: s.name,
      colorIndex: s.colorIndex,
      isHost: s.id === room.hostId,
    }));

    room.state = createGame(room.code, specs, { ...room.settings });
    room.rng = createRng(`${room.settings.seed}:play:${Date.now()}`);
    this.syncNames(room);
    room.lastActivity = Date.now();
    return null;
  }

  /** Host stops a game in progress. Standings stand; nobody wins. */
  endGame(room: Room, seatId: string): string | null {
    if (room.hostId !== seatId) return 'Only the host can end the game.';
    if (!room.state || room.state.phase === 'lobby') return 'No game is running.';
    if (room.state.phase === 'finished') return 'The game is already over.';

    room.state = endGameEarly(room.state, seatId);
    room.lastActivity = Date.now();
    return null;
  }

  rematch(room: Room, seatId: string): string | null {
    if (room.hostId !== seatId) return 'Only the host can start a rematch.';
    room.state = null;
    room.settings = { ...room.settings, seed: randomSeed() };
    this.resyncSettings(room);
    room.lastActivity = Date.now();
    return null;
  }

  kick(room: Room, seatId: string, targetId: string): string | null {
    if (room.hostId !== seatId) return 'Only the host can remove players.';
    if (targetId === seatId) return 'You cannot remove yourself.';
    if (room.state && room.state.phase !== 'lobby') return 'You cannot remove players mid-game.';
    room.seats = room.seats.filter((s) => s.id !== targetId);
    this.resyncSettings(room);
    return null;
  }

  /** Apply a game action on behalf of a seat. Returns an error string or null. */
  act(room: Room, seatId: string, action: GameAction): string | null {
    if (!room.state) return 'The game has not started.';
    const result = applyAction(room.state, seatId, action, room.rng);
    if (!result.ok) return result.error;
    room.state = result.state;
    room.lastActivity = Date.now();
    return null;
  }

  chat(room: Room, seatId: string, text: string): ChatMessage | null {
    const seat = room.seats.find((s) => s.id === seatId);
    const trimmed = text.trim().slice(0, 300);
    if (!seat || !trimmed) return null;
    const message: ChatMessage = {
      id: randomUUID(),
      playerId: seat.id,
      name: seat.name,
      colorIndex: seat.colorIndex,
      text: trimmed,
      at: Date.now(),
    };
    room.chat.push(message);
    if (room.chat.length > MAX_CHAT) room.chat.splice(0, room.chat.length - MAX_CHAT);
    room.lastActivity = Date.now();
    return message;
  }

  /** Mark a socket gone. In the lobby the seat is released; mid-game it is held. */
  disconnect(socketId: string): Room | null {
    for (const room of this.rooms.values()) {
      const seat = room.seats.find((s) => s.socketId === socketId);
      if (!seat) continue;

      seat.socketId = null;
      seat.connected = false;
      seat.disconnectedAt = Date.now();

      const inLobby = !room.state || room.state.phase === 'lobby';
      if (inLobby) {
        room.seats = room.seats.filter((s) => s.id !== seat.id);
        if (room.hostId === seat.id && room.seats.length > 0) room.hostId = room.seats[0].id;
        this.resyncSettings(room);
      } else {
        this.syncNames(room);
      }

      if (room.seats.length === 0 && inLobby) this.rooms.delete(room.code);
      return room;
    }
    return null;
  }

  leave(room: Room, seatId: string): void {
    const seat = room.seats.find((s) => s.id === seatId);
    if (!seat) return;
    if (!room.state || room.state.phase === 'lobby') {
      room.seats = room.seats.filter((s) => s.id !== seatId);
      if (room.hostId === seatId && room.seats.length > 0) room.hostId = room.seats[0].id;
      this.resyncSettings(room);
      if (room.seats.length === 0) this.rooms.delete(room.code);
    } else {
      seat.connected = false;
      seat.socketId = null;
      seat.disconnectedAt = Date.now();
      this.syncNames(room);
    }
  }

  /**
   * Periodic housekeeping: expire special build windows, cover for players who
   * have dropped, and reap dead rooms.
   *
   * Without this a single disconnected player freezes the table for everyone —
   * which at eight players means seven people waiting on one closed laptop.
   */
  tick(): void {
    const now = Date.now();

    for (const room of [...this.rooms.values()]) {
      const everyoneGone = room.seats.every((s) => !s.connected);
      if (everyoneGone && now - room.lastActivity > ROOM_TTL_MS) {
        this.rooms.delete(room.code);
        continue;
      }

      if (!room.state || room.state.phase === 'lobby' || room.state.phase === 'finished') continue;

      let state = room.state;
      let changed = false;
      const dropped = (seat: Seat, grace: number) =>
        !seat.connected && now - (seat.disconnectedAt ?? now) > grace;

      // 1. Special build windows expire on their own clock.
      if (state.turnPhase === 'specialBuild' && state.specialBuildDeadline && now > state.specialBuildDeadline) {
        state = forceSpecialBuildPass(state);
        changed = true;
      }

      // 2. A dropped player must not hold up everyone else's discard.
      if (state.turnPhase === 'discard') {
        for (const id of [...state.pendingDiscards]) {
          const seat = room.seats.find((s) => s.id === id);
          if (seat && dropped(seat, AUTO_DISCARD_GRACE_MS)) {
            state = forceDiscard(state, id, room.rng);
            changed = true;
          }
        }
      }

      room.state = state;

      // 3. Play a minimal turn for someone who has been gone too long.
      const actingId = actingPlayerId(state);
      const actingSeat = room.seats.find((s) => s.id === actingId);
      if (actingSeat && dropped(actingSeat, AUTOPLAY_GRACE_MS) && this.autoPlay(room, actingSeat.id)) {
        changed = true;
      }

      if (changed) {
        room.lastActivity = now;
        this.onChange(room);
      }
    }
  }

  /**
   * The smallest legal move that keeps the game moving for an absent player:
   * place, roll, rob, or pass — never spend their resources or trade for them.
   */
  private autoPlay(room: Room, seatId: string): boolean {
    const state = room.state;
    if (!state) return false;

    const attempt = (action: GameAction) => this.act(room, seatId, action) === null;

    switch (state.turnPhase) {
      case 'roll':
        return attempt({ type: 'rollDice' });
      case 'main':
        return attempt({ type: 'endTurn' });
      case 'specialBuild':
        return attempt({ type: 'specialBuildPass' });
      case 'moveRobber': {
        const target = Object.keys(state.board.hexes).find((h) => h !== state.robber);
        return target ? attempt({ type: 'moveRobber', hex: target }) : false;
      }
      case 'steal':
        return attempt({ type: 'steal', target: state.stealCandidates[0] ?? null });
      case 'discard': {
        const player = playerById(state, seatId);
        if (!player || discardCountFor(player, state.settings.discardLimit) === 0) return false;
        room.state = forceDiscard(state, seatId, room.rng);
        return true;
      }
      case 'setupSettlement':
      case 'setupRoad':
        // Setup placements shape the whole game; leave those for the real player.
        return false;
    }
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export function roomView(room: Room): RoomView {
  const config = boardConfigFor(Math.max(MIN_PLAYERS, room.seats.length));
  const players: LobbyPlayer[] = room.seats.map((s) => ({
    id: s.id,
    name: s.name,
    colorIndex: s.colorIndex,
    connected: s.connected,
    isHost: s.id === room.hostId,
  }));

  return {
    code: room.code,
    phase: room.state ? (room.state.phase === 'finished' ? 'finished' : 'playing') : 'lobby',
    players,
    settings: room.settings,
    boardLabel: config.label,
    boardTiles: config.rows.reduce((a, b) => a + b, 0),
    maxPlayers: MAX_PLAYERS,
    hostId: room.hostId,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Strip control characters and cap the length; names are shown to everyone. */
export function sanitiseName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .slice(0, 18);
  return cleaned || 'Settler';
}
