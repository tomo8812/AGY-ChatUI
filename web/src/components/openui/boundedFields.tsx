// Adapted from @openuidev/intelligent-ui-library@0.0.1/lib/{Input,TextArea}.
// Use the exact controls, field chrome and registration hooks; bound a user's
// complete UTF-16 edit before numeric conversion, form write or reactive write.
import { useId, useState, type ChangeEvent, type ReactNode } from 'react';
import { defineComponent, useStateField, type ComponentRenderProps } from '@openuidev/react-lang';
import { Input, TextArea } from '@openuidev/react-components';
import { library as upstream } from '@openuidev/intelligent-ui-library';
import { Field } from '@agy/openui-field/Field';
import { useFieldName,useFieldRules } from '@agy/openui-field/controls';
import { fieldStyles,names } from '@agy/openui-field/field.styles';
import { RICH_LIMITS } from '../shared-ui/RichExprEvaluator';

export interface BoundedFieldPresentation {
  label?:string; placeholder?:string; required:boolean; error?:string|null; numeric:boolean; rows?:number; value:string;
  change:(event:ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>void; blur:()=>void;
}
export function BoundedField({props,statementId,multiline,present}:ComponentRenderProps<any>&{
  multiline:boolean; present?:(field:BoundedFieldPresentation)=>ReactNode;
}){
  const name=useFieldName(props.label,statementId);
  const field=useStateField(name,props.value);
  const rules=useFieldRules(name,props.rules,field.value);
  const limitMessageId=useId();
  const [over,setOver]=useState(false);
  const [draft,setDraft]=useState<string|null>(null);
  const numeric=!multiline&&props.type==='number';
  function change(event:ChangeEvent<HTMLInputElement|HTMLTextAreaElement>){
    const value=event.currentTarget.value;
    if(value.length>RICH_LIMITS.maxExprLength){setOver(true);return;}
    setOver(false);rules.clear();
    if(!numeric){field.setValue(value);return;}
    setDraft(value);
    const parsed=Number(value.replace(/,/g,''));
    if(!value.trim())field.setValue(null);
    else if(Number.isFinite(parsed))field.setValue(parsed);
  }
  const error=over?'入力の上限を超えたため、変更を適用していません。':rules.error;
  const common={
    value:draft??String(field.value??''),placeholder:props.placeholder,
    'aria-label':props.label?undefined:props.placeholder,
    'aria-required':rules.required||undefined,'aria-invalid':error?true:undefined,
    'aria-describedby':over?limitMessageId:undefined,
    hasError:!!error,onChange:change,
    onBlur:()=>{setDraft(null);rules.check();},
  };
  if(present)return present({label:props.label,placeholder:props.placeholder,required:rules.required,error,numeric,
    rows:multiline?Math.min(20,Math.max(2,Math.round(props.rows??3))):undefined,
    value:common.value,change,blur:common.onBlur});
  return <><Field label={props.label} required={rules.required} error={rules.error}>
    {multiline?<TextArea {...common} className={fieldStyles.control+' '+names.control} rows={Math.min(20,Math.max(2,Math.round(props.rows??3)))}/>
      :<Input {...common} size="large" type="text" inputMode={numeric?'decimal':undefined}/>}
  </Field>{over&&<small className="agy-openui-input-limit" id={limitMessageId} role="alert">{error}</small>}</>;
}
function bounded(name:'Input'|'TextArea'){
  const base=upstream.components[name];
  return defineComponent({name,props:base.props,description:base.description,
    component:received=><BoundedField {...received} multiline={name==='TextArea'}/>});
}
export const boundedInput=bounded('Input'),boundedTextArea=bounded('TextArea');
