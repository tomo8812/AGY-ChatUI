import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronIcon } from '../../Icons';

function formatRemaining(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  const pair = (n: number) => String(n).padStart(2, '0');
  return (hours ? hours + ':' : '') + pair(minutes) + ':' + pair(seconds);
}

export function RichCountdown({ durationSeconds, label, onCompletionChange }: {
  durationSeconds: number; label: string; onCompletionChange?: (done: boolean) => void;
}) {
  const labelId = useId();
  const duration = durationSeconds * 1000;
  const [remaining, setRemaining] = useState(duration);
  const [deadline, setDeadline] = useState<number | null>(null);
  const running = deadline !== null;
  const completed = remaining === 0;
  const used = remaining !== duration || running;
  const progress = Math.ceil(remaining / 1000);
  const reporter = useRef(onCompletionChange);
  const previousDuration = useRef(duration);
  useLayoutEffect(() => { reporter.current = onCompletionChange; }, [onCompletionChange]);
  useLayoutEffect(() => {
    if (previousDuration.current === duration) return;
    previousDuration.current = duration;
    setDeadline(null);
    setRemaining(duration);
    reporter.current?.(false);
  }, [duration]);

  // The monotonic deadline, not the count of callbacks, defines the time
  // remaining. Delayed callbacks in a throttled tab cannot extend the timer.
  useEffect(() => {
    if (deadline === null) return;
    let tickId: number | undefined;
    const tick = () => {
      window.clearTimeout(tickId);
      const next = Math.max(0, deadline - performance.now());
      setRemaining(next);
      if (next === 0) {
        setDeadline(null);
        reporter.current?.(true);
      } else tickId = window.setTimeout(tick, (next % 1000 || 1000) + 12);
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(tickId);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [deadline]);

  function toggle() {
    if (deadline !== null) {
      const next = Math.max(0, deadline - performance.now());
      setRemaining(next);
      setDeadline(null);
      if (next === 0) reporter.current?.(true);
    } else {
      const amount = remaining || duration;
      setRemaining(amount);
      setDeadline(performance.now() + amount);
      reporter.current?.(false);
    }
  }

  return <div className="rich-countdown rich-widget-surface" role="group" aria-labelledby={labelId}>
    <strong className="rich-countdown-caption" id={labelId}>{label}</strong>
    <span role="timer" aria-labelledby={labelId} className="rich-countdown-time">{formatRemaining(remaining)}</span>
    <progress className="rich-countdown-meter" aria-hidden="true" value={progress} max={durationSeconds} />
    <div className="rich-countdown-actions">
      <button type="button" className="btn btn-primary" onClick={toggle}>
        {running ? '一時停止' : completed ? 'もう一度' : used ? '再開' : '開始'}
      </button>
      <button type="button" className="btn btn-secondary" aria-disabled={!used} onClick={() => {
        if (!used) return;
        setDeadline(null);
        setRemaining(duration);
        reporter.current?.(false);
      }}>リセット</button>
    </div>
    <span className="rich-countdown-status" role="status">
      {running ? '計測中' : completed ? 'タイマー終了' : used ? '一時停止中' : ''}
    </span>
  </div>;
}

export function RichFlashcard({ front, back, hint, label }: {
  front: string; back: string; hint?: string; label?: string;
}) {
  const [revealed, setRevealed] = useState(false);
  const surfaceId = useId();
  const promptId = useId();
  const hintId = useId();
  const actionId = useId();
  return <div className="rich-flashcard rich-widget-surface" role="group" aria-label={label || '暗記カード'}>
    <button type="button" className="rich-flashcard-trigger" aria-expanded={revealed} aria-controls={surfaceId}
      aria-labelledby={actionId + ' ' + promptId} aria-describedby={hint ? hintId : undefined}
      onClick={() => setRevealed(open => !open)}>
      <span className="rich-flashcard-prompt" id={promptId}>{front}</span>
      {hint && <span className="rich-flashcard-hint" id={hintId}>{hint}</span>}
      <span className="rich-flashcard-action">
        <span id={actionId}>{revealed ? '答えを隠す' : '答えを見る'}</span>
        <ChevronIcon size={14} dir={revealed ? 'up' : 'down'} aria-hidden="true"/>
      </span>
    </button>
    <div id={surfaceId} className="rich-flashcard-answer" hidden={!revealed}>{back}</div>
  </div>;
}
