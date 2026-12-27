import { useState, type FormEvent } from 'react';
import { useVoiceAsk } from '../hooks/useVoiceAsk';
import { apiClient, ApiClientError } from '../lib/api';
import type { AskFact, AskResponse } from '../types/api';
import { MicIcon, RefreshIcon, SendIcon, StopSquareIcon, VolumeIcon } from './Icons';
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

  const voice = useVoiceAsk({
    onTranscript: (text) => {
      setQuestion(text);
    }
  });

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed || loading) return;

    if (voice.listening) {
      voice.stopListening();
    }
    voice.stopSpeaking();
    voice.clearVoiceError();

    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.askMatch(matchId, trimmed);
      setResult(res);
      if (voice.synthesisSupported && voice.autoSpeak && res.answer) {
        voice.speak(res.answer);
      }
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
        {voice.synthesisSupported && (
          <button
            type="button"
            className="btn btn--sm"
            aria-pressed={voice.autoSpeak}
            onClick={voice.toggleAutoSpeak}
            aria-label={voice.autoSpeak ? 'Mute spoken answers' : 'Enable spoken answers'}
          >
            <VolumeIcon />
            <span>{voice.autoSpeak ? 'Voice On' : 'Muted'}</span>
          </button>
        )}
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
          <div className="ask-input-group">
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
            {voice.recognitionSupported && (
              <button
                type="button"
                className={`btn ask-mic-btn${voice.listening ? ' btn--danger' : ''}`}
                onClick={voice.toggleListening}
                disabled={loading}
                aria-pressed={voice.listening}
                aria-label={voice.listening ? 'Stop voice input' : 'Start voice input'}
                title={voice.listening ? 'Stop listening' : 'Speak your question (en-IN)'}
              >
                {voice.listening ? <StopSquareIcon /> : <MicIcon />}
              </button>
            )}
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

        {voice.listening && (
          <div className="ask-listening-bar" role="status" aria-live="polite">
            <span>
              <span className="ask-listening-dot" aria-hidden="true" />
              Listening (en-IN)... Speak, then review and press Ask.
            </span>
            <button type="button" className="btn btn--sm" onClick={voice.stopListening}>
              Stop
            </button>
          </div>
        )}

        {voice.voiceError && (
          <div className="notice notice--warn" role="status" style={{ marginTop: 10 }}>
            <span>{voice.voiceError}</span>
          </div>
        )}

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

            {voice.synthesisSupported && result.answer && (
              <div className="ask-answer__actions">
                {voice.speaking ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--danger"
                    onClick={voice.stopSpeaking}
                  >
                    <StopSquareIcon />
                    <span>Stop speaking</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => voice.speak(result.answer)}
                  >
                    <VolumeIcon />
                    <span>Read aloud</span>
                  </button>
                )}
              </div>
            )}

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
