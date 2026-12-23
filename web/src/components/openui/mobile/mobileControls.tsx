// Mobile presentations of the pinned Intelligent UI controls. The original renderer
// owns values, field registration, actions, streaming gates and AGY confirmations.
import { Children, cloneElement, isValidElement, useId, type ComponentType, type CSSProperties,
  type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { Block, Button as KonstaButton, Checkbox, Radio, Range, Segmented, SegmentedButton } from 'konsta/react';
import { FormNameContext, FormValidationContext, useCreateFormValidation, useStateField, useIsStreaming, type ActionPlan,
  type ComponentRenderProps, type Library } from '@openuidev/react-lang';
import { optionList, useFieldName, useFieldRules, useRunAction } from '@agy/openui-field/controls';
import { BoundedField, type BoundedFieldPresentation } from '../boundedFields';
import { MobileFlashcard, MobilePopover, MobilePressable, MobileTimer } from './mobileActionControls';
import { FieldRow, fieldAttrs } from './konstaFieldRow';
import { MobileSelect, MobileDate } from './konstaPickers';
import './controls.css';

// Explicit OpenUI colors select a local Konsta primary theme color. Unspecified
// and primary use the default iOS theme, including its variant/disabled styles.
function buttonTone(color:unknown):CSSProperties|undefined {
  const tone=color==='danger'?'var(--openui-intelligent-danger, var(--openui-text-danger-primary, oklch(0.505 0.19 27.518)))'
    :color==='success'?'var(--openui-intelligent-success, var(--openui-text-success-primary, oklch(0.448 0.108 151.328)))'
    :undefined;
  return tone ? { '--color-primary':tone,
    '--color-ios-primary-shade':`color-mix(in srgb, ${tone} 87%, black)` } as CSSProperties : undefined;
}
type ViewProps = ComponentRenderProps<any>;
function MobileTextField(p:BoundedFieldPresentation & {type?:string;disabled?:boolean}) {
  const id=useId(), paused=useIsStreaming();
  const attrs={...fieldAttrs(id,p.label,p.placeholder,p.required,p.error),'data-pwa-view':p.rows===undefined?'Input':'TextArea',className:'agy-oiu-native-input',
    value:p.value,placeholder:p.placeholder,disabled:paused||p.disabled,autoCorrect:'off',spellCheck:false,onChange:p.change,onBlur:p.blur};
  return <FieldRow {...p} id={id}>
    {p.rows!==undefined?<textarea {...attrs} rows={p.rows}/>:<input {...attrs} type={p.numeric?"text":(p.type??"text")} enterKeyHint={p.numeric?'done':undefined} inputMode={p.numeric?'decimal':undefined}/>}
  </FieldRow>;
}

// Konsta 5.6 forwards excess attributes to the *wrapper*, not the focusable
// native input. Its supported component slot preserves the same input and
// ref, placing semantic state on the element actually read by assistive tech.
type NativeRootProps=HTMLAttributes<HTMLElement>&{nativeAttrs?:InputHTMLAttributes<HTMLInputElement>;ref?:React.Ref<any>};
function inputChildren(children:ReactNode,attrs?:InputHTMLAttributes<HTMLInputElement>) {
  return Children.map(children,child=>isValidElement<InputHTMLAttributes<HTMLInputElement>>(child)&&child.type==='input'
    ?cloneElement(child,attrs):child);
}
function CheckRoot({nativeAttrs,children,...rest}:NativeRootProps) {
  return <label {...rest}>{inputChildren(children,nativeAttrs)}</label>;
}
function RangeRoot({nativeAttrs,children,...rest}:NativeRootProps) {
  return <div {...rest}>{inputChildren(children,nativeAttrs)}</div>;
}
function MobileCheck({props,statementId}:ViewProps) {
  const id=useId(),name=useFieldName(props.label,statementId),field=useStateField(name,props.checked);
  // Same as the upstream Web contract: a required Checkbox must be checked.
  const checked=field.value===true,rules=useFieldRules(name,props.rules,checked||''),paused=useIsStreaming();
  return <div data-pwa-view="Checkbox" className="agy-oiu-check-field">
    <Checkbox component={CheckRoot} checked={checked} name={name} disabled={paused||props.disabled===true}
      {...{nativeAttrs:fieldAttrs(id,props.label,undefined,rules.required,rules.error)}} className="agy-oiu-check"
      onChange={e=>{rules.clear();field.setValue(e.currentTarget.checked);}}>
      <span data-done={checked&&props.lineThrough||undefined}>{String(props.label??'')}</span>
    </Checkbox>
    {rules.error&&<span role="alert" id={id+'-error'}>{rules.error}</span>}
  </div>;
}
function MobileRadio({props,statementId}:ViewProps) {
  const id=useId(),name=useFieldName(props.label,statementId),field=useStateField(name,props.value);
  const value=String(field.value??''),rules=useFieldRules(name,props.rules,value),variant=props.variant??'list',paused=useIsStreaming();
  return <fieldset disabled={paused||props.disabled===true} data-direction={props.direction??(props.variant&&props.variant!=="pills"?"col":"row")} data-pwa-view="RadioGroup" className="agy-oiu-radios" data-variant={variant}>
    {props.label&&<legend id={id+'-label'}>{props.label}{rules.required&&<span aria-hidden="true"> *</span>}</legend>}
    <div role="radiogroup" aria-labelledby={props.label?id+'-label':undefined} aria-required={rules.required||undefined}
      aria-invalid={rules.error?true:undefined} aria-describedby={rules.error?id+'-error':undefined}>
      {optionList(props.options).map((o,i)=><Radio component={CheckRoot} key={i} name={id} disabled={props.disabled===true||Array.isArray(props.options)&&props.options.some((v:any)=>v?.value===o.value&&v.disabled===true)} value={o.value} checked={o.value===value}
        {...{nativeAttrs:{'aria-labelledby':id+'-option-'+i,'aria-describedby':o.description?id+'-description-'+i:undefined}}}
        onChange={()=>{rules.clear();field.setValue(o.value);}}>
        <span><span id={id+'-option-'+i}>{o.label}</span>{o.description&&<small id={id+'-description-'+i}>{o.description}</small>}</span>
      </Radio>)}
    </div>
    {rules.error&&<span role="alert" id={id+'-error'}>{rules.error}</span>}
  </fieldset>;
}
function MobileSlider({props,statementId}:ViewProps) {
  const id=useId(),paused=useIsStreaming(),field=useStateField(useFieldName(props.label,statementId),props.value);
  const min=Number.isFinite(props.min)?Number(props.min):0,max=Number.isFinite(props.max)&&props.max>min?Number(props.max):min+100;
  const step=props.step>0?Number(props.step):1,raw=Number(field.value);
  const value=Number.isFinite(raw)?Math.min(max,Math.max(min,raw)):min;
  const unit=props.unit??'',printed=value.toLocaleString('en-US',{maximumFractionDigits:2});
  const text=/^[$€£¥₹]/.test(unit)?unit+printed:printed+unit;
  const marks:Array<{value:number;label:string}>=(Array.isArray(props.marks)?props.marks:[]).filter(
    (m:{value:number;label:string}|null)=>m&&Number.isFinite(m.value)&&m.value>=min&&m.value<=max);
  return <div data-pwa-view="Slider" className="agy-oiu-slider">
    {(props.label||unit)&&<div><label htmlFor={id}>{props.label}</label><output htmlFor={id}>{text}</output></div>}
    <Range component={RangeRoot} inputId={id} disabled={paused||props.disabled===true} min={min} max={max} step={step} value={value}
      {...{nativeAttrs:{'aria-valuetext':text,'aria-label':props.label?undefined:'Value'}}}
      onChange={e=>field.setValue(Number(e.currentTarget.value))}/>
    {marks.length>0&&<div className="agy-oiu-marks" aria-hidden="true">{marks.map((m,i)=>{
      const at=(m.value-min)/(max-min);
      return <span key={i} style={{left:(100*at)+'%',transform:at<=.02?'none':at>=.98?'translateX(-100%)':undefined}}>{m.label}</span>;
    })}</div>}
  </div>;
}
function MobileForm({props,renderNode,statementId}:ViewProps) {
  const fallback=useId(),validation=useCreateFormValidation();
  return <FormValidationContext.Provider value={validation}><FormNameContext.Provider value={statementId??fallback}>
    <Block data-pwa-view="Form" role="form" className="agy-oiu-form">{renderNode(props.children)}</Block>
  </FormNameContext.Provider></FormValidationContext.Provider>;
}
export function konstaControlViews(_catalog:Required<Library>):Record<string,ComponentType<ComponentRenderProps>> {

  function MobileButton({ props, renderNode }: ComponentRenderProps) {
    const activate = useRunAction();
    const streaming = useIsStreaming();
    const label = String(props.label ?? '');
    const plan = props.action as ActionPlan | undefined;
    return (
      <KonstaButton
        type="button"
        rounded={props.pill!==false}
        inline={props.block !== true}
        outline={props.variant === 'outline'}
        tonal={props.variant === 'soft'}
        clear={props.variant === 'ghost'}
        small={props.size === 'sm'}
        large={props.size === 'lg'}
        data-pwa-view="Button" className="agy-openui-ios-button"
        data-tone={props.color}
        style={buttonTone(props.color)}
        aria-busy={props.loading===true||undefined}
        data-variant={props.variant ?? 'solid'}
        data-size={props.size ?? 'lg'}
        data-layout={props.block === true ? 'block' : 'inline'}
        disabled={Boolean(props.disabled||props.loading) || streaming}
        onClick={() => activate(label, plan, true)}
      >
        {props.icon ? renderNode({type:"element",partial:false,typeName:"Icon",props:{name:props.icon,size:"sm"}}) : null}
        <span>{label}</span>
      </KonstaButton>
    );
  }
  function MobileIconButton({ props, renderNode }: ComponentRenderProps) {
    const activate = useRunAction();
    const streaming = useIsStreaming();
    const title = typeof props.label === 'string' && props.label ? props.label : undefined;
    const label = title ?? String(props.icon ?? '');
    const variant = props.variant ?? 'outline';
    return (
      <KonstaButton type="button" rounded inline data-pwa-view="IconButton" className="agy-openui-ios-button agy-openui-ios-icon-button"
        outline={variant === 'outline'} clear={variant === 'ghost'} data-variant={variant}
        aria-label={label} title={title} disabled={streaming}
        onClick={() => activate(label, props.action as ActionPlan | undefined, false)}>
        {renderNode({type:"element",partial:false,typeName:"Icon",props:{name:props.icon,size:"sm"}})}
      </KonstaButton>
    );
  }
  function MobileSegmented({ props, statementId }: ComponentRenderProps) {
    const field = useStateField(useFieldName(undefined, statementId), props.value);
    const paused=useIsStreaming();
    const value = field.value == null ? '' : String(field.value);
    return (
      <Segmented rounded role="radiogroup" data-pwa-view="SegmentedControl" className="agy-openui-ios-segment"
        data-layout={props.block === true ? 'block' : 'inline'}>
        {optionList(props.options).map((option, index) => {
          const selected = option.value === value;
          return (
            <SegmentedButton key={`${option.value}-${index}`} type="button" role="radio"
              disabled={paused||props.disabled===true} active={selected} aria-checked={selected}
              onClick={() => field.setValue(option.value)}>
              {option.label}
            </SegmentedButton>
          );
        })}
      </Segmented>
    );
  }
  return {Button:MobileButton,IconButton:MobileIconButton,SegmentedControl:MobileSegmented,Input:p=><BoundedField {...p} multiline={false} present={f=><MobileTextField {...f} type={p.props.type as string} disabled={p.props.disabled===true}/>}/>,
    TextArea:p=><BoundedField {...p} multiline present={f=><MobileTextField {...f} type={p.props.type as string} disabled={p.props.disabled===true}/>}/>,Select:MobileSelect,Checkbox:MobileCheck,
    RadioGroup:MobileRadio,DatePicker:MobileDate,Slider:MobileSlider,Form:MobileForm,
    Pressable:MobilePressable,Timer:MobileTimer,Flashcard:MobileFlashcard,Popover:MobilePopover};
}
