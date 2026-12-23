// Swift sources: Inputs/{Pressable,Timer}, Layout/Popover, Play/Flashcard.
// Konsta views use the same host action/binding contracts as the Web renderer.
import { Children, cloneElement, isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { KonstaPopover } from './konstaPopover';
import { Block, Button, Card } from 'konsta/react';
import { useFieldName, useRunAction } from '@agy/openui-field/controls';
import { useIsStreaming, useStateField, type ComponentRenderProps } from '@openuidev/react-lang';
import { isElement, renderSlot } from '@agy/openui-slots';
import { textOf } from '@agy/openui-strings';
import { bg,radius,space } from '@agy/openui-props';
import { onColor } from '@agy/openui-color';
type Props=ComponentRenderProps<any>;

export function MobilePressable({props,renderNode}:Props) {
  const run=useRunAction(),streaming=useIsStreaming();
  const activate=(element:HTMLElement)=>{if(!streaming)run(textOf(element),props.action,false);};
  const checklist=Array.isArray(props.children)&&props.children.some((n:unknown)=>isElement(n)&&n.typeName==='Row');
  return <Block data-pwa-view="Pressable" data-checklist={checklist||undefined} role="button" tabIndex={0} className="agy-oiu-pressable"
    aria-pressed={props.selected===undefined?undefined:!!props.selected} aria-disabled={streaming||undefined}
    style={{padding:space(props.padding),background:bg(props.background),borderRadius:radius(props.radius),...onColor(props.background)}}
    onClick={e=>{if(e.target instanceof Element && e.target.closest('button,a,input,select,textarea,label,[role=button]')===e.currentTarget)activate(e.currentTarget);}}
    onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==='Enter'||e.key===' ')){e.preventDefault();activate(e.currentTarget);}}}>
    {renderNode(props.children)}
  </Block>;
}
export function MobileFlashcard({props,renderNode}:Props) {
  const [back,setBack]=useState(false),paused=useIsStreaming();
  const front=useRef<HTMLSpanElement>(null),rear=useRef<HTMLSpanElement>(null);
  const [spoken,speak]=useState('');
  useLayoutEffect(()=>{speak((back?rear:front).current?.textContent?.trim()??'');},[back,props.front,props.back,props.hint,renderNode]);
  return <Card data-pwa-view="Flashcard" component="div" role="button" tabIndex={paused?-1:0} contentWrap={false} className="agy-oiu-flash"
    aria-pressed={back} aria-disabled={paused||undefined} aria-label={spoken||undefined}
    onClick={()=>{if(!paused)setBack(!back);}} onKeyDown={e=>{if(e.target===e.currentTarget&&!paused&&(e.key===' '||e.key==='Enter')){e.preventDefault();setBack(!back);}}}>
    <span className="agy-oiu-flip"><span ref={front} className="agy-oiu-card-face" aria-hidden={back} inert>
      {renderSlot(props.front,renderNode)}<small>{' '+(String(props.hint??'')||'Tap to flip')}</small></span>
      <span ref={rear} className="agy-oiu-card-face" aria-hidden={!back} inert>{renderSlot(props.back,renderNode)}</span></span>
  </Card>;
}
export function MobileTimer({props,statementId}:Props) {
  const streaming=useIsStreaming(),field=useStateField(useFieldName(props.label,statementId),props.seconds);
  const raw=Number(field.value),left=Number.isFinite(raw)?Math.max(0,Math.floor(raw)):0;
  const [running,setRunning]=useState(false),[started,setStarted]=useState<number|null>(null);
  const live=useRef({left,set:field.setValue});live.current={left,set:field.setValue};
  useEffect(()=>{
    if(streaming){setRunning(false);return;}
    if(!running)return;
    const handle=window.setInterval(()=>{const next=Math.max(0,live.current.left-1);
      live.current.left=next;live.current.set(next);if(!next)setRunning(false);},1000);
    return ()=>window.clearInterval(handle);
  },[running,streaming]);
  const hours=Math.floor(left/3600),mins=Math.floor(left%3600/60);
  const time=(hours?hours+':'+String(mins).padStart(2,'0'):String(mins))+':'+String(left%60).padStart(2,'0');
  return <Block data-pwa-view="Timer" role="timer" aria-label={props.label||'Timer'} className="agy-oiu-timer"
    data-state={left===0&&started!==null?'done':running?'running':undefined}>
    <div className="agy-oiu-timer-read">{props.label&&<span>{props.label}</span>} <output>{time}</output></div>
    <div><Button rounded small inline type="button" className="agy-openui-ios-button" disabled={streaming||left===0}
      onClick={()=>{if(!running&&started===null)setStarted(left);setRunning(!running);}}>
      {running?'Pause':started===null||left===0?'Start':'Resume'}</Button>
      <Button rounded small inline clear type="button" className="agy-openui-ios-button" disabled={streaming||started===null}
        onClick={()=>{setRunning(false);if(started!==null)field.setValue(started);setStarted(null);}}>Reset</Button></div>
  </Block>;
}
// Mirrors the pinned Popover binding's recursive removal of embedded controls:
// the trigger itself is a button. A nested control must never dispatch an action.
const interactive=new Set(['Button','IconButton','Link','Pressable','Checkbox','Input','TextArea','Select','Slider','RadioGroup','SegmentedControl','DatePicker','Form','Timer','Flashcard','Carousel','Popover','HtmlView','YouTube']);
function plainTrigger(v:unknown):unknown {
  if(Array.isArray(v))return v.map(plainTrigger);
  if(!isElement(v))return v;
  if(!interactive.has(v.typeName))return {...v,props:Object.fromEntries(Object.entries(v.props).map(([k,val])=>[k,plainTrigger(val)]))};
  if(v.typeName==='Link')return v.props.text??null;
  if(v.typeName==='IconButton')return {...v,typeName:'Icon',props:{name:v.props.icon,size:'sm'}};
  if(v.typeName==='Pressable')return plainTrigger(v.props.children);
  return typeof v.props.label==='string'?v.props.label:null;
}
// InlineText.parse on the Swift trigger keeps formatting but drops link actions;
// panel content, including its links and actions, is rendered without this transform.
function inactiveInline(slot:ReactNode):ReactNode {
  return Children.map(slot,child=>{
    if(!isValidElement<{children?:ReactNode}>(child)||child.props.children==null)return child;
    const contents=inactiveInline(child.props.children);
    return child.type==='a'?<span>{contents}</span>:cloneElement(child,{},contents);
  });
}
export function MobilePopover({props,renderNode}:Props) {
  const trigger=renderSlot(plainTrigger(props.trigger),renderNode);
  return <KonstaPopover trigger={typeof props.trigger==='string'?inactiveInline(trigger):trigger}>
    {()=>renderSlot(props.content,renderNode)}
  </KonstaPopover>;
}
