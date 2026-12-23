import {useId,type ReactNode} from 'react';
import {type ComponentRenderProps,type Library,defineComponent,reactive,useStateField,useIsStreaming,useCreateFormValidation,FormValidationContext,FormNameContext} from '@openuidev/react-lang';
import {Calendar,Select as PopupSelect,SelectTrigger,SelectValue,SelectItem,SelectContent} from '@openuidev/react-components';
import {optionList,useFieldName,useFieldRules,useRunAction} from '@agy/openui-field/controls';
import {z} from 'zod/v4';
import {Checkbox,RadioGroup,Radio,SegmentedControl,Button} from './controls/Controls';
import {Input,Textarea,Form} from './controls/Fields';
import {BoundedField} from '../boundedFields';
import {RICH_LIMITS} from '../../shared-ui/RichExprEvaluator';
import {KonstaCelebrationHost} from '../mobile/konstaCelebration';
import {useIntelligentUiMobile} from '../mobile/IntelligentUiMobile';
import {civil,civilKey} from '../mobile/konstaPickers';
import {AnchoredPopover} from './structure/AnchoredPopover';
import './controls/controls.css';

type View=ComponentRenderProps<any>;
const tag={'data-agy-batch':'controls'};
// Native mobile pickers/gestures and Konsta buttons stay in the existing mobile
// library. The common schema is used on both platforms.
export const controlsMobileNames=['Radio','Form'];
function Field({id,label,required,error,children}:{id:string,label?:string,required?:boolean,error?:string|null,children:ReactNode}){
 return <div className="oi-field">{label&&<label htmlFor={id}>{label}{required?' *':''}</label>}{children}{error&&<small id={id+'-error'} role="alert">{error}</small>}</div>;
}
function ButtonView({props:p,renderNode}:View){
 const action=useRunAction(),paused=useIsStreaming(),label=String(p.label??'');
 return <Button {...tag} variant={p.variant} size={p.size} color={p.color} disabled={paused||p.disabled} loading={p.loading} pill={p.pill} block={p.block} onClick={()=>action(label,p.action,true)}>
  {p.icon&&renderNode({type:'element',partial:false,typeName:'Icon',props:{name:p.icon,size:'sm'}})}{label}</Button>;
}
function FieldInput(received:View&{area?:boolean}){
 const p=received.props,id=useId(),paused=useIsStreaming();
 return <BoundedField {...received} multiline={!!received.area} present={f=>{
  const attrs={...tag,id,value:f.value,required:f.required,'aria-label':f.label?undefined:f.placeholder,disabled:paused||p.disabled,error:!!f.error,placeholder:f.placeholder,onBlur:f.blur,maxLength:RICH_LIMITS.maxExprLength};
  return <Field {...f} id={id}>{received.area?<Textarea {...attrs} rows={f.rows} onChange={(_,e)=>f.change(e)}/>:
    <Input {...attrs} type={f.numeric?'text':p.type} inputMode={f.numeric?'decimal':undefined} onChange={(_,e)=>f.change(e)}/>}</Field>;
 }}/>;
}
function FieldCheck({props:p,statementId}:View){
 const id=useId(),name=useFieldName(p.label,statementId),field=useStateField(name,p.checked),paused=useIsStreaming();
 const checked=field.value===true,rules=useFieldRules(name,p.rules,checked||'');
 return <Field id={id} error={rules.error}><Checkbox {...tag} id={id} disabled={paused||p.disabled} checked={checked} required={rules.required}
 aria-invalid={rules.error?true:undefined} aria-describedby={rules.error?id+'-error':undefined}
 label={p.lineThrough&&checked?<s>{p.label}</s>:p.label} onChange={v=>{rules.clear();field.setValue(v);}}/></Field>;
}
function FieldChoices({props:p,statementId,kind}:View&{kind:'Select'|'Radio'|'RadioGroup'|'SegmentedControl'}){
 const id=useId(),name=useFieldName(p.label,statementId),field=useStateField(name,p.value),value=String(field.value??''),rules=useFieldRules(name,p.rules,value);
 const paused=useIsStreaming()||p.disabled===true;
 const disabledOptions=new Set((Array.isArray(p.options)?p.options:[]).filter((v:any)=>v?.disabled===true).map((v:any)=>v.value));
 const options=kind==='Radio'?[{value:p.option,label:p.label??p.option,description:undefined,disabled:paused}]:optionList(p.options).map(o=>({...o,disabled:disabledOptions.has(o.value)}));
 function change(v:string){if(paused||disabledOptions.has(v))return;rules.clear();field.setValue(v);}
 if(kind==='SegmentedControl')return <SegmentedControl {...tag} options={options} value={value} onChange={change} disabled={paused} data-block={p.block?'':undefined} aria-label={p.label??'選択'}/>;
 return <Field id={id} label={kind==='Radio'?undefined:p.label} required={rules.required} error={rules.error}>{kind==='Select'?
 <span {...tag} data-agy-batch-picker="" data-d-component="select"><PopupSelect value={value} disabled={paused} onValueChange={v=>v&&change(v)}>
 <SelectTrigger id={id} size="lg" aria-label={p.label??p.placeholder??'選択'} aria-required={rules.required||undefined}><SelectValue placeholder={p.placeholder??'Select...'}/></SelectTrigger>
 <SelectContent>{options.map(o=><SelectItem key={o.value} value={o.value} disabled={o.disabled}>{o.label}</SelectItem>)}</SelectContent></PopupSelect></span>:
 <RadioGroup {...tag} id={id} value={value} aria-label={p.label??'選択'} onChange={change} disabled={paused} required={rules.required} direction={p.direction??(p.variant&&p.variant!=='pills'?'col':'row')}>
  {options.map(o=><Radio key={o.value} value={o.value} disabled={o.disabled}>{o.label}{o.description&&<small> {o.description}</small>}</Radio>)}</RadioGroup>}</Field>;
}
function DesktopDate({props:p,statementId}:View){
 const id=useId(),name=useFieldName(p.label,statementId),field=useStateField(name,p.value),rules=useFieldRules(name,p.rules,field.value),paused=useIsStreaming()||p.disabled===true;
 const value=civil(field.value),lo=civil(p.min),hi=civil(p.max),disabled:Array<{before:Date}|{after:Date}>=[];
 if(lo)disabled.push({before:lo});if(hi)disabled.push({after:hi});
 const label=value?civilKey(value).slice(2).replaceAll('-','/'):'Select date...';
 return <Field id={id} label={p.label} required={rules.required} error={rules.error}>
 <span {...tag} data-agy-batch-picker="" data-d-component="date-picker"><AnchoredPopover disabled={paused} trigger={<span aria-label={p.label?String(p.label)+': '+label:label}>{label}</span>}>
 {(close:()=>void)=><><Calendar mode="single" selected={value} defaultMonth={value??lo} disabled={disabled} onSelect={d=>{
  if(paused||!d||lo&&d<lo||hi&&d>hi)return;rules.clear();field.setValue(civilKey(d));close();
 }}/>
 {p.clearable===true&&value&&<button type="button" onClick={()=>{if(!paused){rules.clear();field.setValue('');close();}}}>Clear</button>}</>}
 </AnchoredPopover></span></Field>;
}
function FormView({props:p,renderNode,statementId}:View){
 const id=useId(),validation=useCreateFormValidation(),mobile=useIntelligentUiMobile();
 const body=<Form {...tag} direction={p.direction} gap={p.gap}>{renderNode(p.children)}</Form>;
 return <FormValidationContext.Provider value={validation}><FormNameContext.Provider value={statementId??id}>{mobile&&statementId==='root'?<KonstaCelebrationHost>{body}</KonstaCelebrationHost>:body}</FormNameContext.Provider></FormValidationContext.Provider>;
}
export function createControlsComponents(base:Required<Library>){
 const bool=z.boolean().optional(),str=z.string().optional(),opt=z.union([z.string(),z.object({value:z.string(),label:z.string(),description:str,disabled:bool})]);
 const extra:Record<string,Record<string,z.ZodType>>={
 Button:{color:str,size:z.enum(['xs','sm','md','lg','xl']).optional(),disabled:bool,block:bool,pill:bool,loading:bool},
 Checkbox:{disabled:bool},RadioGroup:{options:z.array(opt),direction:z.enum(['col','row']).optional(),disabled:bool},
 SegmentedControl:{disabled:bool},Select:{options:z.array(opt),disabled:bool},Input:{type:z.enum(['text','number','email','url','password','search']).optional(),disabled:bool},
 TextArea:{disabled:bool},Slider:{disabled:bool},DatePicker:{disabled:bool,clearable:bool},Form:{direction:z.enum(['col','row']).optional(),gap:z.union([z.number(),z.string()]).optional()}};
 const override=Object.entries(extra).map(([name,shape])=>{
 const original=base.components[name],schema=(original.props as z.ZodObject).extend(shape),Original=original.component;
 return defineComponent({name,props:schema,description:original.description,component:received=>{
 const p=received as View;
 switch(name){case 'Button':return <ButtonView {...p}/>;case 'Input':case 'TextArea':return <FieldInput {...p} area={name==='TextArea'}/>;
 case 'DatePicker':return <DesktopDate {...p}/>;case 'Checkbox':return <FieldCheck {...p}/>;case 'Form':return <FormView {...p}/>;
 case 'RadioGroup':case 'Select':case 'SegmentedControl':return <FieldChoices {...p} kind={name}/>;
 default:return <div {...tag} data-d-component={name==='Slider'?'slider':'date-picker'} inert={p.props.disabled||undefined}><Original {...p}/></div>;
 }
 }});
 });
 const single=defineComponent({name:'Radio',props:z.object({value:reactive(z.string()),option:z.string(),label:str,disabled:bool}),description:'Single option bound to a string value. Radio(value,option,label?,disabled?).',component:p=><FieldChoices {...p} kind="Radio"/>});
 return {override,add:[single]};
}
