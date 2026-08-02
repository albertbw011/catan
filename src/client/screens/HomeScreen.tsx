import { useEffect, useState } from 'react';
import { MAX_PLAYERS, MIN_PLAYERS } from '@shared/config';
import { useStore } from '../store';

const NAME_KEY = 'settlers.name';

/** Entry point: start a table or join one with a four-character code. */
export function HomeScreen() {
  const { createRoom, joinRoom, busy, entryError, connected } = useStore();
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [code, setCode] = useState('');

  // A shared link (…/?room=ABCD) should land straight on the join form.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('room');
    if (fromUrl) setCode(fromUrl.toUpperCase().slice(0, 4));
  }, []);

  const remember = () => {
    if (name.trim()) localStorage.setItem(NAME_KEY, name.trim());
  };

  const create = () => {
    remember();
    void createRoom(name.trim() || 'Settler');
  };

  const join = () => {
    remember();
    void joinRoom(code.trim().toUpperCase(), name.trim() || 'Settler');
  };

  const canJoin = code.trim().length === 4 && connected && !busy;

  return (
    <div className="entry">
      <div className="plate">
        <p className="chart-label">A trading game for {MIN_PLAYERS}–{MAX_PLAYERS}</p>
        <h1 className="wordmark">
          Settlers of <em>the Isle</em>
        </h1>
        <p className="lede">
          Real-time play with friends. No account, no install — send them a code and start.
        </p>

        <div className="stack" style={{ marginTop: '1.5rem' }}>
          <label className="field">
            <span className="chart-label">Your name</span>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Settler"
              maxLength={18}
              autoComplete="nickname"
            />
          </label>

          <button className="btn btn--primary btn--block" onClick={create} disabled={!connected || busy}>
            {busy ? 'Setting up…' : 'Start a new game'}
          </button>

          <div className="divider">
            <span className="chart-label">or join one</span>
          </div>

          <label className="field">
            <span className="chart-label">Game code</span>
            <input
              className="input input--code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
              onKeyDown={(e) => e.key === 'Enter' && canJoin && join()}
              placeholder="––––"
              maxLength={4}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
            />
          </label>

          <button className="btn btn--block" onClick={join} disabled={!canJoin}>
            Join game
          </button>

          {entryError && <p className="alert">{entryError}</p>}
          {!connected && <p className="chart-label">Connecting to the server…</p>}
        </div>
      </div>
    </div>
  );
}
