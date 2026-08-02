import type { DevCardType, Resource } from '@shared/types';
import { RESOURCES } from '@shared/types';
import type { GameView, PlayerView } from '@shared/view';
import { BUILD_COSTS, DEV_CARD_LABEL, type Buildable } from '@shared/config';
import { buildAvailability } from '@shared/rules';
import { RESOURCE_COLOR, RESOURCE_SHORT } from '../theme';

export type ArmedBuild = Exclude<Buildable, 'devCard'> | null;

interface HandProps {
  game: GameView;
  self: PlayerView;
  armed: ArmedBuild;
  onArm: (what: ArmedBuild) => void;
  onBuy: () => void;
  onPlayDev: (type: DevCardType) => void;
  onOpenTrade: () => void;
}

const BUILD_LABEL: Record<Buildable, string> = {
  road: 'Road',
  settlement: 'Settlement',
  city: 'City',
  devCard: 'Dev card',
};

function CostPips({ what }: { what: Buildable }) {
  const cost = BUILD_COSTS[what] as Partial<Record<Resource, number>>;
  return (
    <span className="build-btn__cost">
      {RESOURCES.flatMap((r) =>
        Array.from({ length: cost[r] ?? 0 }, (_, i) => (
          <i key={`${r}${i}`} className="pip" style={{ ['--rc' as string]: RESOURCE_COLOR[r] }} title={r} />
        )),
      )}
    </span>
  );
}

/**
 * Your hand and everything you can spend it on.
 *
 * Build buttons run the same legality predicates the server does, so a button
 * is enabled only when the action would genuinely succeed — no optimistic
 * clicks that bounce back as an error toast.
 */
export function Hand({ game, self, armed, onArm, onBuy, onPlayDev, onOpenTrade }: HandProps) {
  const canTrade = game.turnPhase === 'main' && game.players[game.currentPlayer]?.id === self.id;
  const devCard = buildAvailability(game, self.id, 'devCard');

  // Group unplayed development cards by type for a compact row.
  const grouped = new Map<DevCardType, { total: number; playable: number }>();
  for (const card of self.devCards) {
    if (card.played) continue;
    const entry = grouped.get(card.type) ?? { total: 0, playable: 0 };
    entry.total += 1;
    if (card.boughtOnTurn < game.turn) entry.playable += 1;
    grouped.set(card.type, entry);
  }

  const devPlayable = (type: DevCardType, playable: number) => {
    if (type === 'victoryPoint' || playable === 0) return false;
    if (game.playedDevCardThisTurn) return false;
    const isMyTurn = game.players[game.currentPlayer]?.id === self.id;
    if (!isMyTurn) return false;
    // A knight may be played before the roll; everything else waits for the main phase.
    return type === 'knight' ? game.turnPhase === 'roll' || game.turnPhase === 'main' : game.turnPhase === 'main';
  };

  return (
    <div className="hand__row">
      <div className="hand__group">
        {RESOURCES.map((r) => (
          <div
            key={r}
            className={`res-card${self.resources[r] === 0 ? ' res-card--zero' : ''}`}
            style={{ ['--rc' as string]: RESOURCE_COLOR[r] }}
          >
            <span className="res-card__count">{self.resources[r]}</span>
            <span className="res-card__label">{RESOURCE_SHORT[r]}</span>
          </div>
        ))}
      </div>

      <div className="build-bar">
        {(['road', 'settlement', 'city'] as const).map((what) => {
          const availability = buildAvailability(game, self.id, what);
          const isArmed = armed === what;
          return (
            <button
              key={what}
              className={`build-btn${isArmed ? ' build-btn--armed' : ''}`}
              disabled={!availability.allowed}
              onClick={() => onArm(isArmed ? null : what)}
              title={
                availability.allowed
                  ? `Build a ${BUILD_LABEL[what].toLowerCase()}`
                  : !availability.affordable
                    ? 'Not enough resources'
                    : !availability.hasPieces
                      ? 'None left in your supply'
                      : !availability.hasSpot
                        ? 'Nowhere legal to place it'
                        : 'Not available right now'
              }
            >
              <span className="build-btn__name">{BUILD_LABEL[what]}</span>
              <CostPips what={what} />
            </button>
          );
        })}

        <button
          className="build-btn"
          disabled={!devCard.allowed}
          onClick={onBuy}
          title={
            devCard.allowed
              ? 'Buy a development card'
              : game.devDeck.length === 0
                ? 'The deck is empty'
                : !devCard.affordable
                  ? 'Not enough resources'
                  : 'Not available right now'
          }
        >
          <span className="build-btn__name">Dev card</span>
          <CostPips what="devCard" />
        </button>
      </div>

      {grouped.size > 0 && (
        <div className="hand__group">
          {[...grouped.entries()].map(([type, { total, playable }]) => (
            <button
              key={type}
              className="dev-chip"
              disabled={!devPlayable(type, playable)}
              onClick={() => onPlayDev(type)}
              title={
                type === 'victoryPoint'
                  ? 'Counts toward your score, kept hidden until you win'
                  : playable === 0
                    ? 'Bought this turn — playable from your next turn'
                    : `Play ${DEV_CARD_LABEL[type]}`
              }
            >
              <span className="dev-chip__count">{total}</span>
              {DEV_CARD_LABEL[type]}
            </button>
          ))}
        </div>
      )}

      <button className="btn" onClick={onOpenTrade} disabled={!canTrade}>
        Trade
      </button>
    </div>
  );
}
