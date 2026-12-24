import React,{type ButtonHTMLAttributes} from 'react';
import { SwitchItem } from '@openuidev/react-components';
import { Checkbox as KitCheckbox } from '@agy/v1-view/Checkbox';
export function V1Action({ref,primary:_primary,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{ref?:React.Ref<HTMLButtonElement>;primary?:boolean}){
  return <button ref={ref} {...props}/>;
}
export function V1Boolean({label,checked,onChange,toggle}:{label:string;checked:boolean;onChange:(value:boolean)=>void;toggle:boolean}){
  return toggle?<SwitchItem label={label} checked={checked} onChange={onChange}/>:<KitCheckbox label={label} checked={checked} onChange={onChange}/>;
}
