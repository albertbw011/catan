import { useEffect } from 'react';
import { hasStoredSession, useStore } from './store';
import { HomeScreen } from './screens/HomeScreen';
import { LobbyScreen } from './screens/LobbyScreen';
import { GameScreen } from './screens/GameScreen';

export function App() {
  const { connect, connected, room, game, playerId, toasts, dismissToast, resume, resuming } = useStore();

  useEffect(() => {
    connect();
  }, [connect]);

  // On a fresh page load, quietly reclaim a seat we still hold a token for.
  useEffect(() => {
    if (connected && !room && hasStoredSession()) resume();
  }, [connected, room, resume]);

  const inGame = room && room.phase !== 'lobby' && game && playerId;

  return (
    <>
      {inGame ? (
        <GameScreen game={game} room={room} playerId={playerId} />
      ) : room ? (
        <LobbyScreen room={room} playerId={playerId} />
      ) : resuming ? (
        <div className="entry">
          <div className="plate">
            <h1 className="wordmark" style={{ fontSize: '1.5rem' }}>
              Reconnecting
            </h1>
            <p className="lede">Looking for the game you were in.</p>
          </div>
        </div>
      ) : (
        <HomeScreen />
      )}

      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className="toast" onClick={() => dismissToast(toast.id)}>
            {toast.text}
          </div>
        ))}
      </div>
    </>
  );
}
