import { useState } from 'react';
import type { Resource, ResourceCounts } from '@shared/types';
import { RESOURCES } from '@shared/types';
import type { GameView, PlayerView } from '@shared/view';
import { RESOURCE_LABEL } from '@shared/config';
import { bankTradeRatio, totalCards } from '@shared/rules';
import { RESOURCE_COLOR, RESOURCE_SHORT, seatColor } from '../theme';

/** A single +/- row for one resource, capped at what the player actually holds. */
function Counter({
  resource,
  value,
  max,
  onChange,
}: {
  resource: Resource;
  value: number;
  max: number;
  onChange: (next: number) => void;
}) {
  return (
    <div className="counter" style={{ ['--rc' as string]: RESOURCE_COLOR[resource] }}>
      <span>{RESOURCE_SHORT[resource]}</span>
      <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
        <button
          className="counter__btn"
          onClick={() => onChange(value - 1)}
          disabled={value <= 0}
          aria-label={`One fewer ${RESOURCE_LABEL[resource]}`}
        >
          −
        </button>
        <span className="counter__value">{value}</span>
        <button
          className="counter__btn"
          onClick={() => onChange(value + 1)}
          disabled={value >= max}
          aria-label={`One more ${RESOURCE_LABEL[resource]}`}
        >
          +
        </button>
      </span>
    </div>
  );
}

function emptyBundle(): Record<Resource, number> {
  return { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
}

// ---------------------------------------------------------------------------
// Discard after a 7
// ---------------------------------------------------------------------------

export function DiscardModal({
  self,
  required,
  onDiscard,
}: {
  self: PlayerView;
  required: number;
  onDiscard: (bundle: Partial<ResourceCounts>) => void;
}) {
  const [bundle, setBundle] = useState(emptyBundle());
  const chosen = totalCards(bundle);

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Discard cards">
        <h2 className="modal__title">Discard {required} cards</h2>
        <p className="modal__note">
          A 7 was rolled and you hold more than the limit. Choose which half to give back to the bank.
        </p>

        <div className="stack">
          {RESOURCES.filter((r) => self.resources[r] > 0).map((r) => (
            <Counter
              key={r}
              resource={r}
              value={bundle[r]}
              max={self.resources[r]}
              onChange={(next) =>
                setBundle((prev) => ({ ...prev, [r]: Math.max(0, Math.min(self.resources[r], next)) }))
              }
            />
          ))}
        </div>

        <div className="modal__actions">
          <button className="btn btn--primary btn--block" disabled={chosen !== required} onClick={() => onDiscard(bundle)}>
            {chosen === required ? `Discard ${required}` : `${chosen} of ${required} chosen`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Robber victim
// ---------------------------------------------------------------------------

export function StealModal({
  game,
  onSteal,
}: {
  game: GameView;
  onSteal: (targetId: string) => void;
}) {
  const targets = game.stealCandidates
    .map((id) => game.players.find((p) => p.id === id))
    .filter((p): p is PlayerView => !!p);

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Choose who to rob">
        <h2 className="modal__title">Take a card</h2>
        <p className="modal__note">
          Pick a player with a building on that tile. You will draw one card from their hand at random.
        </p>
        <div className="stack">
          {targets.map((player) => (
            <button
              key={player.id}
              className="steal-target"
              style={{ ['--pc' as string]: seatColor(player.colorIndex) }}
              onClick={() => onSteal(player.id)}
            >
              <span className="pawn" style={{ ['--pc' as string]: seatColor(player.colorIndex) }} aria-hidden="true" />
              <span style={{ flex: 1, fontWeight: 600 }}>{player.name}</span>
              <span className="data" style={{ color: 'var(--text-dim)' }}>
                {player.resourceCount} cards
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Year of Plenty / Monopoly pickers
// ---------------------------------------------------------------------------

export function ResourcePicker({
  title,
  note,
  count,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  note: string;
  count: number;
  confirmLabel: string;
  onConfirm: (picked: Resource[]) => void;
  onCancel: () => void;
}) {
  const [picked, setPicked] = useState<Resource[]>([]);

  const toggle = (r: Resource) => {
    setPicked((prev) => (prev.length >= count ? [r] : [...prev, r]));
  };

  return (
    <div className="scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="modal__title">{title}</h2>
        <p className="modal__note">{note}</p>

        <div className="choice-grid">
          {RESOURCES.map((r) => {
            const times = picked.filter((p) => p === r).length;
            return (
              <button
                key={r}
                className={`res-card res-card--selectable${times > 0 ? ' res-card--selected' : ''}`}
                style={{ ['--rc' as string]: RESOURCE_COLOR[r], width: '100%' }}
                onClick={() => toggle(r)}
              >
                <span className="res-card__count">{times > 0 ? `×${times}` : '—'}</span>
                <span className="res-card__label">{RESOURCE_SHORT[r]}</span>
              </button>
            );
          })}
        </div>

        <div className="modal__actions">
          <button className="btn btn--primary" disabled={picked.length !== count} onClick={() => onConfirm(picked)}>
            {confirmLabel}
          </button>
          <button className="btn btn--ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Trade
// ---------------------------------------------------------------------------

export function TradeModal({
  game,
  self,
  onBankTrade,
  onOffer,
  onClose,
}: {
  game: GameView;
  self: PlayerView;
  onBankTrade: (give: Resource, want: Resource) => void;
  onOffer: (give: Partial<ResourceCounts>, want: Partial<ResourceCounts>) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'bank' | 'players'>('bank');
  const [give, setGive] = useState(emptyBundle());
  const [want, setWant] = useState(emptyBundle());
  const [bankGive, setBankGive] = useState<Resource | null>(null);
  const [bankWant, setBankWant] = useState<Resource | null>(null);

  const ratio = bankGive ? bankTradeRatio(self, bankGive) : 4;
  const bankReady = bankGive && bankWant && bankGive !== bankWant && self.resources[bankGive] >= ratio;

  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Trade">
        <h2 className="modal__title">Trade</h2>

        <div className="side__tabs" style={{ marginBottom: '1rem' }}>
          <button className="side__tab" aria-selected={tab === 'bank'} onClick={() => setTab('bank')}>
            Bank &amp; harbours
          </button>
          <button className="side__tab" aria-selected={tab === 'players'} onClick={() => setTab('players')}>
            Players
          </button>
        </div>

        {tab === 'bank' ? (
          <>
            <p className="modal__note">
              Your best rate is shown per resource. Harbours you have settled on improve it automatically.
            </p>
            <div className="trade-columns">
              <div className="stack">
                <span className="chart-label">You give</span>
                {RESOURCES.map((r) => {
                  const rate = bankTradeRatio(self, r);
                  const affordable = self.resources[r] >= rate;
                  return (
                    <button
                      key={r}
                      className={`counter${bankGive === r ? ' res-card--selected' : ''}`}
                      style={{ ['--rc' as string]: RESOURCE_COLOR[r], opacity: affordable ? 1 : 0.45 }}
                      disabled={!affordable}
                      onClick={() => setBankGive(r)}
                    >
                      <span>{RESOURCE_SHORT[r]}</span>
                      <span className="data">
                        {rate}:1 · have {self.resources[r]}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className="trade-arrow" aria-hidden="true">
                →
              </span>

              <div className="stack">
                <span className="chart-label">You get</span>
                {RESOURCES.map((r) => (
                  <button
                    key={r}
                    className={`counter${bankWant === r ? ' res-card--selected' : ''}`}
                    style={{ ['--rc' as string]: RESOURCE_COLOR[r], opacity: game.bank[r] > 0 ? 1 : 0.45 }}
                    disabled={game.bank[r] === 0}
                    onClick={() => setBankWant(r)}
                  >
                    <span>{RESOURCE_SHORT[r]}</span>
                    <span className="data">bank {game.bank[r]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="modal__actions">
              <button
                className="btn btn--primary"
                disabled={!bankReady}
                onClick={() => bankGive && bankWant && onBankTrade(bankGive, bankWant)}
              >
                {bankGive && bankWant ? `Trade ${ratio} ${RESOURCE_SHORT[bankGive]} for 1 ${RESOURCE_SHORT[bankWant]}` : 'Pick both sides'}
              </button>
              <button className="btn btn--ghost" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="modal__note">
              Put an offer on the table. Everyone sees it and can accept; you choose who to deal with.
            </p>
            <div className="trade-columns">
              <div className="stack">
                <span className="chart-label">You give</span>
                {RESOURCES.map((r) => (
                  <Counter
                    key={r}
                    resource={r}
                    value={give[r]}
                    max={self.resources[r]}
                    onChange={(next) => setGive((p) => ({ ...p, [r]: Math.max(0, Math.min(self.resources[r], next)) }))}
                  />
                ))}
              </div>

              <span className="trade-arrow" aria-hidden="true">
                ⇄
              </span>

              <div className="stack">
                <span className="chart-label">You want</span>
                {RESOURCES.map((r) => (
                  <Counter
                    key={r}
                    resource={r}
                    value={want[r]}
                    max={19}
                    onChange={(next) => setWant((p) => ({ ...p, [r]: Math.max(0, next) }))}
                  />
                ))}
              </div>
            </div>

            <div className="modal__actions">
              <button
                className="btn btn--primary"
                disabled={totalCards(give) === 0 && totalCards(want) === 0}
                onClick={() => {
                  onOffer(give, want);
                  onClose();
                }}
              >
                Put it on the table
              </button>
              <button className="btn btn--ghost" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Renders a bundle as coloured pips plus a count, e.g. "2 Brick, 1 Ore". */
export function Bundle({ bundle }: { bundle: Partial<ResourceCounts> }) {
  const parts = RESOURCES.filter((r) => (bundle[r] ?? 0) > 0);
  if (parts.length === 0) return <span style={{ color: 'var(--text-faint)' }}>nothing</span>;
  return (
    <span style={{ display: 'inline-flex', gap: '0.45rem', alignItems: 'center' }}>
      {parts.map((r) => (
        <span key={r} style={{ display: 'inline-flex', gap: '0.2rem', alignItems: 'center' }}>
          <i className="pip" style={{ ['--rc' as string]: RESOURCE_COLOR[r] }} />
          <span className="data">{bundle[r]}</span>
          <span style={{ fontSize: '0.8125rem' }}>{RESOURCE_SHORT[r]}</span>
        </span>
      ))}
    </span>
  );
}

/** The live offer strip: the offerer picks a partner, everyone else responds. */
export function TradeOffer({
  game,
  self,
  onRespond,
  onConfirm,
  onCancel,
}: {
  game: GameView;
  self: PlayerView;
  onRespond: (accept: boolean) => void;
  onConfirm: (targetId: string) => void;
  onCancel: () => void;
}) {
  const trade = game.trade;
  if (!trade) return null;

  const from = game.players.find((p) => p.id === trade.from);
  const isMine = trade.from === self.id;
  const iAccepted = trade.acceptedBy.includes(self.id);
  const iDeclined = trade.declinedBy.includes(self.id);

  return (
    <div className="offer-banner" style={{ ['--pc' as string]: seatColor(from?.colorIndex ?? 0) }}>
      <strong>{isMine ? 'Your offer' : `${from?.name} offers`}</strong>
      <Bundle bundle={trade.give} />
      <span className="trade-arrow" aria-hidden="true">
        →
      </span>
      <Bundle bundle={trade.want} />

      <span style={{ flex: 1 }} />

      {isMine ? (
        <>
          {trade.acceptedBy.length === 0 ? (
            <span style={{ color: 'var(--text-dim)', fontSize: '0.8125rem' }}>Waiting for takers…</span>
          ) : (
            trade.acceptedBy.map((id) => {
              const player = game.players.find((p) => p.id === id);
              return (
                <button key={id} className="btn btn--sm btn--primary" onClick={() => onConfirm(id)}>
                  Deal with {player?.name}
                </button>
              );
            })
          )}
          <button className="btn btn--sm btn--ghost" onClick={onCancel}>
            Withdraw
          </button>
        </>
      ) : (
        <>
          <button className="btn btn--sm btn--primary" disabled={iAccepted} onClick={() => onRespond(true)}>
            {iAccepted ? 'Accepted' : 'Accept'}
          </button>
          <button className="btn btn--sm btn--ghost" disabled={iDeclined} onClick={() => onRespond(false)}>
            {iDeclined ? 'Declined' : 'Decline'}
          </button>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Confirmation
// ---------------------------------------------------------------------------

/** For actions that affect everyone at the table and cannot be undone. */
export function ConfirmModal({
  title,
  note,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  note: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="modal__title">{title}</h2>
        <p className="modal__note">{note}</p>
        <div className="modal__actions">
          <button className="btn btn--primary" onClick={onConfirm}>
            {confirmLabel}
          </button>
          <button className="btn btn--ghost" onClick={onCancel}>
            Keep playing
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Game over
// ---------------------------------------------------------------------------

export function VictoryOverlay({
  game,
  isHost,
  onRematch,
  onLeave,
}: {
  game: GameView;
  isHost: boolean;
  onRematch: () => void;
  onLeave: () => void;
}) {
  const winner = game.players.find((p) => p.id === game.winner);
  const ranked = [...game.players].sort((a, b) => (b.victoryPoints ?? 0) - (a.victoryPoints ?? 0));
  // Ended early resolves to standings, not a win — so the leader is "ahead",
  // not the winner, and the copy shouldn't award them something they didn't earn.
  const leader = ranked[0];

  return (
    <div className="scrim">
      <div className="modal victory" role="dialog" aria-modal="true" aria-label="Game over">
        <p className="chart-label">{game.endedEarly ? 'Ended early' : 'Game over'}</p>
        <h2 className="victory__crown">{game.endedEarly ? 'Game ended' : `${winner?.name} wins`}</h2>
        <p className="modal__note">
          {game.endedEarly ? (
            <>
              Stopped on turn {game.turn}, before anyone reached {game.settings.victoryPoints} points.{' '}
              {leader ? `${leader.name} was ahead.` : ''} All hands are now revealed.
            </>
          ) : (
            <>
              Reached {game.settings.victoryPoints} victory points on turn {game.turn}. All hands are now revealed.
            </>
          )}
        </p>

        <div className="stack" style={{ textAlign: 'left' }}>
          {ranked.map((player, i) => (
            <div key={player.id} className="score-row" style={{ ['--pc' as string]: seatColor(player.colorIndex) }}>
              <span className="data" style={{ color: 'var(--text-faint)' }}>
                {i + 1}
              </span>
              <span className="pawn" aria-hidden="true" />
              <span style={{ fontWeight: 600 }}>{player.name}</span>
              <span className="data" style={{ color: 'var(--parchment)' }}>
                {player.victoryPoints ?? player.publicVictoryPoints} VP
              </span>
            </div>
          ))}
        </div>

        <div className="modal__actions">
          {isHost && (
            <button className="btn btn--primary btn--block" onClick={onRematch}>
              Play again
            </button>
          )}
          <button className="btn btn--ghost btn--block" onClick={onLeave}>
            Leave
          </button>
        </div>
      </div>
    </div>
  );
}
