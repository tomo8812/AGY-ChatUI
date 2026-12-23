import {V1Action} from '../V1MobileChrome';
import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import './rich-number-input.css';
import { matchesSliderStep } from './slider-step';

interface RichNumberInputProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  sliderEntry?: boolean;
  onChange: (value: number) => void;
}

// Use text to keep edit states native number inputs sanitize away, e.g. "-", "1.".
// Do not interpret a comma as either a separator or a decimal mark.
const COMPLETE_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
const COMPOSITION_MESSAGE = '入力を確定してください。';
const NOT_APPLIED_MESSAGE = '入力した値はまだ適用されていません。入力し直してください。';

function normalizeNumber(text: string): string {
  return text.trim().replace(/[０-９＋－．−]/g, character =>
    character === '−' ? '-' : String.fromCharCode(character.charCodeAt(0) - 0xfee0));
}

function decimalPlaces(value: number): number {
  const [mantissa, exponent] = String(value).split('e');
  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent ?? 0));
}

function stepNumber(value: number, step: number, min: number, max: number, direction: -1 | 1): number {
  const base = Math.min(max, Math.max(min, value));
  const next = base + direction * step;
  const precision = Math.min(100, Math.max(decimalPlaces(base), decimalPlaces(step)));
  // Correct ordinary decimal addition artifacts without rounding a saved integer.
  return Math.min(max, Math.max(min, Number(next.toFixed(precision))));
}

export function RichNumberInput({label, value, min, max, step, unit, sliderEntry = false, onChange}: RichNumberInputProps) {
  const id = useId();
  const name = label || '値';
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [showError, setShowError] = useState(false);
  const text = draft ?? String(value);
  const amount = (number: number) => `${number}${unit ?? ''}`;
  const range = min === max ? `${amount(min)}を入力してください。` : `${amount(min)}～${amount(max)}の範囲で入力してください。`;

  const validate = (raw: string) => {
    const normalized = normalizeNumber(raw);
    const next = COMPLETE_NUMBER.test(normalized) ? Number(normalized) : NaN;
    if (!Number.isFinite(next)) return { message: `数値を最後まで入力してください。${range}` } as const;
    if (next < min || next > max) return { message: range } as const;
    if (sliderEntry && !matchesSliderStep(next, min, step)) {
      return { message: `${amount(min)}から${amount(step)}刻みで入力してください。` } as const;
    }
    // A draft can become numerically valid after a bounds change without
    // having been applied, or an author-defined onChange can transform it.
    return { message: next === value ? '' : NOT_APPLIED_MESSAGE, next } as const;
  };

  const { message } = validate(text);
  const error = showError ? message : '';
  // Synchronize native form validity also when the bound value or its limits
  // change elsewhere in the interactive answer.
  useLayoutEffect(() => {
    inputRef.current?.setCustomValidity(composing.current ? COMPOSITION_MESSAGE : message);
    // During the preceding edit, an unacknowledged candidate may have set
    // validity synchronously even if the settled validation message stayed ''.
  }, [message, text, value]);

  const acceptEdit = (input: HTMLInputElement, isComposing: boolean) => {
    const raw = input.value;
    setDraft(raw);
    if (isComposing) {
      input.setCustomValidity(COMPOSITION_MESSAGE);
      return;
    }
    const result = validate(raw);
    input.setCustomValidity(result.message);
    if (result.next !== undefined) {
      setShowError(false);
      if (result.next !== value) onChange(result.next);
    }
  };

  const applyStep = (direction: -1 | 1) => {
    const next = stepNumber(value, step, min, max, direction);
    inputRef.current?.setCustomValidity(validate(String(value)).message);
    setDraft(null);
    setShowError(false);
    if (next !== value) onChange(next);
  };

  // Reserve width from the declared range, not from the current draft.
  // Blur can normalize the text before the next click reaches a step button.
  const places = decimalPlaces(step);
  const fractionWidth = places ? places + 1 : 0;
  const controlSize = sliderEntry ? undefined : {
    '--rich-number-capacity': Math.min(24, Math.max(String(min).length, String(max).length,
      Math.max(String(Math.trunc(min)).length, String(Math.trunc(max)).length) + fractionWidth)),
    '--rich-number-unit-space': `${Math.min(8, [...(unit ?? '')].length) * .75}rem`,
  } as CSSProperties;

  return <div className={`field rich-number-input${sliderEntry ? ' rich-number-slider-entry' : ''}`}>
    {!sliderEntry && <label id={`${id}-label`} htmlFor={id}>{name}</label>}
    <div className="rich-number-controls" style={controlSize}>
      {!sliderEntry && <V1Action type="button" className="btn btn-secondary rich-number-step" aria-label={`${name}を減らす`}
        disabled={min === max || stepNumber(value, step, min, max, -1) === value}
        onClick={() => applyStep(-1)}><span className="rich-number-step-face" aria-hidden="true">−</span></V1Action>}
      <label className="rich-number-unit-row" htmlFor={id}>
        {sliderEntry && <span className="rich-visually-hidden">{name}</span>}
        <input id={id} ref={inputRef} type="text" role={sliderEntry ? undefined : 'spinbutton'} inputMode="decimal" autoComplete="off"
          value={text} aria-labelledby={sliderEntry ? undefined : `${id}-label`} aria-valuemin={sliderEntry ? undefined : min} aria-valuemax={sliderEntry ? undefined : max}
          aria-valuenow={!sliderEntry && value >= min && value <= max ? value : undefined}
          aria-valuetext={sliderEntry ? undefined : message ? `適用中の値: ${amount(value)}` : amount(value)}
          aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : sliderEntry ? `${id}-hint` : undefined}
          onCompositionStart={event => {
            composing.current = true;
            event.currentTarget.setCustomValidity(COMPOSITION_MESSAGE);
          }}
          onCompositionEnd={event => {
            composing.current = false;
            const input = event.currentTarget;
            acceptEdit(input, false);
            if (document.activeElement !== input) {
              setShowError(!input.validity.valid);
              if (input.validity.valid) setDraft(null);
            }
          }}
          onChange={event => acceptEdit(event.currentTarget, composing.current ||
            (event.nativeEvent as InputEvent).isComposing === true)}
          onBlur={event => {
            if (composing.current) return;
            const message = validate(event.currentTarget.value).message;
            event.currentTarget.setCustomValidity(message);
            setShowError(Boolean(message));
            if (!message) setDraft(null);
          }}
          onInvalid={() => setShowError(true)}
          onKeyDown={event => {
            if (sliderEntry || event.nativeEvent.isComposing || composing.current || min === max || event.altKey ||
                event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              applyStep(event.key === 'ArrowUp' ? 1 : -1);
            }
          }}
        />
        {unit && <span className="rich-input-unit" aria-hidden="true">{unit}</span>}
      </label>
      {!sliderEntry && <V1Action type="button" className="btn btn-secondary rich-number-step" aria-label={`${name}を増やす`}
        disabled={min === max || stepNumber(value, step, min, max, 1) === value}
        onClick={() => applyStep(1)}><span className="rich-number-step-face" aria-hidden="true">+</span></V1Action>}
    </div>
    {sliderEntry && <span className="rich-number-hint" id={`${id}-hint`}>{range} {amount(min)}から{amount(step)}刻みです。</span>}
    {/* Reserve the actual message's height before blur. Otherwise pressing a
        nearby button reveals the error on pointer-down and moves the button
        out from under the pointer before its click event can fire. */}
    {message && <small id={`${id}-error`} className="rich-number-error"
      data-visible={Boolean(error)} role={error ? 'alert' : undefined} aria-hidden={error ? undefined : true}>
      {message} 適用中の値: {amount(value)}
    </small>}
  </div>;
}
