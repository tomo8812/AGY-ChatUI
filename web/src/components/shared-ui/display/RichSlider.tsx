import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {Range} from 'konsta/react';
import {useIntelligentUiMobile} from '../../openui/mobile/IntelligentUiMobile';
import { Slider as KitSlider } from '@agy/v1-view/Slider';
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
  onChange: (value: number) => void;
}

/** Native range plus an optional editor for the same declared browser-local bind. */
export function RichSlider({ id, name, value, min, max, step, unit, exactInput = false, onChange }: Props) {
  const mobile=useIntelligentUiMobile();
  const [revision, setRevision] = useState(0);
  // A native range cannot place its thumb at an off-grid bound value. Keep
  // that value intact, but use the selectable position for the entire track.
  const thumb = sliderThumbValue(value, min, max, step);
  const ratio = max > min ? (thumb - min) / (max - min) : 0;
  const label = name || '値';
  const disabled = min === max;
  const mismatch = !exactInput && thumb !== value;
  const hintId = `${id}-position`;
  const rangeRef=useRef<HTMLDivElement>(null);
  // The pinned upstream Slider owns one native input but exposes no input ref
  // or described-by prop. Attach V1's label and optional off-grid description
  // to that exact control; the upstream input never shares ownership of state.
  useLayoutEffect(()=>{
    const el=rangeRef.current?.querySelector<HTMLInputElement>('input[type="range"]');
    if(!el)return;
    el.id=id; el.removeAttribute('aria-label');
    if(mismatch)el.setAttribute('aria-describedby',hintId);else el.removeAttribute('aria-describedby');
    if(unit)el.setAttribute('aria-valuetext',String(thumb)+unit);else el.removeAttribute('aria-valuetext');
    el.disabled=disabled; if(disabled)el.max=String(max);
  },[id,mismatch,hintId,unit,thumb,disabled,max,mobile]);
  function accept(next:number){
        if(!disabled&&Number.isFinite(next)){
          if(exactInput)setRevision(current=>current+1);
          onChange(Math.min(max,Math.max(min,next)));
        }
        }
  return <div className={`rich-slider${exactInput ? ' rich-slider-editable' : ''}`}>
    <label className={`rich-slider-label${name || exactInput ? '' : ' rich-visually-hidden'}`} htmlFor={id}>{label}</label>
    {!exactInput && <output className="rich-slider-value" htmlFor={id} aria-hidden="true">
      {mismatch && <span className="rich-slider-current">現在 </span>}
      {value}{unit && <span className="rich-slider-unit">{unit}</span>}
    </output>}
    <div ref={rangeRef} className="rich-range" data-disabled={disabled || undefined}
      style={{ '--rich-range-percent': (ratio * 100) + '%' } as CSSProperties}>
      {mobile?<Range inputId={id} value={thumb} min={min} max={disabled?min+1:max} step={step} disabled={disabled} data-v1-konsta="range" onChange={e=>accept(e.currentTarget.valueAsNumber)}/>:<>      <span className="rich-range-rail" aria-hidden="true"><span className="rich-range-fill" /></span>
      <KitSlider label="" value={thumb} min={min} max={max} step={step} onChange={accept}/></>}
    </div>
    {mismatch && <small id={hintId} className="rich-slider-position">
      <span aria-hidden="true">つまみ: {thumb}{unit}</span>
      <span className="rich-visually-hidden">現在の値は{value}{unit}です。</span>
    </small>}
    {exactInput && <RichNumberInput key={revision} label={`${label}を直接入力`} value={value}
      min={min} max={max} step={step} unit={unit} sliderEntry onChange={onChange} />}
  </div>;
}
