import React, {type ButtonHTMLAttributes} from 'react';
import { Button, Checkbox } from 'konsta/react';
import { useIntelligentUiMobile } from '../openui/mobile/IntelligentUiMobile';
import { SettingsMobileSwitch } from '../mobile/SettingsChrome';
import { SwitchItem } from '@openuidev/react-components';
import { Checkbox as KitCheckbox } from '@agy/v1-view/Checkbox';

export function V1Action({ref,primary=false,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{ref?:React.Ref<HTMLButtonElement>;primary?:boolean}) {
  const mobile=useIntelligentUiMobile();
  if(!mobile)return <button ref={ref} {...props}/>;
  return <Button inline rounded clear={!primary} {...props} ref={ref as React.Ref<HTMLElement>} data-v1-konsta="button"/>;
}

// Konsta's checkbox props target its wrapper; forward V1's field metadata to the one native input.
type BoxCarrierProps=React.HTMLAttributes<HTMLSpanElement>&{'data-label-id'?:string;'data-details-id'?:string};
export function V1BoxCarrier({children,'data-label-id':label,'data-details-id':details,...attrs}:BoxCarrierProps){
  return <span {...attrs}>{React.Children.map(children,child=>React.isValidElement<React.InputHTMLAttributes<HTMLInputElement>>(child)&&child.type==='input'?React.cloneElement(child,{'aria-labelledby':label,'aria-describedby':details}):child)}</span>;
}

export function V1Boolean({label,checked,onChange,toggle}:{label:string;checked:boolean;onChange:(value:boolean)=>void;toggle:boolean}){
  const mobile=useIntelligentUiMobile();
  const id=React.useId();
  if(!mobile)return toggle?<SwitchItem label={label} checked={checked} onChange={onChange}/>:<KitCheckbox label={label} checked={checked} onChange={onChange}/>;
  if(toggle)return <div className="agy-v1-ios-boolean"><label htmlFor={id}>{label}</label><SettingsMobileSwitch id={id} checked={checked} disabled={false} label={label} onChange={onChange}/></div>;
  return <label className="agy-v1-ios-boolean"><Checkbox component="span" checked={checked} onChange={e=>onChange(e.currentTarget.checked)} data-v1-konsta="checkbox"/>{label}</label>;
}
