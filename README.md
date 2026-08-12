# Settlers of the Isle

Real-time multiplayer Catan for **2–8 players** in the browser. No account, no install — the host shares a four-character code and everyone plays.

```bash
npm install
npm run dev          # http://localhost:5173
```

The server runs on `:3001` and Vite proxies WebSocket traffic to it. For production, `npm run build && npm start` serves everything from one Node process on `:3001`.

---

## How it scales to eight players

Catan officially stops at six. Three things change as seats fill up:

| Players | Board | Tiles | Victory target | Special build phase |
| ------- | ----- | ----: | -------------: | ------------------- |
| 2–4 | Standard | 19 | 10 | off |
| 5–6 | Large | 30 | 10 | on |
| 7–8 | Huge | 37 | 12 | on |

The 19- and 30-tile boards reproduce the retail base game and its 5–6 player extension exactly. The 37-tile board continues the same progression: its terrain holds the canonical 4:4:4:3:3 ratio precisely (8 lumber / 8 wool / 8 grain / 6 brick / 6 ore + 1 desert), which works out to **4.5 producing tiles per player at eight players — the same density a four-player game gets on the standard board**. Harbours keep the retail 5:4 specific-to-generic proportion at every size, so 2:1 ports stay just as scarce and contested on a big board.

Above four players the official **special building phase** turns on: after each turn, every other player gets a short window to build or buy a card. Without it the wait between your turns at eight players roughly doubles and the game stalls.

Two things keep that phase from becoming the new bottleneck:

- **Players who cannot afford anything are skipped entirely.** Trading and card play aren't allowed in a window, so someone who can't buy a piece they have a legal spot for has no decision to make — holding the table for their timer is pure dead time. If nobody can build, no window opens at all. Skipping is re-checked as the phase advances, because a settlement built ahead of you can take your last legal spot.
- **The window length is host-configurable, including mid-game** (default 25 seconds; 0 removes the timer). You only find out whether 25 is right once you're playing, so the control sits in the top bar during a game as well as in the lobby. It's pure pacing with no rules consequence, which is why it's the one setting that stays unlocked after the game starts — a new value applies from the next window.

All of this is host-adjustable in the lobby, but the defaults follow the seat count so nobody has to know the rules exist.

## What's implemented

Full base game: settlements, cities, roads, resource production, the robber and the 7-discard, harbours, bank trading, player-to-player trading, all five development cards, longest road, and largest army. No expansions.

A few rules that are easy to get wrong and are handled here:

- **Bank shortages.** If the bank cannot pay everyone owed a resource, nobody gets it — unless exactly one player is owed it, who then takes whatever remains.
- **Longest road** is a true longest *simple path* over your road graph, and an opponent's settlement breaks the chain: you may end a road there but not run through it. The holder keeps the card on a tie.
- **Development cards** cannot be played the turn they were bought, and only one per turn. A knight may be played *before* rolling.
- **Victory point cards** stay hidden until they win the game, and are revealed to everyone at the end.

The host can also **end a game early** from the top bar, for the common case where everyone has had enough before anyone reaches the target. It resolves to standings rather than a win — no winner is declared, every hand is revealed, and the leader is shown as "ahead". This is host authority rather than turn authority, so it deliberately sits outside `applyAction` and works whoever the game is waiting on, including a player who dropped mid-discard. A rematch afterwards keeps everyone seated and deals a new board.

## Architecture

```
src/shared/   Pure rules engine — board generation, legality, reducer. No I/O.
src/server/   Express + Socket.IO. Owns all state, validates every action.
src/client/   React + Vite. Renders the server's view, sends intents.
```

**The server is authoritative.** Clients send intents (`buildSettlement vertex_42`); the server runs the shared reducer and broadcasts a view redacted per player. The client imports the *same* legality predicates purely to grey out illegal buttons — it never computes game state, so there is no reconciliation logic and no way for two players to see different boards.

**Hidden information is removed, not just hidden.** `redactStateFor` strips opponents' hands, the development deck's contents and order, and the identity of a stolen card from everyone but the thief and the victim. A client is never sent data it has no right to.

**The board is sent once, not on every update.** It is ~82% of a serialised view (42 KB of 52 KB at eight players) and never changes after generation, so re-sending it on every dice roll and build-window pass was pure waste. The server tracks which `boardId` each socket has and omits `board` from subsequent pushes; the client re-attaches its cached copy so components still receive a complete `GameView`. Measured against a live server this cuts traffic ~78% over a short game and more over a long one. A client that somehow lacks the board emits `game:resync` and gets a full push, so the cache cannot wedge.

Two implementation notes worth knowing before editing:

- **Hex geometry is exact integer arithmetic.** Vertices live on a lattice where x is measured in units of `√3/2` and y in units of `1/2`, so a hex at axial `(q,r)` centres on `(2q+r, 3r)` and every corner is an integer pair. The corner shared by three hexes produces byte-identical ids no matter which hex computes it — no float drift, no epsilon comparisons. See `src/shared/hex.ts`.
- **Randomness is an explicit parameter.** `applyAction(state, playerId, action, rng)` is a pure function, so tests can script the RNG and assert exactly which card was stolen. Board generation is seeded, so a seed reproduces a board exactly.

## Reconnecting

A seat is identified by a server-issued token in `localStorage`, not by the socket id. Refresh, lose wifi, or close the laptop lid and your seat — hand, roads, turn position — is waiting. Sockets are just transport.

If someone drops for good, the server covers for them rather than freezing the table: special build windows expire, discards after a 7 are made at random after 20 seconds, and after 45 seconds it plays the minimum legal move (roll, rob, pass) to keep the game moving. It never spends their resources or trades on their behalf. Setup placements are never automated — they shape the whole game.

Two browser tabs on the same profile share `localStorage`, so they are the same seat. To test multiplayer locally, use a private window or the bot harness below.

## Testing

```bash
npm test          # 72 tests: board generation, rules engine, redaction
npm run typecheck
```

The board tests assert real invariants rather than snapshots — the standard board produces exactly 19 tiles, 54 intersections, and 72 paths (matching the retail board), no two red numbers ever touch, the coastline closes into a single loop, and no two harbours share an intersection.

### Bot harness

Drives a full table over the real socket protocol, so you can exercise eight players without eight browsers:

```bash
npx tsx scripts/bots.ts --count 8 --host
```

Or fill a room you are already sitting in, so you can play against seven bots:

```bash
npx tsx scripts/bots.ts --count 7 --join ABCD
```

Bots play legally but badly, so a full 12-point game takes a while. `--vp` lowers the target for a quick end-to-end smoke test — this plays a complete eight-player game, win included, in under a minute:

```bash
npx tsx scripts/bots.ts --count 8 --host --vp 5 --delay 15
```

## Deploying

This needs a host that runs a **persistent Node process**. It will not work on Vercel, Netlify, or Cloudflare Workers, for three reasons that all follow from the architecture:

- Game state is a `Map` in a module-scoped `RoomStore` — it lives in one process's memory. Serverless invocations are stateless, so a second player's move would land on an instance that has never heard of the game.
- Socket.IO needs a persistent connection. Serverless functions can't hold a WebSocket open, and the long-polling fallback fails for the same reason as above.
- A 3-second interval expires special build windows, covers for dropped players, and reaps dead rooms. Serverless has nowhere to run it.

### Railway (recommended)

`railway.json` is committed, so deploying is: push to GitHub, then **New Project → Deploy from GitHub repo**. Railway reads the config and needs nothing else.

**One service hosts the whole site.** The same Express process serves the built React client (`express.static` plus an SPA fallback) and runs the game server, which is why `npm run build` emits both `dist/client` and `dist/server`. There is no separate frontend to deploy.

To get a public URL, open the service → **Settings → Networking → Generate Domain**. Railway doesn't expose services publicly by default, so until you do this the deploy is running but unreachable. You'll get something like `catan-production.up.railway.app` — that address is the game.

Don't set `PORT` — Railway injects it and the server already reads it. Leave `SERVER_PORT` unset too; it exists only so the dev script doesn't collide with Vite.

The config pins `numReplicas: 1` deliberately. **Two instances means two independent `RoomStore`s**, and half your players would land in a game the other half can't see. Don't enable autoscaling.

It also points the healthcheck at `/healthz`, which reports uptime and live room count.

### Other hosts

Any always-on Node host works with the same two commands:

```bash
npm install && npm run build
```

```bash
npm start
```

**Avoid anything that sleeps or scales to zero** — Render's free tier sleeps after ~15 minutes idle, and Fly.io's `auto_stop_machines` is on by default. Because games are in-memory, either one silently ends every game in progress. That's a much worse failure here than for a typical stateless app.

Only `express` and `socket.io` are runtime dependencies; React, Vite, and TypeScript are all build-time, since the client compiles to static files. So pruning dev dependencies after the build is safe.

Set `CORS_ORIGIN` only if you serve the client from a different origin than the server.

### Persistence

Games live in memory, so a restart or redeploy ends them. That was a deliberate trade for simplicity; adding persistence means writing `GameState` after each action in `RoomStore.act`.

## Known limits

- No spectators — once a game starts, only seated players can join.
- No AI opponents in the product itself; the bot harness is a dev tool.
- Board zoom and pan are mouse/touch only; there is no keyboard equivalent for placing pieces.
