// Inputs/Select.swift and DatePicker.swift, pinned upstream ddaec487.
// Preserve selection while the panel is open: only choosing an option or day writes.
import { useId, useState } from 'react';
import { Button } from 'konsta/react';
import { useStateField, type ComponentRenderProps } from '@openuidev/react-lang';
import { optionList, useFieldName, useFieldRules } from '@agy/openui-field/controls';
import { KonstaPopover } from './konstaPopover';
import { FieldRow, fieldAttrs } from './konstaFieldRow';

type Props=ComponentRenderProps<any>;
export function MobileSelect({props,statementId}:Props) {
  const id=useId(),name=useFieldName(props.label,statementId),field=useStateField(name,props.value);
  const value=String(field.value??''),rules=useFieldRules(name,props.rules,value),options=optionList(props.options);
  const label=props.label??props.placeholder??'Select...';
  return <FieldRow id={id} label={props.label} required={rules.required} error={rules.error}>
    <KonstaPopover view="Select" inline={false} attrs={{...fieldAttrs(id,props.label,props.placeholder,rules.required,rules.error),'aria-label':label,disabled:props.disabled===true,className:'agy-oiu-field-picker'}}
      panelName={label} trigger={<><span>{value ? options.find(o=>o.value===value)?.label??'' : props.placeholder??'Select...'}</span><span aria-hidden="true">⌄</span></>}>
      {close=><div role="listbox" aria-label={label} className="agy-oiu-options">
        {options.map((o,i)=><Button key={i} type="button" clear role="option" disabled={Array.isArray(props.options)&&props.options.some((v:any)=>v?.value===o.value&&v.disabled===true)} aria-selected={o.value===value}
          onClick={()=>{close();if(o.value){rules.clear();field.setValue(o.value);}}}>{o.label}{o.value===value&&<span aria-hidden="true">✓</span>}</Button>)}
      </div>}
    </KonstaPopover>
  </FieldRow>;
}
// A civil date is local, never UTC. setFullYear (instead of the Date(y,m,d)
// constructor) also preserves 4-digit years below 0100.
function day(y:number,m:number,d:number) {
  const date=new Date(0);date.setHours(0,0,0,0);date.setFullYear(y,m,d);return date;
}
const pattern=/^\d{4}-\d{2}-\d{2}$/;
export function civil(v:unknown):Date|undefined {
  if(typeof v!=='string'||!pattern.test(v))return;
  const [y,m,d]=v.split('-').map(Number),out=day(y,m-1,d);
  return out.getFullYear()===y&&out.getMonth()===m-1&&out.getDate()===d?out:undefined;
}
export function civilKey(d:Date) {return [String(d.getFullYear()).padStart(4,'0'),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
const fmt=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'short',day:'numeric'});
function Calendar({value,min,max,pick}:{value?:Date;min?:Date;max?:Date;pick:(v:string)=>void}) {
  const today=new Date(),start=value??(min&&today<min?min:max&&today>max?max:today);
  const [view,show]=useState(()=>day(start.getFullYear(),start.getMonth(),1));
  const y=view.getFullYear(),m=view.getMonth(),last=day(y,m+1,0).getDate();
  const bounds=!(min&&max&&min>max),lo=bounds&&min?civilKey(min):'',hi=bounds&&max?civilKey(max):'';
  const move=(n:number)=>show(day(y,m+n,1));
  return <div className="agy-oiu-calendar">
    <div className="agy-oiu-calendar-nav">
      <Button type="button" clear inline aria-label="Previous month" disabled={y<=1&&m===0||!!lo&&civilKey(day(y,m,0))<lo} onClick={()=>move(-1)}>‹</Button>
      <label><span>{view.toLocaleDateString('en-US',{month:'long',year:'numeric'})}</span>
        <input type="month" aria-label="Choose month" value={civilKey(view).slice(0,7)} min={lo?lo.slice(0,7):'0001-01'} max={hi?hi.slice(0,7):'9999-12'}
          onChange={e=>{const first=civil(e.currentTarget.value+'-01');if(first&&e.currentTarget.validity.valid)show(first);}}/></label>
      <Button type="button" clear inline aria-label="Next month" disabled={y===9999&&m===11||!!hi&&civilKey(day(y,m+1,1))>hi} onClick={()=>move(1)}>›</Button>
    </div>
    <div className="agy-oiu-calendar-days">{['Su','Mo','Tu','We','Th','Fr','Sa'].map(s=><small aria-hidden="true" key={s}>{s}</small>)}
      {Array.from({length:last},(_,i)=>{const d=day(y,m,i+1),iso=civilKey(d),selected=value&&civilKey(value)===iso;
        return <Button type="button" key={i} clear={!selected} rounded small aria-label={iso}
          style={i===0?{gridColumnStart:view.getDay()+1}:undefined} aria-pressed={!!selected}
          disabled={!!lo&&iso<lo||!!hi&&iso>hi} onClick={()=>pick(iso)}>{i+1}</Button>;})}
    </div></div>;
}
export function MobileDate({props,statementId}:Props) {
  const id=useId(),name=useFieldName(props.label,statementId),field=useStateField(name,props.value);
  const rules=useFieldRules(name,props.rules,field.value),[rangeError,setRangeError]=useState('');
  const error=rangeError||rules.error,v=civil(field.value),min=civil(props.min),max=civil(props.max),label=props.label??'Date';
  return <FieldRow id={id} label={props.label} required={rules.required} error={error}>
    <KonstaPopover view="DatePicker" inline={false} attrs={{...fieldAttrs(id,props.label,'Date',rules.required,error),'aria-label':label,disabled:props.disabled===true,className:'agy-oiu-field-picker'}}
      trigger={<><span>{v?civilKey(v).slice(2).replaceAll('-','/'):'Select date...'}</span><span aria-hidden="true">⌄</span></>} panelName={label} panelClass="agy-oiu-date-panel">
      {close=><><Calendar value={v} min={min} max={max} pick={s=>{
        const msg=pattern.test(props.min)&&s<props.min?'Choose '+(min?fmt.format(min):props.min)+' or later':
          pattern.test(props.max)&&s>props.max?'Choose '+(max?fmt.format(max):props.max)+' or earlier':'';
        setRangeError(msg);if(!msg){rules.clear();field.setValue(s);close();}
      }}/>{props.clearable===true&&v&&<Button clear type="button" onClick={()=>{setRangeError('');rules.clear();field.setValue('');close();}}>Clear</Button>}</>}
    </KonstaPopover>
  </FieldRow>;
}
