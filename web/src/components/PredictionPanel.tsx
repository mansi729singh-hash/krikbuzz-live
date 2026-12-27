import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiClient, ApiClientError } from '../lib/api';
import type {
  NextPrediction,
  PredictionBucket,
  PredictionRecord
} from '../types/api';
import { LockIcon, RefreshIcon } from './Icons';
import './Panels.css';

interface PredictionPanelProps {
  matchId: string;
  loopNo?: number;
  nextPrediction: NextPrediction | null;
  overResultNonce: number;
  onPredictionSubmitted?: () => void;
}

const BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function PredictionPanel({
  matchId,
  loopNo,
  nextPrediction,
  overResultNonce,
  onPredictionSubmitted
}: PredictionPanelProps) {
  const { user } = useAuth();
  const location = useLocation();

  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [totalPoints, setTotalPoints] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [unavailableError, setUnavailableError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'warn' | 'error'; text: string } | null>(
    null
  );

  const loadMyPredictions = useCallback(async () => {
    if (!user) {
      setPredictions([]);
      setTotalPoints(0);
      return;
    }
    setLoading(true);
    setUnavailableError(null);
    try {
      const res = await apiClient.getMyPredictions(matchId);
      const list = res.predictions ?? [];
      setPredictions(list);
      const computed =
        res.totalPoints ??
        list.reduce((sum, p) => sum + (typeof p.points === 'number' ? p.points : 0), 0);
      setTotalPoints(computed);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 404 || err.status >= 500)) {
        setUnavailableError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [matchId, user]);

  useEffect(() => {
    void loadMyPredictions();
  }, [loadMyPredictions, overResultNonce]);

  const currentPrediction = nextPrediction
    ? predictions.find(
        (p) =>
          p.innings === nextPrediction.innings &&
          p.over === nextPrediction.over &&
          (loopNo === undefined || p.loopNo === undefined || p.loopNo === loopNo)
      )
    : undefined;

  const handleSelectBucket = async (bucket: PredictionBucket) => {
    if (!user || !nextPrediction || submitting || currentPrediction) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiClient.submitPrediction(
        matchId,
        nextPrediction.innings,
        nextPrediction.over,
        bucket
      );
      setFeedback({
        type: 'ok',
        text: `Locked in ${bucket} runs for Innings ${nextPrediction.innings}, Over ${nextPrediction.over}.`
      });
      await loadMyPredictions();
      onPredictionSubmitted?.();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await loadMyPredictions();
        const reason =
          err.code === 'OVER_LOCKED'
            ? 'That over has already started and predictions are locked.'
            : err.code === 'ALREADY_PREDICTED'
              ? 'You already submitted a prediction for this over.'
              : err.message;
        setFeedback({ type: 'warn', text: reason });
      } else if (err instanceof ApiClientError) {
        setFeedback({ type: 'error', text: err.message });
      } else {
        setFeedback({ type: 'error', text: 'Could not submit prediction. Please try again.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="panel" aria-label="Over predictions">
      <div className="panel__header">
        <h2 className="panel__title">Predict Next Over</h2>
        {user && (
          <span className="tabular" style={{ fontWeight: 700, fontSize: 16 }}>
            {totalPoints} pts
          </span>
        )}
      </div>

      <div className="panel__body">
        {nextPrediction ? (
          <p className="predict-over-label">
            Innings {nextPrediction.innings} · Over {nextPrediction.over}: how many runs?
          </p>
        ) : (
          <p className="predict-over-label">
            <LockIcon style={{ display: 'inline', verticalAlign: '-2px', marginRight: 6 }} />
            No upcoming over open for prediction right now.
          </p>
        )}

        <div
          className="predict-options"
          role="radiogroup"
          aria-label="Predicted runs bucket"
        >
          {BUCKETS.map((bucket) => {
            const isSelected = currentPrediction?.bucket === bucket;
            const disabled = !user || !nextPrediction || submitting || Boolean(currentPrediction);
            return (
              <button
                key={bucket}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className="predict-option"
                disabled={disabled}
                onClick={() => void handleSelectBucket(bucket)}
              >
                {bucket}
              </button>
            );
          })}
        </div>

        <div className="predict-meta">
          <span>Exact bucket: 10 pts · Adjacent: 3 pts</span>
          {submitting && <span>Submitting...</span>}
        </div>

        {!user && (
          <div className="notice">
            <span>Log in to lock your over prediction and earn points.</span>
            <Link
              to="/login"
              state={{ from: location.pathname }}
              className="btn btn--primary btn--sm"
            >
              Log in
            </Link>
          </div>
        )}

        {feedback && (
          <div
            className={`notice ${
              feedback.type === 'ok'
                ? 'notice--ok'
                : feedback.type === 'warn'
                  ? 'notice--warn'
                  : 'notice--error'
            }`}
            role="status"
          >
            <span>{feedback.text}</span>
          </div>
        )}

        {unavailableError && (
          <div className="notice notice--warn" role="alert" style={{ marginTop: 8 }}>
            <span>Predictions temporarily unavailable ({unavailableError}).</span>
            <button type="button" className="btn btn--sm" onClick={() => void loadMyPredictions()}>
              <RefreshIcon />
              Retry
            </button>
          </div>
        )}

        {user && loading && predictions.length === 0 && (
          <div className="skeleton" style={{ height: 48, marginTop: 12 }} />
        )}

        {user && predictions.length > 0 && (
          <div className="predict-history">
            <h3 className="predict-history__title">Your Recent Predictions</h3>
            <ul className="predict-history__list">
              {predictions.slice(0, 5).map((p, idx) => (
                <li
                  key={p.id ?? `${p.innings}-${p.over}-${idx}`}
                  className="predict-history__item"
                >
                  <span>
                    Inn {p.innings} Ov {p.over}: <strong>{p.bucket}</strong>
                  </span>
                  <span className={`status-tag status-tag--${p.status}`}>
                    {p.status === 'settled' && p.points !== null
                      ? `+${p.points} pts`
                      : p.status}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
