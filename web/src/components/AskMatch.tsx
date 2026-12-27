import { useState, type FormEvent } from 'react';
import { apiClient, ApiClientError } from '../lib/api';
import type { AskFact, AskResponse } from '../types/api';
import { RefreshIcon, SendIcon } from './Icons';
import './Panels.css';

interface AskMatchProps {
  matchId: string;
}

const SUGGESTED_QUESTIONS = [
  'Who is the top scorer?',
  'What is the current run rate?',
  'Who has taken the most wickets?',
  'How many extras have been conceded?'
];

function normalizeFacts(facts: AskResponse['facts']): AskFact[] {
  if (Array.isArray(facts)) return facts;
  if (facts && typeof facts === 'object') {
    return Object.entries(facts).map(([key, value]) => ({ key, value }));
  }
  return [];
}

export function AskMatch({ matchId }: AskMatchProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AskResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed || loading) return;

    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.askMatch(matchId, trimmed);
      setResult(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Ask the Match is temporarily unavailable. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const facts = result ? normalizeFacts(result.facts) : [];

  return (
    <section className="panel" aria-label="Ask the Match">
      <div className="panel__header">
        <h2 className="panel__title">Ask the Match</h2>
      </div>

      <div className="panel__body">
        <div className="ask-suggestions" aria-label="Suggested questions">
          {SUGGESTED_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              className="ask-chip"
              onClick={() => {
                setQuestion(q);
                void submitQuestion(q);
              }}
              disabled={loading}
            >
              {q}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit}>
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about this match
          </label>
          <div className="chat-input-row">
            <input
              id="ask-input"
              type="text"
              className="text-input"
              maxLength={200}
              placeholder="Ask about scores, batters, bowlers..."
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={loading}
            />
            <button
              type="submit"
              className="btn btn--primary"
              disabled={loading || question.trim().length === 0}
            >
              <SendIcon />
              <span>{loading ? 'Asking' : 'Ask'}</span>
            </button>
          </div>
        </form>

        {loading && (
          <div aria-busy="true" aria-label="Fetching grounded answer" style={{ marginTop: 12 }}>
            <div className="skeleton" style={{ height: 64 }} />
          </div>
        )}

        {error && !loading && (
          <div className="notice notice--warn" role="alert" style={{ marginTop: 12 }}>
            <span>{error}</span>
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => void submitQuestion(question)}
            >
              <RefreshIcon />
              Retry
            </button>
          </div>
        )}

        {result && !loading && (
          <div
            className={`ask-answer${result.answerable ? '' : ' ask-answer--refusal'}`}
            role="region"
            aria-label={result.answerable ? 'Grounded answer' : 'Question not answerable'}
          >
            <p className="ask-answer__text">{result.answer}</p>
            {facts.length > 0 && (
              <div className="ask-facts" aria-label="Supporting match facts">
                {facts.map((f) => (
                  <span key={f.key} className="ask-fact-pill">
                    {f.label ?? f.key}: <strong>{String(f.value)}</strong>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
