import { ListInput } from 'konsta/react';
import type { ReactNode } from 'react';
type FieldProps = {id:string; label?:string; placeholder?:string; required?:boolean; error?:string|null; children:ReactNode};
export function FieldRow({id,label,placeholder,required,error,children}: FieldProps) {
  return <ListInput component="div" outline className="agy-oiu-field"
    label={label ? <label htmlFor={id}>{label}{required && <span aria-hidden="true"> *</span>}</label> : undefined}
    placeholder={placeholder} input={children}
    error={error ? <span id={id+'-error'} role="alert">{error}</span> : undefined} />;
}
export function fieldAttrs(id:string,label?:string,placeholder?:string,required?:boolean,error?:string|null) {
  return {id,'aria-label':label?undefined:placeholder,'aria-required':required||undefined,
    'aria-invalid':error?true:undefined,'aria-describedby':error?id+'-error':undefined};
}
