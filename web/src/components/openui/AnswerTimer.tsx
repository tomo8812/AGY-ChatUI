import { useEffect, useRef, useState } from 'react';
import { Button } from '@openai/apps-sdk-ui/components/Button';
import { defineComponent, useIsStreaming, useStateField } from '@openuidev/react-lang';
import { library as upstream } from '@openuidev/intelligent-ui-library';
import { useFieldName } from '@agy/openui-field/controls';
import './AnswerTimer.css';

// The v87 answer timer retains the OpenUI 0.0.1 countdown and state binding
// (MIT, see docs/licenses). Its controls use the same SDK Button as all answers.
function clock(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds % 3600 / 60);
  const s = seconds % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s).padStart(2, '0')}`;
}

function AnswerTimer({ seconds, onSecondsChange, label, disabled }: {
  seconds: number; onSecondsChange: (value: number) => void; label?: string; disabled: boolean;
}) {
  const left = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const [running, setRunning] = useState(false);
  const live = useRef({ left, setValue: onSecondsChange });
  live.current = { left, setValue: onSecondsChange };
  const [startedAt, setStartedAt] = useState<number | null>(null);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      const next = Math.max(0, live.current.left - 1);
      live.current.left = next;
      live.current.setValue(next);
      if (next === 0) setRunning(false);
    }, 1000);
    return () => clearInterval(id);
  }, [running]);
  const toggle = () => {
    if (!running && startedAt === null) setStartedAt(left);
    setRunning(!running);
  };
  const reset = () => {
    setRunning(false);
    if (startedAt !== null) onSecondsChange(startedAt);
    setStartedAt(null);
  };
  const done = left === 0 && startedAt !== null;
  return (
    <div className="openui-intelligent-timer" data-state={done ? 'done' : running ? 'running' : undefined}
      role="timer" aria-label={label || 'Timer'}>
      <div className="openui-intelligent-timer-read">
        {label && <span className="openui-intelligent-field-label">{label}</span>}
        <span className="openui-intelligent-timer-time">{clock(left)}</span>
      </div>
      <div className="openui-intelligent-timer-actions">
        <Button color={running ? 'danger' : 'success'} variant="solid" size="lg" disabled={disabled || left === 0} onClick={toggle}>
          {running ? 'Pause' : startedAt === null || left === 0 ? 'Start' : 'Resume'}
        </Button>
        <Button color="primary" variant="outline" size="lg" disabled={disabled || startedAt === null} onClick={reset}>Reset</Button>
      </div>
    </div>
  );
}

export const v87Timer = defineComponent({
  name: 'Timer',
  props: upstream.components.Timer.props,
  description: upstream.components.Timer.description,
  component: function TimerBinding({ props, statementId }) {
    const field = useStateField(useFieldName(props.label, statementId), props.seconds);
    const streaming = useIsStreaming();
    return <AnswerTimer seconds={typeof field.value === 'number' ? field.value : Number(field.value)}
      onSecondsChange={field.setValue} label={props.label} disabled={streaming} />;
  },
});
