// Single integration for the external structural components. Host adapters supply
// the existing OpenUI parser, action dispatcher, inline renderer, and overlay.
import React, {Fragment, type ReactNode, type ComponentType} from 'react';
import {renderAnswerRuns} from '../answerRuns';
import {TableSection,TableRow,TableCell} from './Table';
import {prepareTableMatrix} from '@openuidev/intelligent-ui-library';
import {List,ListItem} from './List';
import {Blockquote,Pressable,Carousel,CarouselItem} from './LayoutBlocks';
import {normalizeEnum,POPOVER_SIDES,POPOVER_ALIGNS,TABLE_COLUMN_SIZINGS} from '../shared/normalize';

type RecordProps=Record<string,any>;
type Node={typeName:string;props:RecordProps};
type RenderNode=(node:any)=>ReactNode;
type Args={props:RecordProps;renderNode:RenderNode;[key:string]:any};
type Definition={name:string;props:any;component:ComponentType<any>;description?:string;[key:string]:any};
type SchemaAPI={object:(shape:RecordProps)=>any, str:()=>any,num:()=>any,bool:()=>any, length:()=>any,slot:()=>any,children:()=>any};
type Host={z:SchemaAPI, inline:(s:string)=>ReactNode,isElement:(v:any)=>boolean, stripTrigger:(v:any)=>any,
 useRun:()=>(el:HTMLElement,action:any)=>void,usePaused:()=>boolean, TableFrame:ComponentType<any>, Popup:ComponentType<any>};
const flat=(v:any):any[]=>Array.isArray(v)?v.flat().filter(x=>x!=null):v==null?[]:[v];
const interactive=new Set(['Button','IconButton','Checkbox','Input','RadioGroup','Link','TextArea','Select','Slider','SegmentedControl','DatePicker','Form','Pressable','Timer','Flashcard','Popover','Carousel','Map','HtmlView','YouTube']);
const bindings=['Table','List','ListItem','Quote','Popover','Pressable','Carousel'] as const;
export const structureLegacyNames:readonly string[]=bindings;
export const structuredExtras=['TableSection','TableRow','TableCell','Blockquote','PopoverTrigger','PopoverContent','CarouselItem'] as const;
export function createStructureKit(host:Host){
 const {z,inline,isElement,stripTrigger}=host;
 function child(v:any,r:RenderNode):ReactNode {
   if(v==null)return null;
   if(Array.isArray(v))return flat(v).map((x,i)=><Fragment key={i}>{child(x,r)}</Fragment>);
   return isElement(v)?r(v):typeof v==='string'||typeof v==='number'?inline(String(v)):null;
 }
 // Line slots allow raw words interleaved with arbitrary rendered children.
 // Arrays of document blocks alone retain their existing block layout.
 function lineSlot(v:any,r:RenderNode):ReactNode {
   if(!Array.isArray(v))return child(v,r);
   const parts=flat(v);
   return renderAnswerRuns(parts,isElement,x=>child(x,r),parts.some(isElement),true);
 }
 function containsControl(v:any):boolean {
   return flat(v).some(c=>isElement(c)&&(interactive.has(c.typeName)||Object.values(c.props??{}).some(w=>Array.isArray(w)||isElement(w)?containsControl(w):false)));
 }
 function listItem(p:RecordProps,r:RenderNode){
   return <ListItem marker={p.marker} detailChildren={child(p.children,r)} description={p.description==null?undefined:lineSlot(p.description,r)}>
     {lineSlot(p.title,r)}</ListItem>;
 }
 const extra=():Definition[]=>{
   const make=(name:string,shape:RecordProps,view:(p:RecordProps,r:RenderNode)=>ReactNode,description:string)=>({
     name,props:z.object(shape),description,component:({props,renderNode}:Args)=>view(props,renderNode)
   });
   return [
    make('TableSection',{children:z.children(),type:z.str().optional()},(p,r)=><TableSection type={p.type}>{child(p.children,r)}</TableSection>,'A section of table rows; type head, body (default) or foot.'),
    make('TableRow',{children:z.children()},(p,r)=><TableRow>{child(p.children,r)}</TableRow>,'A row of TableCell elements.'),
    make('TableCell',{children:z.slot(),header:z.bool().optional(),align:z.str().optional(),valign:z.str().optional(),colSpan:z.num().optional(),rowSpan:z.num().optional(),scope:z.str().optional(),breakLongToken:z.bool().optional()},(p,r)=><TableCell header={p.header} align={p.align} valign={p.valign} colSpan={p.colSpan} rowSpan={p.rowSpan} scope={p.scope} breakLongToken={p.breakLongToken}>{lineSlot(p.children,r)}</TableCell>,'Text or children in a table cell. align/valign start, center or end.'),
    make('Blockquote',{children:z.slot()},(p,r)=><Blockquote>{lineSlot(p.children,r)}</Blockquote>,'A quotation containing text or composed children.'),
    make('PopoverTrigger',{children:z.slot()},(p,r)=><span data-d-component="popover-trigger" data-d-inline="">{lineSlot(stripTrigger(p.children),r)}</span>,'Non-interactive children presented inside the parent Popover trigger.'),
    make('PopoverContent',{children:z.slot()},(p,r)=><div data-d-component="popover-content">{lineSlot(p.children,r)}</div>,'Content of the parent Popover dialog.'),
    make('CarouselItem',{children:z.slot(),width:z.length().optional(),snapAlign:z.str().optional(),variant:z.str().optional()},(p,r)=><CarouselItem width={p.width} snapAlign={p.snapAlign} variant={p.variant}>{child(p.children,r)}</CarouselItem>,'Intrinsic-size carousel item, with optional explicit width.'),
   ];
 };
 function upgrade(d:Definition):Definition{
  if(!structureLegacyNames.includes(d.name))return d;
  const Old=d.component;
  const replace=(shape:RecordProps,component:ComponentType<Args>,description?:string):Definition=>({...d,props:d.props.extend(shape),component,description:description??d.description});
  switch(d.name){
   case 'Table': return replace({sections:z.children().optional(),columnSizing:z.str().optional(),dividers:z.bool().optional()},a=>{
    const {sections,columnSizing,dividers}=a.props;
    const Frame=host.TableFrame;
    const presentation={columnSizing:normalizeEnum(columnSizing,TABLE_COLUMN_SIZINGS,'auto'),dividers:dividers!==false};
    if(!Array.isArray(sections))return <Frame {...prepareTableMatrix(a.props,a.renderNode)} {...presentation}/>;
    const valid=flat(sections);
    const sectionsOnly=valid.every(n=>isElement(n)&&n.typeName==='TableSection');
    const rendered=valid.filter(n=>isElement(n)&&n.typeName===(sectionsOnly?'TableSection':'TableRow')).map((n,i)=><Fragment key={i}>{a.renderNode(n)}</Fragment>);
    return <Frame {...presentation}>{sectionsOnly?rendered:<tbody data-d-component="table-section">{rendered}</tbody>}</Frame>;
   },(d.description??'')+' Alternatively Table([],[],null,[TableSection(...)]) renders native sections, rows and cells.');
   case 'List': return replace({connector:z.str().optional(),gap:z.length().optional()},({props:p,renderNode:r})=><List marker={p.marker} connector={p.connector??(p.timeline?'solid':undefined)} gap={p.gap}>{flat(p.items).map((n,i)=><Fragment key={i}>{isElement(n)&&n.typeName==='ListItem'?listItem(n.props,r):<ListItem>{child(n,r)}</ListItem>}</Fragment>)}</List>);
   case 'ListItem': return replace({},({props,renderNode})=>listItem(props,renderNode));
   case 'Quote': return replace({},({props:p})=><Blockquote>{inline(String(p.text??''))}{p.cite!=null&&<cite>{inline(String(p.cite))}</cite>}</Blockquote>);
   case 'Popover': return replace({side:z.str().optional(),align:z.str().optional(),open:z.bool().optional()},({props:p,renderNode:r})=>{
    const unwrap=(v:any,name:string)=>{const one=Array.isArray(v)&&v.length===1?v[0]:v;return isElement(one)&&one.typeName===name?one.props.children:v};
    const Popup=host.Popup, paused=host.usePaused();
    return <Popup trigger={lineSlot(stripTrigger(unwrap(p.trigger,'PopoverTrigger')),r)} disabled={paused} initialOpen={p.open===true}
     side={normalizeEnum(p.side,POPOVER_SIDES)} align={normalizeEnum(p.align,POPOVER_ALIGNS)}>{lineSlot(unwrap(p.content,'PopoverContent'),r)}</Popup>;
   });
   case 'Pressable': return replace({padding:z.length().optional(),radius:z.length().optional(),disabled:z.bool().optional(),border:z.bool().or(z.str()).optional()},({props:p,renderNode:r})=>{
    const run=host.useRun(),paused=host.usePaused(),disabled=paused||p.disabled===true, nested=containsControl(p.children);
    return <Pressable nestedControls={nested} disabled={disabled} padding={typeof p.padding==='number'?p.padding*4:p.padding} radius={p.radius} background={p.background} border={p.border}
     aria-pressed={p.selected==null?undefined:!!p.selected} onClick={e=>{
      if(!disabled && e.target instanceof Element && (e.target.closest('button,a,input,select,textarea,label,[role=button]')===e.currentTarget))run(e.currentTarget,p.action);
     }} onKeyDown={e=>{if(nested&&!disabled&&e.target===e.currentTarget&&(e.key==='Enter'||e.key===' ')){e.preventDefault();run(e.currentTarget,p.action);}}}>
     {child(p.children,r)}</Pressable>;
   });
   case 'Carousel': return replace({gap:z.length().optional(),snap:z.str().optional()},a=>{
    const p=a.props, items=flat(p.children), structured=items.some(x=>isElement(x)&&x.typeName==='CarouselItem');
    // The previous Flashcard deck and legacy itemWidth contract stay with their
    // original renderer. Widthless CarouselItems opt into true intrinsic sizing.
    if(!structured&&typeof p.gap!=='string'&&p.snap==null)return <Old {...a}/>;
    return <Carousel gap={typeof p.gap==='number'?p.gap*4:p.gap} snap={p.snap}>{items.map((x,i)=><Fragment key={i}>{isElement(x)&&x.typeName==='CarouselItem' ? child(x,a.renderNode):<CarouselItem width={p.itemWidth}>{child(x,a.renderNode)}</CarouselItem>}</Fragment>)}</Carousel>;
   });
   default:return d;
  }
 }
 return {extra,upgrade};
}
