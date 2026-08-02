import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { GameView } from '@shared/view';
import type { ChatMessage } from '@shared/protocol';
import { seatColor } from '../theme';

/**
 * The side column: what happened, and what people are saying about it.
 *
 * Both panes pin to the bottom, but only auto-scroll when the reader is already
 * there — scrolling back to re-read a trade should not get yanked away by the
 * next dice roll.
 */
export function SideColumn({
  game,
  chat,
  onSend,
}: {
  game: GameView;
  chat: ChatMessage[];
  onSend: (text: string) => void;
}) {
  const [tab, setTab] = useState<'log' | 'chat'>('log');
  const [draft, setDraft] = useState('');
  const [unread, setUnread] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastChatCount = useRef(chat.length);

  const items = tab === 'log' ? game.log : chat;

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [items.length, tab]);

  useEffect(() => {
    if (tab !== 'chat' && chat.length > lastChatCount.current) {
      setUnread((n) => n + (chat.length - lastChatCount.current));
    }
    lastChatCount.current = chat.length;
  }, [chat.length, tab]);

  const openChat = () => {
    setTab('chat');
    setUnread(0);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft('');
  };

  return (
    <aside className="side">
      <div className="side__tabs" role="tablist">
        <button className="side__tab" role="tab" aria-selected={tab === 'log'} onClick={() => setTab('log')}>
          Log
        </button>
        <button className="side__tab" role="tab" aria-selected={tab === 'chat'} onClick={openChat}>
          Chat{unread > 0 && ` (${unread})`}
        </button>
      </div>

      <div
        className="side__body"
        ref={bodyRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {tab === 'log'
          ? game.log.map((entry) => {
              const player = game.players.find((p) => p.id === entry.playerId);
              return (
                <div key={entry.id} className={`log-line log-line--${entry.type}`}>
                  <span
                    className="log-line__mark"
                    style={{ ['--pc' as string]: player ? seatColor(player.colorIndex) : 'var(--rope)' }}
                  />
                  <span>{entry.text}</span>
                </div>
              );
            })
          : chat.map((message) => (
              <p key={message.id} className="chat-msg" style={{ margin: 0 }}>
                <span className="chat-msg__who" style={{ ['--pc' as string]: seatColor(message.colorIndex) }}>
                  {message.name}
                </span>{' '}
                {message.text}
              </p>
            ))}

        {items.length === 0 && (
          <p style={{ color: 'var(--text-faint)', fontSize: '0.8125rem', margin: 0 }}>
            {tab === 'log' ? 'Moves will appear here as the game runs.' : 'Say something to the table.'}
          </p>
        )}
      </div>

      {tab === 'chat' && (
        <form className="chat-form" onSubmit={submit}>
          <input
            className="input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Message the table"
            maxLength={300}
            aria-label="Chat message"
          />
          <button className="btn btn--sm" type="submit" disabled={!draft.trim()}>
            Send
          </button>
        </form>
      )}
    </aside>
  );
}
