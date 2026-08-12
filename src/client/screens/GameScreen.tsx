import { useEffect, useMemo, useState } from 'react';
import type { DevCardType, EdgeId, HexId, Resource, ResourceCounts, VertexId } from '@shared/types';
import type { GameView, PlayerView } from '@shared/view';
import type { RoomView } from '@shared/protocol';
import {
  actingPlayerId,
  discardCountFor,
  legalCities,
  legalRoads,
  legalSettlements,
  legalSetupRoads,
  legalSetupSettlements,
} from '@shared/rules';
import { useStore } from '../store';
import { seatColor } from '../theme';
import { Board, type PickKind } from '../components/Board';
import { Rail } from '../components/Rail';
import { Hand, type ArmedBuild } from '../components/Hand';
import { SideColumn } from '../components/Log';
import {
  ConfirmModal,
  DiscardModal,
  ResourcePicker,
  StealModal,
  TradeModal,
  TradeOffer,
  VictoryOverlay,
} from '../components/Prompts';

/** Two dice, drawn as pips rather than numerals so a roll reads at a glance. */
const DIE_PIPS: Record<number, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function Die({ value }: { value: number }) {
  const on = new Set(DIE_PIPS[value] ?? []);
  return (
    <span className="die" aria-label={`Die showing ${value}`}>
      {Array.from({ length: 9 }, (_, i) => (on.has(i) ? <span key={i} /> : <b key={i} />))}
    </span>
  );
}

export function GameScreen({ game, room, playerId }: { game: GameView; room: RoomView; playerId: string }) {
  const { send, sendChat, chat, rematch, leave, endGame, updateSettings } = useStore();
  const [armed, setArmed] = useState<ArmedBuild>(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [picker, setPicker] = useState<'yearOfPlenty' | 'monopoly' | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [, forceTick] = useState(0);

  const self = game.players.find((p) => p.id === playerId) as PlayerView | undefined;
  const acting = actingPlayerId(game);
  const isActing = acting === playerId;
  const activePlayer = game.players[game.currentPlayer];

  // Drives the special-build countdown; one interval for the whole screen.
  useEffect(() => {
    if (!game.specialBuildDeadline) return;
    const id = setInterval(() => forceTick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [game.specialBuildDeadline]);

  // A phase change invalidates whatever the player had armed.
  useEffect(() => setArmed(null), [game.turnPhase, game.currentPlayer]);

  /** Road Building leaves free roads owed — the board should offer them at once. */
  const owedFreeRoads = isActing && game.freeRoads > 0 && game.turnPhase === 'main';

  const targets = useMemo(() => {
    const empty = { vertices: undefined, edges: undefined, hexes: undefined } as {
      vertices?: Set<VertexId>;
      edges?: Set<EdgeId>;
      hexes?: Set<HexId>;
    };
    if (!isActing || !self) return empty;

    switch (game.turnPhase) {
      case 'setupSettlement':
        return { ...empty, vertices: new Set(legalSetupSettlements(game)) };
      case 'setupRoad':
        return { ...empty, edges: new Set(legalSetupRoads(game)) };
      case 'moveRobber':
        return {
          ...empty,
          hexes: new Set(Object.keys(game.board.hexes).filter((h) => h !== game.robber)),
        };
      case 'main':
      case 'specialBuild': {
        if (owedFreeRoads || armed === 'road') return { ...empty, edges: new Set(legalRoads(game, playerId)) };
        if (armed === 'settlement') return { ...empty, vertices: new Set(legalSettlements(game, playerId)) };
        if (armed === 'city') return { ...empty, vertices: new Set(legalCities(game, playerId)) };
        return empty;
      }
      default:
        return empty;
    }
  }, [game, isActing, self, armed, owedFreeRoads, playerId]);

  if (!self) {
    return (
      <div className="entry">
        <div className="plate">
          <h1 className="wordmark" style={{ fontSize: '1.5rem' }}>
            Rejoining…
          </h1>
          <p className="lede">Finding your seat at the table.</p>
        </div>
      </div>
    );
  }

  const onPick = (kind: PickKind, id: string) => {
    switch (game.turnPhase) {
      case 'setupSettlement':
        if (kind === 'vertex') send({ type: 'placeSetupSettlement', vertex: id });
        return;
      case 'setupRoad':
        if (kind === 'edge') send({ type: 'placeSetupRoad', edge: id });
        return;
      case 'moveRobber':
        if (kind === 'hex') send({ type: 'moveRobber', hex: id });
        return;
      case 'main':
      case 'specialBuild':
        if (kind === 'edge') send({ type: 'buildRoad', edge: id });
        else if (kind === 'vertex' && armed === 'city') send({ type: 'buildCity', vertex: id });
        else if (kind === 'vertex') send({ type: 'buildSettlement', vertex: id });
        setArmed(null);
        return;
      default:
        return;
    }
  };

  const playDev = (type: DevCardType) => {
    if (type === 'knight') send({ type: 'playKnight' });
    else if (type === 'roadBuilding') send({ type: 'playRoadBuilding' });
    else if (type === 'yearOfPlenty') setPicker('yearOfPlenty');
    else if (type === 'monopoly') setPicker('monopoly');
  };

  const owesDiscard = game.turnPhase === 'discard' && game.pendingDiscards.includes(playerId);
  const discardRequired = discardCountFor(self, game.settings.discardLimit);
  const secondsLeft = game.specialBuildDeadline
    ? Math.max(0, Math.ceil((game.specialBuildDeadline - Date.now()) / 1000))
    : null;

  // The rhumb line across the top follows whoever the game is waiting on, which
  // during a special build window is the queue head rather than the turn holder.
  const actingPlayer = game.players.find((p) => p.id === acting);
  const turnColor = seatColor((actingPlayer ?? activePlayer ?? self).colorIndex);

  return (
    <div className="game" style={{ ['--turn-color' as string]: turnColor }}>
      <header className="topbar">
        <span className="topbar__mark">Settlers</span>
        <span className="chart-label">
          {room.code} · {room.boardTiles} tiles · {game.players.length} players
        </span>
        <span className="topbar__spacer" />

        {game.dice && (
          <span className="dice" title={`Rolled ${game.dice[0] + game.dice[1]}`}>
            <Die value={game.dice[0]} />
            <Die value={game.dice[1]} />
            <span className="dice-total">{game.dice[0] + game.dice[1]}</span>
          </span>
        )}

        <span className="turn-chip">
          <span className="turn-chip__dot" />
          {isActing ? 'Your turn' : `${game.players.find((p) => p.id === acting)?.name ?? '—'}`}
        </span>

        {room.hostId === playerId && game.phase !== 'finished' && game.settings.specialBuildPhase && (
          <label
            className="topbar__setting"
            title="Seconds each player gets in a build window between turns. 0 removes the timer. Takes effect from the next window."
          >
            <span className="chart-label">Window</span>
            <input
              className="input data"
              type="number"
              min={0}
              max={120}
              value={game.settings.specialBuildSeconds}
              onChange={(e) => updateSettings({ specialBuildSeconds: Number(e.target.value) })}
              aria-label="Build window in seconds"
            />
            <span className="chart-label">s</span>
          </label>
        )}

        {room.hostId === playerId && game.phase !== 'finished' && (
          <button
            className="btn btn--sm btn--ghost btn--danger"
            onClick={() => setConfirmEnd(true)}
            title="Stop the game and show final standings"
          >
            End game
          </button>
        )}
      </header>

      <Rail game={game} playerId={playerId} />

      <div className="board-pane">
        <Board
          game={game}
          legalVertices={targets.vertices}
          legalEdges={targets.edges}
          legalHexes={targets.hexes}
          onPick={onPick}
        />
      </div>

      <SideColumn game={game} chat={chat} onSend={sendChat} />

      <div className="hand">
        {game.trade && (
          <div style={{ marginBottom: '0.6rem' }}>
            <TradeOffer
              game={game}
              self={self}
              onRespond={(accept) => send({ type: 'respondTrade', accept })}
              onConfirm={(target) => send({ type: 'confirmTrade', target })}
              onCancel={() => send({ type: 'cancelTrade' })}
            />
          </div>
        )}

        <PromptStrip
          game={game}
          isActing={isActing}
          owedFreeRoads={owedFreeRoads}
          secondsLeft={secondsLeft}
          onRoll={() => send({ type: 'rollDice' })}
          onEndTurn={() => send({ type: 'endTurn' })}
          onPass={() => send({ type: 'specialBuildPass' })}
        />

        <Hand
          game={game}
          self={self}
          armed={armed}
          onArm={setArmed}
          onBuy={() => send({ type: 'buyDevCard' })}
          onPlayDev={playDev}
          onOpenTrade={() => setTradeOpen(true)}
        />
      </div>

      {owesDiscard && (
        <DiscardModal
          self={self}
          required={discardRequired}
          onDiscard={(bundle: Partial<ResourceCounts>) => send({ type: 'discard', resources: bundle })}
        />
      )}

      {isActing && game.turnPhase === 'steal' && (
        <StealModal game={game} onSteal={(target) => send({ type: 'steal', target })} />
      )}

      {picker === 'yearOfPlenty' && (
        <ResourcePicker
          title="Year of Plenty"
          note="Take any two resources from the bank."
          count={2}
          confirmLabel="Take them"
          onCancel={() => setPicker(null)}
          onConfirm={(resources: Resource[]) => {
            send({ type: 'playYearOfPlenty', resources });
            setPicker(null);
          }}
        />
      )}

      {picker === 'monopoly' && (
        <ResourcePicker
          title="Monopoly"
          note="Name one resource. Every other player hands you everything they hold of it."
          count={1}
          confirmLabel="Claim it"
          onCancel={() => setPicker(null)}
          onConfirm={(resources: Resource[]) => {
            send({ type: 'playMonopoly', resource: resources[0] });
            setPicker(null);
          }}
        />
      )}

      {tradeOpen && (
        <TradeModal
          game={game}
          self={self}
          onClose={() => setTradeOpen(false)}
          onBankTrade={(give, want) => {
            send({ type: 'bankTrade', give, want });
            setTradeOpen(false);
          }}
          onOffer={(give, want) => send({ type: 'offerTrade', give, want })}
        />
      )}

      {confirmEnd && (
        <ConfirmModal
          title="End the game?"
          note={`This stops the game for all ${game.players.length} players and shows final standings. Nobody wins, and it can't be undone — though you can start a rematch afterwards.`}
          confirmLabel="End game"
          onConfirm={() => {
            endGame();
            setConfirmEnd(false);
          }}
          onCancel={() => setConfirmEnd(false)}
        />
      )}

      {game.phase === 'finished' && (
        <VictoryOverlay game={game} isHost={room.hostId === playerId} onRematch={rematch} onLeave={leave} />
      )}
    </div>
  );
}

/**
 * One line telling the acting player exactly what the game wants from them,
 * with the button that does it. Everyone else sees who they are waiting on.
 */
function PromptStrip({
  game,
  isActing,
  owedFreeRoads,
  secondsLeft,
  onRoll,
  onEndTurn,
  onPass,
}: {
  game: GameView;
  isActing: boolean;
  owedFreeRoads: boolean;
  secondsLeft: number | null;
  onRoll: () => void;
  onEndTurn: () => void;
  onPass: () => void;
}) {
  const acting = actingPlayerId(game);
  const actingName = game.players.find((p) => p.id === acting)?.name ?? 'someone';

  if (!isActing) {
    const waitingOn =
      game.turnPhase === 'discard'
        ? `${game.pendingDiscards.length} player${game.pendingDiscards.length === 1 ? '' : 's'} discarding`
        : `${actingName} · ${describePhase(game.turnPhase)}`;
    return (
      <div className="prompt prompt--waiting">
        <span className="prompt__title">Waiting</span>
        <span>{waitingOn}</span>
      </div>
    );
  }

  if (owedFreeRoads) {
    return (
      <div className="prompt">
        <span className="prompt__title">Road Building</span>
        <span>
          Place {game.freeRoads} more free road{game.freeRoads === 1 ? '' : 's'} — pick a highlighted path.
        </span>
      </div>
    );
  }

  switch (game.turnPhase) {
    case 'setupSettlement':
      return (
        <div className="prompt">
          <span className="prompt__title">Place a settlement</span>
          <span>
            {game.setupDirection === -1
              ? 'Your second one collects from every tile it touches.'
              : 'Pick a highlighted intersection.'}
          </span>
        </div>
      );
    case 'setupRoad':
      return (
        <div className="prompt">
          <span className="prompt__title">Place a road</span>
          <span>It has to touch the settlement you just placed.</span>
        </div>
      );
    case 'roll':
      return (
        <div className="prompt">
          <span className="prompt__title">Your turn</span>
          <span>Roll to produce resources, or play a knight first.</span>
          <span style={{ flex: 1 }} />
          <button className="btn btn--primary" onClick={onRoll}>
            Roll dice
          </button>
        </div>
      );
    case 'main':
      return (
        <div className="prompt">
          <span className="prompt__title">Build and trade</span>
          <span>Choose what to build, then place it on the board.</span>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={onEndTurn}>
            End turn
          </button>
        </div>
      );
    case 'moveRobber':
      return (
        <div className="prompt">
          <span className="prompt__title">Move the robber</span>
          <span>Pick any tile except the one it is on. That tile stops producing.</span>
        </div>
      );
    case 'steal':
      return (
        <div className="prompt">
          <span className="prompt__title">Take a card</span>
          <span>Choose who to rob.</span>
        </div>
      );
    case 'discard':
      return (
        <div className="prompt">
          <span className="prompt__title">Discard</span>
          <span>You are over the hand limit.</span>
        </div>
      );
    case 'specialBuild':
      return (
        <div className="prompt">
          <span className="prompt__title">Build window</span>
          <span>
            Build or buy between turns{secondsLeft !== null && ` — ${secondsLeft}s left`}. No trading or card play.
          </span>
          <span style={{ flex: 1 }} />
          <button className="btn btn--primary" onClick={onPass}>
            Pass
          </button>
        </div>
      );
    default:
      return null;
  }
}

function describePhase(phase: GameView['turnPhase']): string {
  switch (phase) {
    case 'setupSettlement':
      return 'placing a settlement';
    case 'setupRoad':
      return 'placing a road';
    case 'roll':
      return 'about to roll';
    case 'main':
      return 'taking their turn';
    case 'moveRobber':
      return 'moving the robber';
    case 'steal':
      return 'choosing who to rob';
    case 'discard':
      return 'discarding';
    case 'specialBuild':
      return 'in their build window';
  }
}
