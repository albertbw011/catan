import type { GameView } from '@shared/view';
import { seatColor } from '../theme';

/**
 * The player roster.
 *
 * Rows stay compact on purpose: eight of them have to fit beside the board
 * without scrolling, so each seat gets two dense lines rather than a card.
 * Opponent hands show as counts, which is exactly what you can see at a table.
 */
export function Rail({ game, playerId }: { game: GameView; playerId: string | null }) {
  const actingId =
    game.turnPhase === 'specialBuild'
      ? game.specialBuildQueue[0]
      : game.players[game.currentPlayer]?.id;

  return (
    <div className="rail">
      <p className="chart-label" style={{ margin: '0 0 0.35rem' }}>
        Players · first to {game.settings.victoryPoints}
      </p>
      <div className="roster">
        {game.players.map((player) => {
          const isActing = player.id === actingId;
          const isSelf = player.id === playerId;
          // Your own total includes hidden victory point cards; everyone else
          // is shown only what is countable from the board.
          const vp = isSelf && player.victoryPoints !== null ? player.victoryPoints : player.publicVictoryPoints;

          return (
            <div
              key={player.id}
              className={[
                'player-card',
                isActing && 'player-card--active',
                isSelf && 'player-card--self',
                !player.connected && 'player-card--away',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{ ['--pc' as string]: seatColor(player.colorIndex) }}
            >
              <span className="pawn" aria-hidden="true" />
              <span className="player-card__name">
                {player.name}
                {isSelf && <span className="chart-label" style={{ marginLeft: '0.35rem' }}>you</span>}
              </span>
              <span className="player-card__vp">
                {vp}
                <small>VP</small>
              </span>

              <div className="player-card__stats">
                <span className="stat" title="Resource cards">
                  ▭ {player.resourceCount}
                </span>
                <span className="stat" title="Development cards">
                  ◈ {player.devCardCount}
                </span>
                <span className="stat" title="Knights played">
                  ⚔ {player.knightsPlayed}
                </span>
                <span className="stat" title="Longest road segment">
                  ⌁ {player.roadLength}
                </span>
                {game.longestRoad.playerId === player.id && <span className="badge">ROAD</span>}
                {game.largestArmy.playerId === player.id && <span className="badge">ARMY</span>}
                {!player.connected && <span className="tag tag--away">away</span>}
              </div>
            </div>
          );
        })}
      </div>

      <p className="chart-label" style={{ margin: '0.6rem 0 0.3rem' }}>
        Bank
      </p>
      <div className="player-card__stats" style={{ padding: '0 0.2rem' }}>
        {(Object.keys(game.bank) as Array<keyof typeof game.bank>).map((r) => (
          <span key={r} className="stat" title={r}>
            <i className="pip" style={{ ['--rc' as string]: `var(--t-${r})` }} /> {game.bank[r]}
          </span>
        ))}
        <span className="stat" title="Development cards left">
          ◈ {game.devDeck.length}
        </span>
      </div>
    </div>
  );
}
