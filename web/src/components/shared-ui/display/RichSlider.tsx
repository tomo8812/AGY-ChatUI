import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { RichNumberInput } from './RichNumberInput';
import { sliderThumbValue } from './slider-step';
import './rich-slider.css';

interface Props {
  id: string;
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  exactInput?: boolean;
  onChange?: (value: number) => void;
}

/** Native range plus an optional editor for the same declared browser-local bind. */
export function RichSlider({ id, name, value, min, max, step, unit, exactInput = false, onChange }: Props) {
  const [revision, setRevision] = useState(0);
  const touchPointer = useRef<number | null>(null);
  const [touchPressed, setTouchPressed] = useState(false);
  const clearTouchPress = useCallback((pointerId?: number) => {
    if (pointerId !== undefined && pointerId !== touchPointer.current) return;
    touchPointer.current = null;
    setTouchPressed(false);
  }, []);
  // A native range cannot place its thumb at an off-grid bound value. Keep
  // that value intact, but use the selectable position for the entire track.
  const thumb = sliderThumbValue(value, min, max, step);
  const ratio = max > min ? (thumb - min) / (max - min) : 0;
  const label = name || '値';
  const disabled = min === max;
  useEffect(() => { if (disabled) clearTouchPress(); }, [clearTouchPress, disabled]);
  const mismatch = !exactInput && thumb !== value;
  const hintId = `${id}-position`;
  return <div className={`rich-slider${exactInput ? ' rich-slider-editable' : ''}`}>
    <label className={`rich-slider-label${name || exactInput ? '' : ' rich-visually-hidden'}`} htmlFor={id}>{label}</label>
    {!exactInput && <output className="rich-slider-value" htmlFor={id} aria-hidden="true">
      {mismatch && <span className="rich-slider-current">現在 </span>}
      {value}{unit && <span className="rich-slider-unit">{unit}</span>}
    </output>}
    <div className="rich-range" data-disabled={disabled || undefined} data-touch-pressed={!disabled && touchPressed || undefined}
      style={{ '--rich-range-percent': (ratio * 100) + '%' } as CSSProperties}>
      <span className="rich-range-rail" aria-hidden="true"><span className="rich-range-fill" /></span>
      <input id={id} type="range" aria-valuetext={unit ? `${thumb}${unit}` : undefined}
        aria-describedby={mismatch ? hintId : undefined}
        value={thumb} min={min} max={max} step={step} disabled={disabled} readOnly={!onChange}
        onPointerDown={onChange ? event => {
          // Mobile browsers do not reliably match :active for the held range.
          // Track only the visual press; native input still owns the gesture.
          if (event.pointerType !== 'touch' || !event.isPrimary || disabled) return;
          touchPointer.current = event.pointerId;
          setTouchPressed(true);
        } : undefined}
        onPointerUp={event => clearTouchPress(event.pointerId)}
        onPointerCancel={event => clearTouchPress(event.pointerId)}
        onLostPointerCapture={event => clearTouchPress(event.pointerId)}
        onBlur={() => clearTouchPress()}
        onChange={onChange ? event => {
          const next = event.currentTarget.valueAsNumber;
          if (Number.isFinite(next)) {
            // Moving the range explicitly supersedes a draft, including its
            // form validation constraint. Ordinary ranges have no draft.
            if (exactInput) setRevision(current => current + 1);
            onChange(Math.min(max, Math.max(min, next)));
          }
        } : undefined} />
    </div>
    {mismatch && <small id={hintId} className="rich-slider-position">
      <span aria-hidden="true">つまみ: {thumb}{unit}</span>
      <span className="rich-visually-hidden">現在の値は{value}{unit}です。</span>
    </small>}
    {exactInput && onChange && <RichNumberInput key={revision} label={`${label}を直接入力`} value={value}
      min={min} max={max} step={step} unit={unit} sliderEntry onChange={onChange} />}
  </div>;
}
