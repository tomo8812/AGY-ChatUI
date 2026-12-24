import {useId,type ReactNode} from 'react';
import {type ComponentRenderProps,type Library,defineComponent,reactive,useStateField,useIsStreaming,useCreateFormValidation,FormValidationContext,FormNameContext} from '@openuidev/react-lang';
import {Slider as SliderFallback} from '@agy/v1-view/Slider';
import {Calendar} from '@openuidev/react-components';
import {optionList,useFieldName,useFieldRules,useRunAction} from '@agy/openui-field/controls';
import {z} from 'zod/v4';
import {Glyph} from '@agy/openui-glyph';
import {Input,Textarea,Form} from './controls/Fields';
import {BoundedField} from '../boundedFields';
import {RICH_LIMITS} from '../../shared-ui/RichExprEvaluator';
import {civil,civilKey} from '../mobile/konstaPickers';
import {
  AnswerButton,
  ControlsProvider,
  AnswerCheckbox,
  AnswerDate,
  AnswerRadio,
  AnswerSegments,
  AnswerSelect,
  AnswerSlider,
} from '../../../v87/answers.jsx';
import './controls/controls.css';

type View=ComponentRenderProps<any>;
const tag={'data-agy-batch':'controls'};
// Native mobile pickers/gestures and Konsta buttons stay in the existing mobile
// library. The common schema is used on both platforms.
export const controlsMobileNames=['Radio','Form'];
function Field({id,label,required,error,children}:{id:string,label?:string,required?:boolean,error?:string|null,children:ReactNode}){
 return <div className="oi-field">{label&&<label htmlFor={id}>{label}{required?' *':''}</label>}{children}{error&&<small id={id+'-error'} role="alert">{error}</small>}</div>;
}
function ButtonView({props:p}:View){
 const action=useRunAction(),paused=useIsStreaming(),label=String(p.label??'');
 return <ControlsProvider value={{pill:p.pill,loading:p.loading}}>
  <AnswerButton Icon={Glyph} variant={p.variant} size={p.size} color={p.color} icon={p.icon}
    disabled={paused||p.disabled} block={p.block} onClick={()=>action(label,p.action,true)}>{label}</AnswerButton>
 </ControlsProvider>;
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
 const name=useFieldName(p.label,statementId),field=useStateField(name,p.checked),paused=useIsStreaming();
 const checked=field.value===true,rules=useFieldRules(name,p.rules,checked||'');
 return <AnswerCheckbox disabled={paused||p.disabled} checked={checked} required={rules.required}
  error={rules.error} label={p.label} lineThrough={p.lineThrough}
  onChange={(v:boolean)=>{rules.clear();field.setValue(v);}}/>;
}
function FieldChoices({props:p,statementId,kind}:View&{kind:'Select'|'Radio'|'RadioGroup'|'SegmentedControl'}){
 const id=useId(),name=useFieldName(p.label,statementId),field=useStateField(name,p.value),value=String(field.value??''),rules=useFieldRules(name,p.rules,value);
 const paused=useIsStreaming()||p.disabled===true;
 const disabledOptions=new Set((Array.isArray(p.options)?p.options:[]).filter((v:any)=>v?.disabled===true).map((v:any)=>v.value));
 const options=kind==='Radio'?[{value:p.option,label:p.label??p.option,description:undefined,disabled:paused}]:optionList(p.options).map(o=>({...o,disabled:disabledOptions.has(o.value)}));
 function change(v:string){if(paused||disabledOptions.has(v))return;rules.clear();field.setValue(v);}
 if(kind==='SegmentedControl')return <AnswerSegments options={options} value={value} onChange={change} disabled={paused} block={Boolean(p.block)}/>;
 if(kind==='Select')return <Field id={id} label={p.label} required={rules.required} error={rules.error}>
  <AnswerSelect id={id} value={value} disabled={paused} options={options} placeholder={p.placeholder} onValueChange={(v:string)=>v&&change(v)}/>
 </Field>;
 return <AnswerRadio id={id} label={kind==='Radio'?undefined:p.label} required={rules.required} error={rules.error}
  variant={p.variant} value={value} options={options} onChange={change} disabled={paused}/>;
}
function FieldSlider({props:p, statementId}:View) {
 const field=useStateField(useFieldName(p.label,statementId),p.value);
 const paused=useIsStreaming() || p.disabled===true;
 return <AnswerSlider Original={SliderFallback} disabled={paused}
   min={p.min} max={p.max} step={p.step} label={p.label} unit={p.unit} marks={p.marks}
   value={Number(field.value)} onChange={(value:number)=>{if(!paused)field.setValue(value);}}/>;
}
function DesktopDate({props:p,statementId}:View){
 const id=useId(),name=useFieldName(p.label,statementId),field=useStateField(name,p.value),rules=useFieldRules(name,p.rules,field.value),paused=useIsStreaming()||p.disabled===true;
 const value=civil(field.value),lo=civil(p.min),hi=civil(p.max);
 return <Field id={id} label={p.label} required={rules.required} error={rules.error}>
  <AnswerDate id={id} min={typeof p.min==='string'?p.min:undefined} max={typeof p.max==='string'?p.max:undefined}
   disabled={paused} clearable={p.clearable===true} selectedSingleDate={value??undefined} Calendar={Calendar}
   setSelectedSingleDate={(d?:Date)=>{
    if(paused)return;
    if(!d){rules.clear();field.setValue('');return;}
    if((lo&&d<lo)||(hi&&d>hi))return;
    rules.clear();field.setValue(civilKey(d));
   }}/>
 </Field>;
}
function FormView({props:p,renderNode,statementId}:View){
 const id=useId(),validation=useCreateFormValidation();
 const body=<Form {...tag} direction={p.direction} gap={p.gap}>{renderNode(p.children)}</Form>;
 return <FormValidationContext.Provider value={validation}><FormNameContext.Provider value={statementId??id}>{body}</FormNameContext.Provider></FormValidationContext.Provider>;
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
 case 'RadioGroup':return <ControlsProvider value={{direction:p.props.direction}}><FieldChoices {...p} kind={name}/></ControlsProvider>;
 case 'Select':case 'SegmentedControl':return <FieldChoices {...p} kind={name}/>;
 case 'Slider':return <FieldSlider {...p}/>;
 default:return <div {...tag} data-d-component={name==='Slider'?'slider':'date-picker'} inert={p.props.disabled||undefined}><Original {...p}/></div>;
 }
 }});
 });
 const single=defineComponent({name:'Radio',props:z.object({value:reactive(z.string()),option:z.string(),label:str,disabled:bool}),description:'Single option bound to a string value. Radio(value,option,label?,disabled?).',component:p=><FieldChoices {...p} kind="Radio"/>});
 return {override,add:[single]};
}
