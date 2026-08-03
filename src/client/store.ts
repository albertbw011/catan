import { create } from 'zustand';
import { io, type Socket } from 'socket.io-client';
import type {
  ChatMessage,
  ClientToServerEvents,
  JoinResult,
  RoomView,
  ServerToClientEvents,
} from '@shared/protocol';
import type { GameAction } from '@shared/engine';
import type { GameView } from '@shared/view';
import type { GameSettings } from '@shared/types';

/**
 * Client state and transport.
 *
 * The client is deliberately dumb about rules: it holds whatever view the server
 * last sent and forwards intents. It never mutates game state locally, so there
 * is no reconciliation logic to get wrong and no way for two players to see
 * different boards.
 */

type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const STORAGE_KEY = 'settlers.session';

interface StoredSession {
  code: string;
  playerId: string;
  token: string;
}

function loadSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}

function saveSession(session: StoredSession | null): void {
  try {
    if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private browsing — reconnect just won't survive a refresh */
  }
}

export interface Toast {
  id: number;
  text: string;
}

interface AppState {
  socket: GameSocket | null;
  connected: boolean;
  /** Set while a create/join request is in flight. */
  busy: boolean;
  /** Blocking error shown on the entry screen. */
  entryError: string | null;
  room: RoomView | null;
  game: GameView | null;
  chat: ChatMessage[];
  playerId: string | null;
  toasts: Toast[];
  /** True while we are silently re-claiming a seat after a refresh. */
  resuming: boolean;

  connect: () => void;
  createRoom: (name: string, seed?: string) => Promise<void>;
  joinRoom: (code: string, name: string) => Promise<void>;
  resume: () => void;
  leave: () => void;
  updateSettings: (patch: Partial<GameSettings>) => void;
  startGame: () => void;
  rematch: () => void;
  endGame: () => void;
  kick: (playerId: string) => void;
  send: (action: GameAction) => void;
  sendChat: (text: string) => void;
  toast: (text: string) => void;
  dismissToast: (id: number) => void;
}

let toastId = 0;

export const useStore = create<AppState>((set, get) => ({
  socket: null,
  connected: false,
  busy: false,
  entryError: null,
  room: null,
  game: null,
  chat: [],
  playerId: null,
  toasts: [],
  resuming: false,

  connect: () => {
    if (get().socket) return;

    // Same origin in production; the Vite dev server proxies /socket.io.
    const socket: GameSocket = io({ transports: ['websocket', 'polling'] });

    socket.on('connect', () => {
      set({ connected: true });
      // A reconnect after a dropped link should silently reclaim our seat.
      const session = loadSession();
      if (session && get().playerId) get().resume();
    });

    socket.on('disconnect', () => set({ connected: false }));
    socket.on('room:update', (room) => set({ room }));
    socket.on('game:state', (payload) =>
      set((prev) => {
        // Ignore anything older than what we already have; broadcasts can race.
        if (prev.game && payload.version < prev.game.version) return prev;

        // The board arrives once per board and is omitted from later updates,
        // so re-attach the cached copy. Components always see a complete view.
        const cached = prev.game?.boardId === payload.boardId ? prev.game.board : undefined;
        const board = payload.board ?? cached;
        if (!board) {
          // Boardless update for a board we've never seen. Shouldn't happen —
          // ask for a full push rather than render nothing.
          socket.emit('game:resync');
          return prev;
        }

        const game: GameView = { ...payload, board };
        return { game };
      }),
    );
    socket.on('game:error', ({ message }) => get().toast(message));
    socket.on('chat:message', (message) =>
      set((prev) => ({ chat: [...prev.chat, message].slice(-100) })),
    );
    socket.on('chat:history', (messages) => set({ chat: messages }));
    socket.on('room:closed', ({ reason }) => {
      saveSession(null);
      set({ room: null, game: null, playerId: null, entryError: reason });
    });

    set({ socket });
  },

  createRoom: async (name, seed) => {
    const socket = get().socket;
    if (!socket) return;
    set({ busy: true, entryError: null });

    const result = await new Promise<JoinResult>((resolve) => {
      socket.emit('room:create', { name, seed }, resolve);
    });

    if (!result.ok) {
      set({ busy: false, entryError: result.error });
      return;
    }
    saveSession({ code: result.code, playerId: result.playerId, token: result.token });
    set({ busy: false, playerId: result.playerId, chat: [] });
  },

  joinRoom: async (code, name) => {
    const socket = get().socket;
    if (!socket) return;
    set({ busy: true, entryError: null });

    const stored = loadSession();
    const token = stored?.code === code.toUpperCase() ? stored.token : undefined;

    const result = await new Promise<JoinResult>((resolve) => {
      socket.emit('room:join', { code, name, token }, resolve);
    });

    if (!result.ok) {
      // A stale token for this room is worse than none — clear it and let the
      // player join as somebody new next time.
      if (token) saveSession(null);
      set({ busy: false, entryError: result.error });
      return;
    }
    saveSession({ code: result.code, playerId: result.playerId, token: result.token });
    set({ busy: false, playerId: result.playerId });
  },

  /** Re-claim a stored seat, used on page load and after a socket reconnect. */
  resume: () => {
    const socket = get().socket;
    const session = loadSession();
    if (!socket || !session) return;
    set({ resuming: true });

    socket.emit('room:join', { code: session.code, name: '', token: session.token }, (result) => {
      if (result.ok) {
        saveSession({ code: result.code, playerId: result.playerId, token: result.token });
        set({ playerId: result.playerId, resuming: false });
      } else {
        saveSession(null);
        set({ resuming: false, room: null, game: null, playerId: null });
      }
    });
  },

  leave: () => {
    get().socket?.emit('room:leave');
    saveSession(null);
    set({ room: null, game: null, playerId: null, chat: [], entryError: null });
  },

  updateSettings: (patch) => get().socket?.emit('room:settings', patch),
  startGame: () => get().socket?.emit('room:start'),
  rematch: () => get().socket?.emit('room:rematch'),
  endGame: () => get().socket?.emit('room:endGame'),
  kick: (playerId) => get().socket?.emit('room:kick', { playerId }),
  send: (action) => get().socket?.emit('game:action', action),
  sendChat: (text) => get().socket?.emit('chat:send', { text }),

  toast: (text) => {
    const id = ++toastId;
    set((prev) => ({ toasts: [...prev.toasts, { id, text }] }));
    setTimeout(() => get().dismissToast(id), 4000);
  },

  dismissToast: (id) => set((prev) => ({ toasts: prev.toasts.filter((t) => t.id !== id) })),
}));

export function hasStoredSession(): boolean {
  return loadSession() !== null;
}

export function storedCode(): string {
  return loadSession()?.code ?? '';
}

/** Convenience selector: the viewer's own player record, or null. */
export function useSelf(): GameView['players'][number] | null {
  return useStore((s) => {
    if (!s.game || !s.playerId) return null;
    return s.game.players.find((p) => p.id === s.playerId) ?? null;
  });
}
