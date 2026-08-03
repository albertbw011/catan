import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '../shared/protocol';
import { redactStateFor, revealedStateFor, withoutBoard } from '../shared/view';
import { RoomStore, roomView, type Room } from './rooms';

/**
 * One Express process serves the built client and owns every game.
 *
 * The server is the only place a `GameState` is ever mutated. Clients send
 * intents; each connection receives a view redacted for that specific player.
 */

/**
 * `SERVER_PORT` wins over `PORT` so a dev launcher that exports `PORT` for the
 * Vite client cannot make the API try to bind the same socket. Hosting
 * platforms only ever set `PORT`, so production picks it up unchanged.
 */
const PORT = Number(process.env.SERVER_PORT ?? process.env.PORT ?? 3001);
const CLIENT_DIR = path.resolve(__dirname, '../../client');

const app = express();
const server = http.createServer(app);

type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

const io = new Server<ClientToServerEvents, ServerToClientEvents>(server, {
  cors: {
    // Same-origin in production; the Vite dev server proxies here, so this is
    // only permissive for local development.
    origin: process.env.CORS_ORIGIN ?? true,
    credentials: true,
  },
  // A full 37-tile board view for eight players is well under this.
  maxHttpBufferSize: 1e6,
});

/** Which board each socket has already been sent, so we send it exactly once. */
const boardSent = new Map<string, string>();

/** Push the room's lobby view to everyone and a personalised game view to each seat. */
function broadcast(room: Room): void {
  const view = roomView(room);
  io.to(channel(room)).emit('room:update', view);

  const state = room.state;
  if (!state) return;
  const finished = state.phase === 'finished';

  for (const seat of room.seats) {
    if (!seat.socketId) continue;
    const socket = io.sockets.sockets.get(seat.socketId);
    if (!socket) continue;

    // Once the game ends every hand is revealed, as it would be at the table.
    const full = finished ? revealedStateFor(state, seat.id) : redactStateFor(state, seat.id);

    // The board is ~93% of the payload and never changes, so it goes out once
    // per client per board and is omitted from every update after that.
    const alreadyHas = boardSent.get(socket.id) === state.boardId;
    socket.emit('game:state', alreadyHas ? withoutBoard(full) : full);
    boardSent.set(socket.id, state.boardId);
  }
}

const rooms = new RoomStore(broadcast);

function channel(room: Room): string {
  return `room:${room.code}`;
}

/** Per-socket session, established on create/join. */
interface Session {
  code: string;
  seatId: string;
}
const sessions = new Map<string, Session>();

function sessionRoom(socket: GameSocket): { room: Room; seatId: string } | null {
  const session = sessions.get(socket.id);
  if (!session) return null;
  const room = rooms.get(session.code);
  if (!room) return null;
  if (!room.seats.some((s) => s.id === session.seatId)) return null;
  return { room, seatId: session.seatId };
}

function fail(socket: GameSocket, message: string): void {
  socket.emit('game:error', { message });
}

io.on('connection', (socket: GameSocket) => {
  socket.on('room:create', ({ name, seed }, ack) => {
    const { room, seat } = rooms.create(name ?? '', socket.id, seed);
    sessions.set(socket.id, { code: room.code, seatId: seat.id });
    socket.join(channel(room));
    ack?.({ ok: true, code: room.code, playerId: seat.id, token: seat.token });
    broadcast(room);
  });

  socket.on('room:join', ({ code, name, token }, ack) => {
    const result = rooms.join(String(code ?? '').toUpperCase(), name ?? '', socket.id, token);
    if (!result.ok) {
      ack?.({ ok: false, error: result.error });
      return;
    }
    const { room, seat } = result;
    sessions.set(socket.id, { code: room.code, seatId: seat.id });
    socket.join(channel(room));
    ack?.({ ok: true, code: room.code, playerId: seat.id, token: seat.token });
    socket.emit('chat:history', room.chat);
    broadcast(room);
  });

  socket.on('room:settings', (patch, ack) => {
    const ctx = sessionRoom(socket);
    if (!ctx) return ack?.({ ok: false, error: 'You are not in a game.' });
    const error = rooms.updateSettings(ctx.room, ctx.seatId, patch ?? {});
    if (error) {
      fail(socket, error);
      return ack?.({ ok: false, error });
    }
    ack?.({ ok: true });
    broadcast(ctx.room);
  });

  socket.on('room:start', (ack) => {
    const ctx = sessionRoom(socket);
    if (!ctx) return ack?.({ ok: false, error: 'You are not in a game.' });
    const error = rooms.start(ctx.room, ctx.seatId);
    if (error) {
      fail(socket, error);
      return ack?.({ ok: false, error });
    }
    ack?.({ ok: true });
    broadcast(ctx.room);
  });

  socket.on('room:endGame', (ack) => {
    const ctx = sessionRoom(socket);
    if (!ctx) return ack?.({ ok: false, error: 'You are not in a game.' });
    const error = rooms.endGame(ctx.room, ctx.seatId);
    if (error) {
      fail(socket, error);
      return ack?.({ ok: false, error });
    }
    ack?.({ ok: true });
    broadcast(ctx.room);
  });

  socket.on('room:rematch', (ack) => {
    const ctx = sessionRoom(socket);
    if (!ctx) return ack?.({ ok: false, error: 'You are not in a game.' });
    const error = rooms.rematch(ctx.room, ctx.seatId);
    if (error) {
      fail(socket, error);
      return ack?.({ ok: false, error });
    }
    ack?.({ ok: true });
    broadcast(ctx.room);
  });

  socket.on('room:kick', ({ playerId }, ack) => {
    const ctx = sessionRoom(socket);
    if (!ctx) return ack?.({ ok: false, error: 'You are not in a game.' });
    const error = rooms.kick(ctx.room, ctx.seatId, playerId);
    if (error) {
      fail(socket, error);
      return ack?.({ ok: false, error });
    }
    ack?.({ ok: true });
    broadcast(ctx.room);
  });

  socket.on('room:leave', () => {
    const ctx = sessionRoom(socket);
    sessions.delete(socket.id);
    if (!ctx) return;
    socket.leave(channel(ctx.room));
    rooms.leave(ctx.room, ctx.seatId);
    broadcast(ctx.room);
  });

  socket.on('game:action', (action, ack) => {
    const ctx = sessionRoom(socket);
    if (!ctx) return ack?.({ ok: false, error: 'You are not in a game.' });
    if (!action || typeof action.type !== 'string') {
      return ack?.({ ok: false, error: 'Malformed action.' });
    }

    // The seat id comes from the server-side session, never from the payload,
    // so a client cannot act on another player's behalf.
    const error = rooms.act(ctx.room, ctx.seatId, action);
    if (error) {
      fail(socket, error);
      return ack?.({ ok: false, error });
    }
    ack?.({ ok: true });
    broadcast(ctx.room);
  });

  socket.on('chat:send', ({ text }) => {
    const ctx = sessionRoom(socket);
    if (!ctx) return;
    const message = rooms.chat(ctx.room, ctx.seatId, String(text ?? ''));
    if (message) io.to(channel(ctx.room)).emit('chat:message', message);
  });

  socket.on('game:resync', () => {
    const ctx = sessionRoom(socket);
    if (!ctx) return;
    // Forget what we think this socket has, so the next push includes the board.
    boardSent.delete(socket.id);
    broadcast(ctx.room);
  });

  socket.on('disconnect', () => {
    sessions.delete(socket.id);
    boardSent.delete(socket.id);
    const room = rooms.disconnect(socket.id);
    if (room) broadcast(room);
  });
});

// Housekeeping: expire build windows, cover for dropped players, reap dead rooms.
setInterval(() => rooms.tick(), 3000).unref?.();

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, uptime: process.uptime() });
});

if (fs.existsSync(CLIENT_DIR)) {
  app.use(express.static(CLIENT_DIR));
  // SPA fallback so /join/ABCD deep links work on refresh.
  app.get('*', (_req, res) => {
    res.sendFile(path.join(CLIENT_DIR, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res
      .status(200)
      .send('API is running. Start the client with <code>npm run dev</code> or build it with <code>npm run build</code>.');
  });
}

server.listen(PORT, () => {
  const mode = fs.existsSync(CLIENT_DIR) ? 'serving built client' : 'API only (run Vite for the UI)';
  console.log(`Catan server listening on http://localhost:${PORT} — ${mode}`);
});
