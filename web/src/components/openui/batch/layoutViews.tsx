// Adapted from the delivered LayoutPrimitives. Browser geometry, not the visual
// approximation in the delivery's stylesheet, determines layout and defaults.
import React, {useLayoutEffect,useRef,type CSSProperties,type ReactNode,type ElementType} from 'react';
import {ALIGN_VALUES,COL_ALIGN_VALUES,JUSTIFY_VALUES,WRAP_VALUES,normalizeEnum,normalizeCssLength,normalizeGridColumns,normalizeGridSpan,normalizeDividerColor} from './shared/normalize';

type Props = Record<string,unknown> & {children?:ReactNode; container?:ElementType; mobile?:boolean};
type Styles = CSSProperties & Record<`--${string}`,string|undefined>;
const names={row:'Row',col:'Col',grid:'Grid','grid-item':'GridItem',flow:'Flow','flow-item':'FlowItem',divider:'Divider',spacer:'Spacer'} as const;
type Kind=keyof typeof names;
const finite=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v);
function length(v:unknown,signed=false) {
 if(!finite(v) && typeof v!=='string') return;
 const s=normalizeCssLength(v);
 if(s && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:px|em|rem|%|vw|vh|pt)$/.test(s) && (signed||parseFloat(s)>=0))return s;
}
function opt<T extends string>(v:unknown,set:readonly T[]){return normalizeEnum(typeof v==='string'?v:undefined,set)}
function common(p:Props,kind:Kind) {
 return {'data-agy-batch':'layout','data-d-component':kind,'data-pwa-view':p.mobile?names[kind]:undefined,
  className:'agy-batch-layout agy-layout-'+kind+' openui-intelligent-'+kind,...(p.container?{nested:true}:{})};
}
// Original OpenLang Row/Col/Grid numeric gaps are 4px ticks; explicit CSS lengths
// are literal lengths. New Flow takes literal lengths (no old numeric contract).
export function batchLayoutInput(name:string,props:Record<string,unknown>):Props {
 const q={...props};if(['Row','Col','Grid'].includes(name)&&finite(q.gap))q.gap=q.gap*4;
 if(name==='Row'&&typeof q.wrap==='boolean')q.wrap=q.wrap?'wrap':'nowrap';
 return q as Props;
}
function stack(p:Props,row:boolean) {
 const Tag=p.container||'div',w=length(p.width),h=length(p.height),style:Styles={width:w,height:h,gap:length(p.gap),flexShrink:(row?w:h)?0:undefined};
 if(p.border===true)style.border='1px solid var(--agy-layout-border)';
 const kind=row?'row':'col';
 return <Tag {...common(p,kind)} style={style} data-d-direction={kind}
   data-d-auto-spacing={p.gap==null?'':undefined} data-d-align={opt(p.align,row?ALIGN_VALUES:COL_ALIGN_VALUES)}
   data-d-justify={opt(p.justify,JUSTIFY_VALUES)} data-d-wrap={row?opt(p.wrap,WRAP_VALUES):undefined}
   data-d-has-width={w?'':undefined} data-d-has-height={h?'':undefined} data-d-has-border={p.border===true?'':undefined}>{p.children}</Tag>
}
export const BatchRow=(p:Props)=>stack(p,true);
export const BatchCol=(p:Props)=>stack(p,false);
export function BatchGrid(p:Props) {
 const Tag=p.container||'div', count=Math.min(12,normalizeGridColumns(finite(p.columns)?p.columns:undefined)),gap=length(p.gap),min=length(p.minChildWidth);
 const defaults=p.gap==null, horizontal=gap??(defaults?'12px':'0px');
 const tracks=min&&parseFloat(min)>0?`repeat(auto-fill,minmax(min(100%,max(${min},calc((100% - ${count-1} * ${horizontal}) / ${count}))),1fr))`:`repeat(${count},minmax(0px,1fr))`;
 return <Tag {...common(p,'grid')} style={{gridTemplateColumns:tracks,rowGap:gap??(defaults?'16px':undefined),columnGap:gap??(defaults?'12px':undefined)}}>{p.children}</Tag>
}
export function BatchGridItem(p:Props) {
 const Tag=p.container||'div';
 const style:Styles={'--grid-item-column':normalizeGridSpan(finite(p.colSpan)?p.colSpan:undefined),'--grid-item-row':normalizeGridSpan(finite(p.rowSpan)?p.rowSpan:undefined)};
 return <Tag {...common(p,'grid-item')} data-d-direction="col" data-d-variant="transparent" style={style}>{p.children}</Tag>
}
export function BatchFlow(p:Props){
 const Tag=p.container||'div';return <Tag {...common(p,'flow')} data-d-layout="pack" style={{gap:length(p.gap)??'16px'}}>{p.children}</Tag>
}
export function BatchFlowItem(p:Props){
 const Tag=p.container||'div',w=finite(p.aspectWidth)&&p.aspectWidth>0?p.aspectWidth:1,h=finite(p.aspectHeight)&&p.aspectHeight>0?p.aspectHeight:1,
 span=finite(p.span)&&p.span>=1?Math.floor(p.span):1;
 const style:Styles={aspectRatio:w+' / '+h,gridColumn:'span '+span,'--flow-item-aspect-width':String(w),'--flow-item-aspect-height':String(h)};
 return <Tag {...common(p,'flow-item')} data-d-direction="col" data-d-aspect-mode="soft" data-d-auto-spacing="" data-d-has-border={p.border===true?'':undefined} style={style}>{p.children}</Tag>
}
export function BatchDivider(p:Props){
 const Tag=p.container||'div',rr=useRef<HTMLDivElement>(null),size=length(p.size,true)??(p.thickness==='thick'?'3px':'1px'),spacing=length(p.spacing,true);
 useLayoutEffect(()=>{
  const e=rr.current,par=e?.parentElement;if(!e||!par)return;
  e.setAttribute('aria-orientation',par.matches('.openui-intelligent-row,[data-box-axis=row],[data-pwa-view=Box][data-axis=row],[data-d-direction=row]')?'vertical':'horizontal');
  if(!p.flush)return;const s=getComputedStyle(par);
  for(const side of ['inline-start','inline-end','block-start','block-end'])e.style.setProperty('--agy-parent-padding-'+side,s.getPropertyValue('padding-'+side)||'0px');
 });
 const c=typeof p.color==='string'?p.color.trim():'default', token=normalizeDividerColor(c);
 const color=token.startsWith('var(--color-border')?token:typeof CSS!=='undefined' && CSS.supports('color',c) ? c : /^#[\da-f]{3,8}$/i.test(c)?c:undefined;
 const style:Styles={'--divider-size':size,'--divider-spacing':spacing,'--divider-color':color};
 return <Tag {...common(p,'divider')} className="agy-batch-layout agy-layout-divider agy-reference-divider openui-intelligent-divider" ref={rr} role="separator" aria-orientation="horizontal" data-d-custom-spacing={spacing===undefined?undefined:''} data-d-flush={p.flush?'':undefined} style={style}/>
}
export function BatchSpacer(p:Props){const Tag=p.container||'div';return <Tag {...common(p,'spacer')} aria-hidden="true" style={{'--w-spacer-min-size':length(p.minSize,true)} as Styles}/>}
