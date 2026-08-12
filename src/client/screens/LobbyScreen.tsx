import { useState } from 'react';
import type { RoomView } from '@shared/protocol';
import { MIN_PLAYERS } from '@shared/config';
import { useStore } from '../store';
import { seatColor, seatName } from '../theme';

/**
 * The waiting room.
 *
 * The board size, victory target, and special build phase all follow the seat
 * count automatically, so the panel explains what the current table will produce
 * rather than making the host configure it.
 */
export function LobbyScreen({ room, playerId }: { room: RoomView; playerId: string | null }) {
  const { startGame, updateSettings, kick, leave } = useStore();
  const [copied, setCopied] = useState(false);

  const isHost = room.hostId === playerId;
  const enough = room.players.length >= MIN_PLAYERS;

  const shareLink = `${window.location.origin}${window.location.pathname}?room=${room.code}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="entry">
      <div className="plate plate--wide">
        <p className="chart-label">Waiting room</p>
        <h1 className="wordmark" style={{ fontSize: '1.75rem' }}>
          Gather the table
        </h1>

        <div className="stack" style={{ marginTop: '1.25rem' }}>
          <div className="code-display">
            <span className="chart-label">Code</span>
            <strong>{room.code}</strong>
            <span style={{ flex: 1 }} />
            <button className="btn btn--sm" onClick={copy}>
              {copied ? 'Link copied' : 'Copy invite link'}
            </button>
          </div>

          <div>
            <p className="chart-label" style={{ margin: '0.5rem 0' }}>
              Players — {room.players.length} of {room.maxPlayers}
            </p>
            <ul className="seat-list">
              {room.players.map((player) => (
                <li key={player.id} className="seat">
                  <span className="seat__swatch" style={{ background: seatColor(player.colorIndex) }} />
                  <span className="seat__name">
                    {player.name}
                    <span className="chart-label" style={{ marginLeft: '0.5rem' }}>
                      {seatName(player.colorIndex)}
                    </span>
                  </span>
                  {player.isHost && <span className="tag tag--host">host</span>}
                  {player.id === playerId && <span className="tag">you</span>}
                  {isHost && player.id !== playerId && (
                    <button className="btn btn--sm btn--ghost btn--danger" onClick={() => kick(player.id)}>
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className="chart-label" style={{ margin: '0.75rem 0 0.5rem' }}>
              This table will play on
            </p>
            <div className="seat" style={{ display: 'block' }}>
              <strong>{room.boardLabel}</strong>
              <p className="lede" style={{ fontSize: '0.875rem', marginTop: '0.25rem' }}>
                {room.boardTiles} tiles, first to <span className="data">{room.settings.victoryPoints}</span> victory
                points
                {room.settings.specialBuildPhase
                  ? ', with a special building phase between turns so nobody waits out six other players.'
                  : '. Turns run straight around the table.'}
              </p>
            </div>
          </div>

          {isHost && (
            <details>
              <summary className="chart-label" style={{ cursor: 'pointer', padding: '0.5rem 0' }}>
                Host options
              </summary>
              <div className="settings-grid" style={{ marginTop: '0.5rem' }}>
                <label className="field">
                  <span className="chart-label">Victory points</span>
                  <input
                    className="input data"
                    type="number"
                    min={5}
                    max={20}
                    value={room.settings.victoryPoints}
                    onChange={(e) => updateSettings({ victoryPoints: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span className="chart-label">Discard above</span>
                  <input
                    className="input data"
                    type="number"
                    min={5}
                    max={20}
                    value={room.settings.discardLimit}
                    onChange={(e) => updateSettings({ discardLimit: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span className="chart-label">Build window (sec)</span>
                  <input
                    className="input data"
                    type="number"
                    min={0}
                    max={120}
                    value={room.settings.specialBuildSeconds}
                    onChange={(e) => updateSettings({ specialBuildSeconds: Number(e.target.value) })}
                    disabled={!room.settings.specialBuildPhase}
                    title={
                      room.settings.specialBuildPhase
                        ? 'How long each player gets to build between turns. 0 means no timer.'
                        : 'Only applies when the special building phase is on'
                    }
                  />
                </label>
                <label className="field">
                  <span className="chart-label">Board seed</span>
                  <input
                    className="input data"
                    value={room.settings.seed}
                    onChange={(e) => updateSettings({ seed: e.target.value })}
                    maxLength={32}
                  />
                </label>
              </div>
              <label className="switch" style={{ marginTop: '0.75rem' }}>
                <input
                  type="checkbox"
                  checked={room.settings.specialBuildPhase}
                  onChange={(e) => updateSettings({ specialBuildPhase: e.target.checked })}
                />
                <span>Special building phase between turns</span>
              </label>
              <p className="lede" style={{ fontSize: '0.8125rem', marginTop: '0.5rem' }}>
                {room.settings.specialBuildPhase
                  ? `Between turns, each other player gets ${room.settings.specialBuildSeconds || '∞'}${
                      room.settings.specialBuildSeconds ? 's' : ''
                    } to build or buy a card. Players with nothing they can afford are skipped automatically. You can still change this during the game.`
                  : 'Turns run straight around the table with no build windows in between.'}
              </p>
            </details>
          )}

          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
            {isHost ? (
              <button className="btn btn--primary" style={{ flex: 1 }} onClick={startGame} disabled={!enough}>
                {enough ? `Start with ${room.players.length}` : `Need ${MIN_PLAYERS - room.players.length} more`}
              </button>
            ) : (
              <p className="lede" style={{ flex: 1, margin: 0 }}>
                Waiting for the host to start.
              </p>
            )}
            <button className="btn btn--ghost" onClick={leave}>
              Leave
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
