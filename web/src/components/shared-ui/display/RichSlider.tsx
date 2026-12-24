import { useState } from 'react';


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
  const [revision, setRevision] = useState(0);
  // A native range cannot place its thumb at an off-grid bound value. Keep
  // that value intact, but use the selectable position for the entire track.
  const thumb = sliderThumbValue(value, min, max, step);
  const label = name || '値';
  const disabled = min === max;
  const mismatch = !exactInput && thumb !== value;
  const hintId = `${id}-position`;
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
    <KitSlider presentation="rich" inputId={id} describedBy={mismatch?hintId:undefined}
      valueText={unit?String(thumb)+unit:undefined} disabled={disabled} label=""
      value={thumb} min={min} max={max} step={step} onChange={accept}/>
    {mismatch && <small id={hintId} className="rich-slider-position">
      <span aria-hidden="true">つまみ: {thumb}{unit}</span>
      <span className="rich-visually-hidden">現在の値は{value}{unit}です。</span>
    </small>}
    {exactInput && <RichNumberInput key={revision} label={`${label}を直接入力`} value={value}
      min={min} max={max} step={step} unit={unit} sliderEntry onChange={onChange} />}
  </div>;
}
