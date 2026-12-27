import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiClient, ApiClientError } from '../lib/api';
import type { ChatMessage } from '../types/api';
import { RefreshIcon, SendIcon } from './Icons';
import './Panels.css';

interface LiveChatProps {
  matchId: string;
  incomingMessage: ChatMessage | null;
}

const MAX_CHAT_LEN = 280;

export function LiveChat({ matchId, incomingMessage }: LiveChatProps) {
  const { user } = useAuth();
  const location = useLocation();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{
    type: 'warn' | 'error';
    text: string;
  } | null>(null);
  const [rateLimitRemaining, setRateLimitRemaining] = useState<number>(0);

  const listRef = useRef<HTMLDivElement | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiClient.getChat(matchId);
      setMessages(res.messages ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Chat is temporarily unavailable.');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    if (!incomingMessage) return;
    setMessages((prev) => {
      if (prev.some((m) => m.id === incomingMessage.id)) return prev;
      return [...prev, incomingMessage].slice(-100);
    });
  }, [incomingMessage]);

  useEffect(() => {
    if (rateLimitRemaining <= 0) return;
    const timer = window.setInterval(() => {
      setRateLimitRemaining((s) => (s <= 1 ? 0 : s - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [rateLimitRemaining]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!user || !trimmed || sending || rateLimitRemaining > 0) return;

    setSending(true);
    setSendFeedback(null);
    try {
      const res = await apiClient.sendChat(matchId, trimmed);
      setDraft('');
      if (res.message) {
        setMessages((prev) => {
          if (prev.some((m) => m.id === res.message!.id)) return prev;
          return [...prev, res.message!].slice(-100);
        });
      }
    } catch (err) {
      // Keep typed text on 422 / 429 / network errors!
      if (err instanceof ApiClientError) {
        if (err.status === 422) {
          setSendFeedback({
            type: 'warn',
            text:
              err.message ||
              'Message blocked by moderation. Please keep chat respectful.'
          });
        } else if (err.status === 429) {
          const waitSec = err.retryAfterSeconds ?? 10;
          setRateLimitRemaining(waitSec);
          setSendFeedback({
            type: 'warn',
            text: `Slow down: you can send another message in ${waitSec}s.`
          });
        } else {
          setSendFeedback({ type: 'error', text: err.message });
        }
      } else {
        setSendFeedback({
          type: 'error',
          text: 'Could not send message. Please try again.'
        });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="panel" aria-label="Live fan chat">
      <div className="panel__header">
        <h2 className="panel__title">Live Chat</h2>
      </div>

      {loading && messages.length === 0 ? (
        <div className="panel__body" aria-busy="true">
          <div className="skeleton" style={{ height: 140 }} />
        </div>
      ) : loadError && messages.length === 0 ? (
        <div className="panel__body">
          <div className="notice notice--warn" role="alert">
            <span>{loadError}</span>
            <button type="button" className="btn btn--sm" onClick={() => void loadHistory()}>
              <RefreshIcon />
              Retry
            </button>
          </div>
        </div>
      ) : (
        <div
          className="chat-messages"
          ref={listRef}
          tabIndex={0}
          role="region"
          aria-label="Chat messages"
          aria-live="polite"
        >
          {messages.length === 0 ? (
            <div style={{ color: 'var(--color-ink-muted)', fontSize: 14 }}>
              No messages yet. Start the match conversation.
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className="chat-msg">
                <span className="chat-msg__author">{m.userName ?? m.name ?? 'Fan'}:</span>
                <span>{m.text}</span>
              </div>
            ))
          )}
        </div>
      )}

      <div className="chat-form">
        {!user ? (
          <div className="notice">
            <span>Log in to join the live chat.</span>
            <Link
              to="/login"
              state={{ from: location.pathname }}
              className="btn btn--primary btn--sm"
            >
              Log in
            </Link>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)}>
            <label htmlFor="chat-input" className="sr-only">
              Chat message
            </label>
            <div className="chat-input-row">
              <input
                id="chat-input"
                type="text"
                className="text-input"
                maxLength={MAX_CHAT_LEN}
                placeholder="Say something about the match..."
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={sending}
              />
              <button
                type="submit"
                className="btn btn--primary"
                disabled={sending || rateLimitRemaining > 0 || draft.trim().length === 0}
                aria-label="Send chat message"
              >
                <SendIcon />
                <span>{sending ? 'Sending' : 'Send'}</span>
              </button>
            </div>
            <div className="chat-footer-row" style={{ marginTop: 6 }}>
              <span>
                {rateLimitRemaining > 0
                  ? `Rate limit: wait ${rateLimitRemaining}s`
                  : 'Moderated live chat'}
              </span>
              <span className="tabular">
                {draft.length}/{MAX_CHAT_LEN}
              </span>
            </div>
          </form>
        )}

        {sendFeedback && (
          <div
            className={`notice ${
              sendFeedback.type === 'warn' ? 'notice--warn' : 'notice--error'
            }`}
            role="status"
          >
            <span>{sendFeedback.text}</span>
          </div>
        )}
      </div>
    </section>
  );
}
