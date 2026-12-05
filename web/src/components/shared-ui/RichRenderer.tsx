import { TranscriptAnchorContext, useTranscriptAnchor } from '../../hooks/useTranscriptAnchor';
import { useRichTheme } from './useRichTheme';
import React, { createContext, lazy, Suspense, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import DOMPurify from 'dompurify';
import katex from 'katex';
import type { RichDocumentV1, RichNode, RichLayoutProps, RichAction, RichStateAction, RichSourceEntry, RichCellObject, RichPrimitive } from '../../../../shared/rich-schema';
import { countEmbeddedSvgElementsInMarkup } from '../../../../shared/rich-svg-accounting';
import type { ArtifactRecord } from '../../types';
import { buildArtifactContentUrl } from '../../utils/viewerCache';
import { MarkdownContent, MermaidBlock, CodeBlock } from '../MarkdownContent';
import { UnifiedViewerZoomShell } from '../UnifiedViewerZoomShell';
import { CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon, FileIcon, SearchIcon, SettingsIcon, PlusIcon, CloseIcon, FolderIcon, GaugeIcon, ShieldIcon, ChevronIcon } from '../Icons';
import { createRichEvalBudget, evaluateRichExpr, isValidHttpUrl, validateRichMarkdownContent, parseRichExpr, type ExprAst, type RichEvalContext } from './RichExprEvaluator';
import { RichStateStore, type RichStateSnapshot } from './RichStateStore';
import { runExplicitRichActions, type RichActionHost } from './RichActionRunner';
import { BlockRenderAccounting, addNode, addSvgElements, color, evaluate, expression, formatRichSource, num, repeatContexts, safeArray, text, type RenderCycle, type SelectValue } from './runtime';
import { RichPopover, RichTooltip, originatesInControl, type RichPopoverTrigger } from './display/RichOverlays';
import { RichBadge, toneClass } from './display/RichBadge';
import { RichNumberInput } from './display/RichNumberInput';
import { RichSlider } from './display/RichSlider';
import { RichAudioPlayer } from './display/RichAudioPlayer';
import './rich-ui.css';
import './chart/rich-figures.css';
import './rich-controls.css';

const RichFormNestingContext = createContext(false);

function richFormActionLabel(actions: readonly RichAction[]): string {
  const explicit = actions.filter(action =>
    action.type !== 'set_state' && action.type !== 'toggle_state' &&
    action.type !== 'increment_state' && action.type !== 'reset_state');
  if (explicit.length === 0) return '適用';
  return explicit.every(action => action.type === 'submit_to_chat') ? 'チャットへ送信' : '実行';
}

const SUBMITTABLE_INPUT_TYPES = new Set(['', 'text', 'number', 'date', 'search', 'email', 'url', 'tel', 'password']);

function isSubmittableInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || target.tagName !== 'INPUT') return false;
  const inputType = (target.getAttribute('type') ?? '').toLowerCase();
  return SUBMITTABLE_INPUT_TYPES.has(inputType);
}

// Nested rich forms use a div, since browsers do not support actual nested
// forms. Validate the inputs that belong to the form the user activated,
// regardless of which HTML form happens to be their native owner.
function validateRichFormFields(form: HTMLElement): boolean {
  return Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea'))
    .filter(input=>input.willValidate&&input.closest('form.rich-form,.rich-form-nested')===form).every(input=>input.reportValidity());
}

const FORBIDDEN_MATH_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'foreignobject', 'image', 'use']);
const SVG_ATTR_MAP: Record<string, string> = {
  viewbox: 'viewBox',
  preserveaspectratio: 'preserveAspectRatio',
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-dashoffset': 'strokeDashoffset',
  'fill-rule': 'fillRule',
  'clip-rule': 'clipRule',
  'fill-opacity': 'fillOpacity',
  'stroke-opacity': 'strokeOpacity',
  'font-size': 'fontSize',
  'font-family': 'fontFamily',
  'font-weight': 'fontWeight',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'xlink:href': 'xlinkHref',
  tabindex: 'tabIndex',
};

function parseInlineCssStyle(styleText: string): React.CSSProperties {
  const result: Record<string, string> = {};
  for (const decl of styleText.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const rawProp = decl.slice(0, colon).trim();
    const rawVal = decl.slice(colon + 1).trim();
    if (!rawProp || !rawVal || /expression|url\s*\(|javascript:/i.test(rawVal)) continue;
    const prop = rawProp.startsWith('--')
      ? rawProp
      : rawProp.toLowerCase().replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    result[prop] = rawVal;
  }
  return result as React.CSSProperties;
}

function domNodeToReact(node: Node, key: string): React.ReactNode {
  if (node.nodeType === 3) {
    return node.textContent;
  }
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (FORBIDDEN_MATH_TAGS.has(tag)) return null;

  const props: Record<string, unknown> = { key };
  for (const attr of Array.from(el.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower.startsWith('on')) continue;
    if ((lower === 'href' || lower === 'xlink:href') && /^\s*(?:javascript|vbscript|data):/i.test(attr.value)) continue;
    if (lower === 'class') {
      props.className = attr.value;
    } else if (lower === 'style') {
      props.style = parseInlineCssStyle(attr.value);
    } else if (lower.startsWith('aria-') || lower.startsWith('data-')) {
      props[lower] = attr.value;
    } else if (SVG_ATTR_MAP[lower]) {
      props[SVG_ATTR_MAP[lower]] = attr.value;
    } else {
      props[attr.name] = attr.value;
    }
  }
  const children: React.ReactNode[] = [];
  let idx = 0;
  for (const child of Array.from(el.childNodes)) {
    const rendered = domNodeToReact(child, `${key}.${idx++}`);
    if (rendered !== null && rendered !== undefined) {
      children.push(rendered);
    }
  }
  return React.createElement(tag, props, children.length > 0 ? children : undefined);
}

function renderSanitizedMathToReact(html: string): React.ReactNode {
  if (!html) return null;
  if (typeof DOMParser === 'undefined') return html;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return Array.from(doc.body.childNodes).map((child, i) => domNodeToReact(child, `m${i}`));
  } catch {
    return null;
  }
}

function RichMathBlock({
  tex,
  displayMode,
  accounting,
  scopePath,
  deps,
}: {
  tex: string;
  displayMode: boolean;
  accounting: BlockRenderAccounting;
  scopePath: string;
  deps: readonly string[];
}) {
  const subscribeInvalidation = React.useCallback(
    (cb: () => void) => accounting.subscribeInvalidation(cb),
    [accounting]
  );
  const getInvalidationVersion = React.useCallback(
    () => accounting.getInvalidationVersion(),
    [accounting]
  );
  useSyncExternalStore(subscribeInvalidation, getInvalidationVersion, getInvalidationVersion);

  const renderedHtml = useMemo(() => {
    const raw = katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      maxExpand: 1000,
    });
    return DOMPurify.sanitize(raw, {
      USE_PROFILES: { html: true, mathMl: true, svg: true },
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'foreignObject', 'image', 'use'],
    });
  }, [tex, displayMode]);

  const svgCount = useMemo(() => countEmbeddedSvgElementsInMarkup(renderedHtml), [renderedHtml]);
  const renderedNodes = useMemo(() => renderSanitizedMathToReact(renderedHtml), [renderedHtml]);

  useEffect(() => () => accounting.removeScope(scopePath), [accounting, scopePath]);

  const cycle = accounting.beginScope(scopePath, deps);
  if (svgCount > 0) {
    addSvgElements(cycle, svgCount);
  }

  return (
    <div className={displayMode ? 'rich-math rich-math-display' : 'rich-math rich-math-inline'}>
      {renderedNodes}
    </div>
  );
}

const DraftCodeEditor = lazy(() => import('./editor/SourceEditor').then(({ SourceEditor }) => ({ default: SourceEditor })));
function CodeDraft({ language, value, onChange }: { language?: string; value: string; onChange: (value: string) => void }) {
  const editorRef = useRef<import('./editor/SourceEditor').SourceEditorHandle | null>(null);
  return <Suspense fallback={<span role="status">エディターを読み込み中…</span>}>
    <DraftCodeEditor editorRef={editorRef} language={language ?? 'text'} readOnly={false} value={value} onChange={onChange}/>
  </Suspense>;
}
const RichChart=lazy(()=>import('./chart/RichChartRenderer').then(({renderRichChart})=>({
  default:(props:Parameters<typeof renderRichChart>[0]&{accounting:BlockRenderAccounting;scopePath:string;deps:readonly string[]})=>{
    const cycle=props.accounting.beginScope(props.scopePath,props.deps);
    return renderRichChart({...props,cycle});
  },
})));
const SvgScene=lazy(()=>import('./diagram/SvgSceneRenderer').then(({renderSvgScene})=>({
  default:(props:{args:Parameters<typeof renderSvgScene>;accounting:BlockRenderAccounting;scopePath:string;deps:readonly string[]})=>{
    const cycle=props.accounting.beginScope(props.scopePath,props.deps);
    const [node,c,_unusedCycle,prefix,dispatch]=props.args;
    return renderSvgScene(node,c,cycle,prefix,dispatch);
  },
})));
const NodeEdgeDiagram=lazy(()=>import('./diagram/NodeEdgeDiagram').then(({renderNodeEdgeDiagram})=>({
  default:(props:{args:Parameters<typeof renderNodeEdgeDiagram>;accounting:BlockRenderAccounting;scopePath:string;deps:readonly string[]})=>{
    const cycle=props.accounting.beginScope(props.scopePath,props.deps);
    const [node,c,_unusedCycle,select,prefix]=props.args;
    return renderNodeEdgeDiagram(node,c,cycle,select,prefix);
  },
})));
const RichDataTable=lazy(()=>import('./display/RichDataTable').then(m=>({default:m.RichDataTable})));

type ArtifactHost = Omit<RichActionHost,'authorizeArtifact'>;
export interface RichRendererProps {
  document: RichDocumentV1;
  preserveChartInstance?: boolean;
  onChartRenderError?: (revision: string) => void;
  userId: string;
  chatId: string;
  artifacts?: readonly ArtifactRecord[];
  actions?: ArtifactHost;
}
const noArtifacts:readonly ArtifactRecord[]=[];
const noActions:ArtifactHost={};
const icons={check:CheckIcon,copy:CopyIcon,download:DownloadIcon,link:ExternalLinkIcon,file:FileIcon,search:SearchIcon,settings:SettingsIcon,plus:PlusIcon,x:CloseIcon,folder:FolderIcon,gauge:GaugeIcon,shield:ShieldIcon};
const richIcon=(name:string|undefined)=>name&&Object.hasOwn(icons,name)?icons[name as keyof typeof icons]:null;
const space={none:0,xs:4,sm:8,md:12,lg:20};
function finiteBound(value:unknown,min:number,max:number,fallback:number){return Math.min(max,Math.max(min,num(value,fallback)))}
function styleLayout(layout:RichLayoutProps|undefined):CSSProperties{
  if(!layout)return {};
  const span=typeof layout.span==='number'?{pc:layout.span,mobile:layout.span}:layout.span;
  const align=layout.align==='start'?'flex-start':layout.align==='end'?'flex-end':layout.align;
  const justify=layout.justify==='between'?'space-between':layout.justify==='around'?'space-around':layout.justify==='start'?'flex-start':layout.justify==='end'?'flex-end':layout.justify;
  return {
    '--rich-span-pc':finiteBound(span?.pc,1,12,1),'--rich-span-mobile':finiteBound(span?.mobile,1,12,1),
    ...(layout.gap!==undefined?{gap:space[layout.gap]}:{}),...(layout.padding!==undefined?{padding:space[layout.padding]}:{}),
    alignItems:align,justifyContent:justify,
    ...(layout.minWidthPx!==undefined?{minWidth:'min(100%, '+finiteBound(layout.minWidthPx,0,1200,0)+'px)'}:{}),
    ...(layout.maxWidthPx!==undefined?{maxWidth:finiteBound(layout.maxWidthPx,0,1600,1600)}:{}),
    ...(layout.grow!==undefined?{flexGrow:finiteBound(layout.grow,0,12,0)}:{}),
    ...(layout.shrink!==undefined?{flexShrink:finiteBound(layout.shrink,0,12,1)}:{}),
    ...(layout.wrap!==undefined?{flexWrap:layout.wrap?'wrap':'nowrap'}:{}),
  } as CSSProperties;
}
function responsiveLayout(layout:RichLayoutProps|undefined, pc:RichLayoutProps|undefined, mobile:RichLayoutProps|undefined){
  const style:Record<string,string|number>={};
  for(const [device,override] of [['pc',pc],['mobile',mobile]] as const){
    const props={...layout,...override};
    const resolved=styleLayout(props);
    for(const property of ['alignItems','justifyContent','gap','padding','minWidth','maxWidth','flexGrow','flexShrink','flexWrap'] as const){
      const value=resolved[property];
      if(value!==undefined)style['--rich-'+device+'-'+property]=typeof value==='number'&&['gap','padding','maxWidth'].includes(property)?value+'px':value;
    }
    style['--rich-'+device+'-span']=resolved[('--rich-span-'+device) as keyof CSSProperties] as number??1;
    style['--rich-'+device+'-display']=props.hideOn===device?'none':'block';
  }
  return style as CSSProperties;
}
function RichCarousel({width,indicators,children}:{width:number;indicators?:boolean;children:ReactNode}){
  const track=useRef<HTMLDivElement>(null);
  const [state,setState]=useState<{stops:number[];active:number}>({stops:[],active:0});
  const getStops=()=>{
    const el=track.current;
    if(!el)return [];
    const max=Math.max(0,el.scrollWidth-el.clientWidth);
    if(max<=1)return [];
    const origin=el.getBoundingClientRect().left;
    const items=Array.from(el.children).filter(item=>item.getBoundingClientRect().width>0);
    const stops:Array<{index:number;left:number}>=[];
    items.forEach((item,index)=>{
      const last=index===items.length-1;
      const left=last?max:Math.min(max,Math.max(0,el.scrollLeft+item.getBoundingClientRect().left-origin));
      if(stops.length&&Math.abs(stops[stops.length-1].left-left)<=1){
        if(last)stops[stops.length-1]={index,left};
      }else stops.push({index,left});
    });
    return stops;
  };
  const update=()=>{
    const el=track.current;
    if(!el)return;
    const stops=getStops();
    const active=stops.reduce<{index:number;left:number}|undefined>((closest,next)=>
      !closest||Math.abs(next.left-el.scrollLeft)<Math.abs(closest.left-el.scrollLeft)?next:closest,undefined)?.index??0;
    const indices=stops.map(stop=>stop.index);
    setState(previous=>previous.active===active&&previous.stops.length===indices.length&&
      previous.stops.every((index,i)=>index===indices[i])?previous:{stops:indices,active});
  };
  useEffect(()=>{
    if(!track.current)return;
    const el=track.current;
    const resize=new ResizeObserver(update);
    const observeItems=()=>{resize.disconnect();resize.observe(el);for(const child of el.children)resize.observe(child);update()};
    const changes=new MutationObserver(observeItems);
    changes.observe(el,{childList:true});
    observeItems();
    return()=>{resize.disconnect();changes.disconnect()};
  },[]);
  const overflow=state.stops.length>1;
  const activePosition=Math.max(0,state.stops.indexOf(state.active));
  const lastPosition=state.stops.length-1;
  const goTo=(position:number)=>{
    const index=state.stops[position];
    if(index===undefined)return;
    const stop=getStops().find(item=>item.index===index);
    if(stop)track.current?.scrollTo({left:stop.left});
  };
  return <div>
    <div ref={track} className="rich-carousel" style={{'--rich-carousel-width':width+'px'} as CSSProperties}
      role={overflow?"group":undefined} aria-label={overflow?"横に移動できる項目":undefined} tabIndex={overflow?0:undefined} onScroll={update}
      onKeyDown={event=>{
        if(!overflow||event.target!==event.currentTarget||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
        const next=event.key==='ArrowLeft'?activePosition-1:event.key==='ArrowRight'?activePosition+1:
          event.key==='Home'?0:event.key==='End'?lastPosition:undefined;
        if(next===undefined)return;
        event.preventDefault();
        goTo(next);
      }}>{children}</div>
    {indicators!==false&&overflow&&<div className="rich-carousel-navigation">
      <button type="button" className="btn btn-secondary btn-xs" aria-label="前の項目" aria-disabled={activePosition===0} onClick={()=>goTo(activePosition-1)}>‹</button>
      <div className="rich-carousel-indicators" role="group" aria-label="カルーセルの項目">{state.stops.map((index,position)=><button
        key={index} type="button" aria-label={`項目 ${index+1}`} data-index={index} aria-current={state.active===index?'true':undefined}
        onClick={()=>goTo(position)}/>)}</div>
      <span className="rich-carousel-count" role="status" aria-label="表示位置">{activePosition+1} / {state.stops.length}</span>
      <button type="button" className="btn btn-secondary btn-xs" aria-label="次の項目" aria-disabled={activePosition===lastPosition} onClick={()=>goTo(activePosition+1)}>›</button>
    </div>}
  </div>;
}
function SourceAttribution({sources,compact}:{sources:RichSourceEntry[];compact?:boolean}){
  return <div className={'rich-sources'+(compact?' rich-sources-compact':'')}>{sources.map(s=><div key={s.id} className="rich-source"><span className="rich-source-id">{s.id}</span>
    {s.url&&isValidHttpUrl(s.url)?<a href={s.url} target="_blank" rel="noopener noreferrer">{s.name}</a>:<span>{s.name}</span>}
    <small>{[s.asOf&&'基準 '+s.asOf,s.fetchedAt&&'取得 '+s.fetchedAt,s.timezone,s.unit,s.currency,s.period,s.valueStatus,s.delayNotice].filter(Boolean).join(' · ')}</small></div>)}</div>;
}
function DiagramZoom({enabled,id,children}:{enabled?:boolean;id:string;children:ReactNode}){
  return enabled?<div className="rich-diagram-zoom"><UnifiedViewerZoomShell resetKey={id} scrollClassName="rich-diagram-scroll">{children}</UnifiedViewerZoomShell></div>:<>{children}</>;
}
function Tabs({items,value,onChange,accessibleName}:{accessibleName?:string;items:Array<{id:string;label:string;badge:string;content:ReactNode}>;value?:string;onChange?:(id:string)=>void}){
  const [local,setLocal]=useState(items[0]?.id??'');
  const active=items.some(i=>i.id===(value??local))?(value??local):items[0]?.id;
  const id=useId();
  const strip=useRef<HTMLDivElement>(null);
  const captureAnchor=useTranscriptAnchor(useContext(TranscriptAnchorContext));
  useLayoutEffect(()=>{
    const list=strip.current,selected=list?.querySelector('[aria-selected="true"]');
    if(!list||!selected)return;
    const frame=list.getBoundingClientRect(),tab=selected.getBoundingClientRect();
    if(tab.left<frame.left)list.scrollLeft+=tab.left-frame.left;
    else if(tab.right>frame.right)list.scrollLeft+=Math.min(tab.right-frame.right,tab.left-frame.left);
  },[active]);
  const choose=(next:string,control:HTMLElement)=>{if(next===active)return;captureAnchor(control);if(onChange)onChange(next);else setLocal(next)};
  return <div><div ref={strip} className="rich-tabs" role="tablist" aria-label={accessibleName||"回答の表示切り替え"}>{items.map((i,n)=><button key={i.id} type="button" role="tab" id={id+'-tab-'+n} aria-controls={id+'-panel-'+n} aria-selected={active===i.id} tabIndex={active===i.id?0:-1}
    onClick={e=>choose(i.id,e.currentTarget)} onKeyDown={e=>{let next=n;if(e.key==='ArrowRight')next=(n+1)%items.length;else if(e.key==='ArrowLeft')next=(n+items.length-1)%items.length;else if(e.key==='Home')next=0;else if(e.key==='End')next=items.length-1;else return;e.preventDefault();choose(items[next].id,e.currentTarget);document.getElementById(id+'-tab-'+next)?.focus({preventScroll:true})}}><span className="rich-tab-label" title={i.label}>{i.label}</span>{i.badge&&<small>{i.badge}</small>}</button>)}</div>
    {items.map((i,n)=><div key={i.id} hidden={active!==i.id} role="tabpanel" tabIndex={active===i.id?0:undefined} id={id+'-panel-'+n} aria-labelledby={id+'-tab-'+n}><fieldset className="rich-visibility-scope" disabled={active!==i.id}>{i.content}</fieldset></div>)}
  </div>;
}
function Collapsible({title,open,defaultOpen,onChange,children}:{title:string;open?:boolean;defaultOpen?:boolean;onChange?:(open:boolean)=>void;children:ReactNode}){
  const [local,setLocal]=useState(Boolean(defaultOpen));const expanded=open??local;const id=useId();
  const captureAnchor=useTranscriptAnchor(useContext(TranscriptAnchorContext));
  return <div className="rich-collapsible"><button type="button" className="btn btn-ghost rich-disclosure-toggle" aria-expanded={expanded} aria-controls={id} onClick={event=>{captureAnchor(event.currentTarget);if(onChange)onChange(!expanded);else setLocal(!expanded)}}><span>{title}</span><ChevronIcon dir={expanded?'down':'right'} size={15}/></button><div id={id} hidden={!expanded}><fieldset className="rich-visibility-scope" disabled={!expanded}>{children}</fieldset></div></div>;
}
export class BlockErrorBoundary extends React.Component<{
  children: ReactNode;
  revision?: string;
  onChartRenderError?: (revision: string) => void;
}, { failed: boolean; revision?: string }> {
  state = { failed: false, revision: this.props.revision };
  static getDerivedStateFromProps(
    props: { revision?: string }, state: { failed: boolean; revision?: string }
  ) {
    return props.revision === state.revision ? null : { failed: false, revision: props.revision };
  }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {
    if (this.props.revision !== undefined) this.props.onChartRenderError?.(this.props.revision);
  }
  render() {
    return this.state.failed
      ? <div className="error-box" role="alert">このコンテンツを表示できません。</div>
      : this.props.children;
  }
}
type LocalContext=Pick<RichEvalContext,'item'|'index'|'aliases'>;
const emptyLocal:LocalContext={};
type NodeEnvironment={
  store:RichStateStore;doc:RichDocumentV1;authorized:Map<string,ArtifactRecord>;prefix:string;host:RichActionHost;
  accounting:BlockRenderAccounting;
  fail:()=>void;dispatch:(a:RichStateAction[],c:RichEvalContext)=>void;select:SelectValue;
  explicit:(a:readonly RichAction[],c:RichEvalContext)=>void;
};
function expressionKeys(expr:string,keys:Set<string>){
  function walk(ast:ExprAst){
    switch(ast.kind){
      case 'ident':
        if(ast.name==='$state')keys.add('state:*');
        else if(ast.name==='$computed')keys.add('computed:*');
        else if(ast.name==='$theme')keys.add('theme');
        break;
      case 'member':
        if(ast.object.kind==='ident'&&['$state','$computed'].includes(ast.object.name))keys.add(ast.object.name.slice(1)+':'+ast.property);
        else walk(ast.object);
        break;
      case 'index':
        if(ast.object.kind==='ident'&&['$state','$computed'].includes(ast.object.name)&&ast.index.kind==='literal'&&typeof ast.index.value==='string')keys.add(ast.object.name.slice(1)+':'+ast.index.value);
        else walk(ast.object);
        walk(ast.index);break;
      case 'unary':walk(ast.operand);break;
      case 'binary':walk(ast.left);walk(ast.right);break;
      case 'ternary':walk(ast.condition);walk(ast.consequent);walk(ast.alternate);break;
      case 'call':ast.args.forEach(walk);break;
      case 'array':ast.items.forEach(walk);break;
    }
  }
  try{walk(parseRichExpr(expr))}catch{keys.add('state:*');keys.add('computed:*');keys.add('theme')}
}
/** Children subscribe independently; SVG internals and chart series belong to
 * the node that paints them. Whole-record or dynamic indices stay conservative. */
export function richNodeProjection(node:RichNode):string[]{
  const keys=new Set<string>();
  const visit=(value:unknown,field:string)=>{
    if(typeof value==='string'){
      if(field==='expr'||field.endsWith('Expr')||field.endsWith('When'))expressionKeys(value,keys);
      else if(['bind','bindKey','selectedRowBind','selectedNodeBind','selectedPointBind'].includes(field))keys.add('state:'+value);
    }else if(Array.isArray(value))value.forEach(v=>visit(v,''));
    else if(value&&typeof value==='object')Object.entries(value).forEach(([k,v])=>visit(v,k));
  };
  for(const [k,v] of Object.entries(node)){
    if(['children','headerAction','footer','trigger','visibleWhen','repeat'].includes(k))continue;
    if((node.type==='popover'||node.type==='tooltip')&&k==='content'&&Array.isArray(v))continue;
    if(node.type==='tabs'&&k==='items'){for(const item of node.items){visit(item.label,'label');visit(item.badge,'badge')}continue}
    visit(v,k);
  }
  return [...keys].sort();
}
function projectionEqual(a:RichStateSnapshot,b:RichStateSnapshot,keys:readonly string[]){
  return keys.every(key=>{
    if(key==='theme')return a.theme===b.theme;
    const split=key.indexOf(':'),group=key.slice(0,split)==='state'?'state':'computed',name=key.slice(split+1);
    if(name==='*')return Object.keys(a[group]).length===Object.keys(b[group]).length&&Object.keys(a[group]).every(k=>Object.is(a[group][k],b[group][k]));
    return Object.is(a[group][name],b[group][name]);
  });
}
function useProjection(store:RichStateStore,keys:readonly string[]){
  const selector=useMemo(()=>{
    let cached=store.getSnapshot();
    return {subscribe:(listener:()=>void)=>store.subscribeProjection(keys,listener),
      get:()=>{const current=store.getSnapshot();if(!projectionEqual(cached,current,keys))cached=current;return cached}};
  },[store,keys]);
  return useSyncExternalStore(selector.subscribe,selector.get,selector.get);
}
function RichTitle({value,store,accounting}:{value:RichDocumentV1['title'];store:RichStateStore;accounting:BlockRenderAccounting}){
  const keys=useMemo(()=>{const set=new Set<string>();if(value&&typeof value==='object'&&'expr' in value)expressionKeys(String(value.expr),set);return [...set]},[value]);
  const snap=useProjection(store,keys);
  useEffect(()=>()=>accounting.removeScope('title'),[accounting]);
  accounting.setBaseSteps(snap.stats.computedStepsUsed);
  const cycle=accounting.beginScope('title',keys);
  return value?<div className="rich-document-title">{text(evaluate(value,store.context(),cycle))}</div>:null;
}
function RichRendererInner({document:doc,userId,chatId,artifacts=noArtifacts,actions=noActions,theme}:RichRendererProps & {theme:'dark'|'light'}){
  const authorized=useMemo(()=>new Map(artifacts.filter(a=>a.userId===userId&&a.chatId===chatId).map(a=>[a.id,a])),[artifacts,userId,chatId]);
  const docKey=useMemo(()=>JSON.stringify(doc),[doc]);
  const store=useMemo(()=>new RichStateStore(JSON.parse(docKey) as RichDocumentV1,[...authorized.keys()],theme),[docKey,userId,chatId]);
  store.setAuthorizedArtifactIds(authorized.keys());
  const accounting=useMemo(()=>new BlockRenderAccounting(),[store]);
  useLayoutEffect(()=>store.subscribeBeforeNotify(changedKeys=>accounting.invalidateKeys(changedKeys)),[store,accounting]);
  const [error,setError]=useState<string|null>(null);
  const [copied,setCopied]=useState(false);
  const activeAction=useRef<AbortController|null>(null);
  const latestAuthorization=useRef(authorized);latestAuthorization.current=authorized;
  useEffect(()=>()=>{activeAction.current?.abort();activeAction.current=null},[store]);
  useEffect(()=>{try{store.setTheme(theme)}catch{setError('テーマ変更を適用できませんでした。')}},[theme,store]);
  const prefix=useId().replace(/[^a-zA-Z0-9_-]/g,'');
  const environment=useMemo<NodeEnvironment>(()=>{
  const host:RichActionHost={...actions,onCopy:()=>setCopied(true),authorizeArtifact:id=>latestAuthorization.current.has(id)};
  const fail=()=>setError('操作を適用できませんでした。');
  const dispatch=(a:RichStateAction[],c:RichEvalContext)=>{try{store.dispatch(a,c);setError(null)}catch{fail()}};
  const select:SelectValue=(bind,value,a,c)=>{try{if(bind)store.set(bind,value,a,c);else if(a?.length)store.dispatch(a,c);setError(null)}catch{fail()}};
  const explicit=(a:readonly RichAction[],c:RichEvalContext)=>{
    if(activeAction.current)return;
    const controller=new AbortController();activeAction.current=controller;setError(null);setCopied(false);
    void runExplicitRichActions(a,store,c,host,controller.signal).catch(error=>{if(!controller.signal.aborted)setError(error.message==='コピーできませんでした。'?error.message:'操作を適用できませんでした。')}).finally(()=>{if(activeAction.current===controller)activeAction.current=null});
  };
  return {store,doc,authorized,prefix,host,accounting,fail,dispatch,select,explicit};
  },[store,doc,authorized,prefix,actions,accounting]);
  return <section className="rich-document"><RichTitle value={doc.title} store={store} accounting={accounting}/>{copied&&<p role="status">コピーしました。</p>}{error&&<div className="error-box" role="alert">{error}<button className="btn btn-ghost btn-xs" type="button" onClick={()=>setError(null)}>閉じる</button></div>}<RichNodeView node={doc.root} local={emptyLocal} path="root" environment={environment}/></section>;
}
interface NodeProps {
  node: RichNode;
  local: LocalContext;
  path: string;
  environment: NodeEnvironment;
  repeat?: boolean;
  popoverTrigger?: RichPopoverTrigger;
}

const heavyNodes = new Set(['chart', 'svg_scene', 'node_edge_diagram', 'mermaid', 'data_table']);
const RichNodeView = React.memo(function RichNodeView(props: NodeProps) {
  const { node, repeat = true } = props;
  if (repeat && node.repeat) return <RichRepeatView {...props}/>;
  if (node.visibleWhen) return <RichVisibilityGate {...props}/>;
  return <RichVisibleNode {...props}/>;
});

const RichRepeatView = React.memo(function RichRepeatView({ node, local, path, environment }: NodeProps) {
  const { store, accounting } = environment;
  const spec = node.repeat!;
  const keys = useMemo(() => {
    const keys = new Set<string>();
    expressionKeys(spec.itemsExpr, keys);
    return [...keys];
  }, [spec]);
  const snap = useProjection(store, keys);
  accounting.setBaseSteps(snap.stats.computedStepsUsed);
  const cycle = accounting.beginScope(path + ':repeat', keys);
  useEffect(() => () => accounting.removeSubtree(path), [accounting, path]);
  const items = repeatContexts(spec, store.context(local.item, local.index, local.aliases), cycle);
  const encodedKeys = new Set(items.map(({ key }) => encodeURIComponent(key)));
  accounting.pruneRepeatChildren(path, encodedKeys);
  return <>{items.map(({key, context}) => <RichNodeView key={key} node={node} repeat={false}
    local={{item:context.item,index:context.index,aliases:context.aliases}} path={path+':r/'+encodeURIComponent(key)+'/'} environment={environment}/>)}</>;
});

const RichVisibilityGate = React.memo(function RichVisibilityGate(props: NodeProps) {
  const { node, local, path, environment: { store, accounting } } = props;
  const condition = node.visibleWhen!;
  const keys = useMemo(() => {
    const keys = new Set<string>();
    expressionKeys(condition, keys);
    return [...keys];
  }, [condition]);
  const snap = useProjection(store, keys);
  accounting.setBaseSteps(snap.stats.computedStepsUsed);
  const scope = path + ':visible';
  const cycle = accounting.beginScope(
    scope,
    keys,
    () => Boolean(evaluateRichExpr(condition, store.context(local.item, local.index, local.aliases), createRichEvalBudget())),
  );
  useEffect(() => () => accounting.removeScope(scope), [accounting, scope]);
  if (expression(condition, store.context(local.item, local.index, local.aliases), cycle)) {
    return <RichVisibleNode {...props}/>;
  }
  accounting.removeSubtree(path, scope);
  return null;
});

function RichVisibleNode(props: NodeProps) {
  const {node}=props;
  const heavy=heavyNodes.has(node.type)||(node.type==='media_asset'&&node.sourceKind==='inline_svg');
  return heavy ? <RichHeavyViewport {...props}/> : <RichNodePaint {...props}/>;
}

function RichHeavyViewport(props: NodeProps) {
  const {node}=props;
  const paintRef=useRef<HTMLDivElement>(null);
  const intersects=useRef(true);
  const mounted=useRef(true);
  const evictedHeight=useRef(0);
  const [visible,setVisible]=useState(true);
  const [evicted,setEvicted]=useState(false);
  useEffect(()=>{
    mounted.current=true;
    return()=>{mounted.current=false};
  },[]);
  const evictStale=useMemo(()=>()=>{
    if(!mounted.current)return;
    evictedHeight.current=paintRef.current?.getBoundingClientRect().height??0;
    setEvicted(true);
  },[]);
  useEffect(()=>{
    const element=paintRef.current;
    if(!element||typeof IntersectionObserver==='undefined')return;
    const observer=new IntersectionObserver(entries=>{
      const entry=entries.at(-1);
      if(!entry)return;
      intersects.current=entry.isIntersecting;
      const nextVisible=entry.isIntersecting||element.contains(document.activeElement);
      setVisible(nextVisible);
      if(nextVisible)setEvicted(false);
    },{rootMargin:'200px'});
    observer.observe(element);
    return()=>observer.disconnect();
  },[]);
  const responsive = node.type === 'responsive_box';
  return <div ref={paintRef} className={'rich-node'+(responsive?' rich-responsive-layout':node.layout?.hideOn?' rich-hide-'+node.layout.hideOn:'')}
    data-rich-node-id={node.id} style={responsive?responsiveLayout(node.layout,node.pc,node.mobile):styleLayout(node.layout)} onFocusCapture={()=>{setVisible(true);setEvicted(false)}}
    onBlurCapture={event=>{if(!intersects.current&&!event.currentTarget.contains(event.relatedTarget))setVisible(false)}}>
    {evicted
      ? <div className="rich-paused-placeholder" aria-hidden="true" style={evictedHeight.current>0?{minHeight:evictedHeight.current}:undefined}/>
      : <RichNodePaint {...props} insideViewport paused={!visible} onEvictStale={evictStale}/>}
  </div>;
}

const emptyProjection: string[] = [];
const RichNodePaint=React.memo(function RichNodePaint({node,local,path,environment,insideViewport=false,paused=false,onEvictStale,popoverTrigger}:
  NodeProps&{insideViewport?:boolean;paused?:boolean;onEvictStale?:()=>void}){
  const {store,doc,authorized,prefix,host,accounting,fail,dispatch,select,explicit}=environment;
  const keys=useMemo(()=>richNodeProjection(node),[node]);
  useEffect(()=>()=>{accounting.removeScope(path);accounting.removeScope(path+':lazy');},[accounting,path]);
  const inForm=useContext(RichFormNestingContext);
  const snap=useProjection(store,paused?emptyProjection:keys);
  const lastPaint=useRef<React.ReactElement|null>(null);
  // Keep the mounted subtree and its local controls while releasing live subscriptions.
  if(paused){accounting.setScopePaused(path,true,onEvictStale);return lastPaint.current;}
  accounting.setScopePaused(path,false,onEvictStale);
  accounting.setBaseSteps(snap.stats.computedStepsUsed);
  const cycle:RenderCycle=accounting.beginScope(path,keys);
  const c=store.context(local.item,local.index,local.aliases);
  const source=(id:string|undefined,asOf?:string,fetchedAt?:string)=>formatRichSource(doc.sources,id,asOf,fetchedAt);
    const renderNode=(child:RichNode,_context:RichEvalContext,childPath:string)=><RichNodeView node={child} local={local} path={childPath} environment={environment}/>;
    addNode(cycle);
    const v=<T,>(x:T|{expr:string}|undefined)=>evaluate<T>(x,c,cycle);
    const label=(x:unknown)=>text(x);
    const read=(key:string)=>c.state[key];
    const change=(bind:string,value:unknown,a?:RichStateAction[])=>select(bind,value,a,c);
    const children=(nodes:RichNode[]|undefined,suffix='children')=>nodes?.map((n,i)=><React.Fragment key={n.id}>{renderNode(n,c,path+'-'+suffix+'-'+i)}</React.Fragment>);
    const unique=prefix+'-'+Array.from(path,c=>c.codePointAt(0)!.toString(16)).join('-');
    let body:ReactNode;
    switch(node.type){
      case 'stack':{
        const direction=typeof node.direction==='string'?{pc:node.direction,mobile:node.direction}:node.direction;
        body=<div className={'rich-stack rich-stack-pc-'+direction.pc+' rich-stack-mobile-'+direction.mobile} style={styleLayout(node.layout)}>{children(node.children)}</div>;break;
      }
      case 'grid':{
        const columns=typeof node.columns==='number'?{pc:node.columns,mobile:Math.min(2,node.columns)}:node.columns;
        const style=columns==='auto-fit'?{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,'+finiteBound(node.minColWidthPx,100,600,180)+'px),1fr))'}:{'--rich-cols-pc':finiteBound(columns.pc,1,12,2),'--rich-cols-mobile':finiteBound(columns.mobile,1,12,1)};
        body=<div className="rich-grid" style={{...styleLayout(node.layout),...style} as CSSProperties}>{children(node.children)}</div>;break;
      }
      case 'columns': body=<div className={'rich-columns'+(node.keepRowOnMobile?' rich-keep-row':'')} style={{...styleLayout(node.layout),'--rich-columns':node.children.map((_,i)=>'minmax(0,'+finiteBound(node.ratios?.[i],0.1,20,1)+'fr)').join(' ')} as CSSProperties}>{children(node.children)}</div>;break;
      case 'container':case 'card':body=<section className={'rich-panel rich-panel-'+(node.variant??'default')} style={styleLayout(node.layout)}>{node.type==='card'&&<>{(node.title||node.headerAction)&&<div className="rich-card-header"><strong>{label(v(node.title))}</strong>{node.headerAction&&renderNode(node.headerAction,c,path+'-header')}</div>}{node.subtitle&&<div className="muted-sm">{label(v(node.subtitle))}</div>}</>}{children(node.children)}{node.type==='card'&&node.footer&&renderNode(node.footer,c,path+'-footer')}</section>;break;
      case 'responsive_box':body=<div className="rich-responsive-box">{children(node.children)}</div>;break;
      case 'scroll_area':body=<div className="rich-scroll-area" style={{maxHeight:finiteBound(node.maxHeightPx,80,1200,400),overflowX:node.axis==='y'?'hidden':'auto',overflowY:node.axis==='x'?'hidden':'auto'}}>{children(node.children)}</div>;break;
      case 'carousel':body=<RichCarousel width={finiteBound(node.itemMinWidthPx,120,500,220)} indicators={node.showIndicators}>{children(node.children)}</RichCarousel>;break;
      case 'divider':body=<div role="separator" className={'rich-divider '+(node.orientation==='vertical'?'vertical':'')}>{node.label&&<span>{label(v(node.label))}</span>}</div>;break;
      case 'spacer':body=<div aria-hidden="true" style={{height:space[node.size]}}/>;break;
      case 'text':case 'caption':case 'note':case 'quote':case 'emphasis':{
        const Tag=node.type==='quote'?'blockquote':node.type==='emphasis'?'strong':node.type==='caption'?'small':'div';
        body=<Tag className={'rich-'+node.type+toneClass(node.tone)+(node.mono?' rich-mono':'')} style={{textAlign:node.align}}>{label(v(node.content))}</Tag>;break;
      }
      case 'heading':{const Tag=([1,2,3,4].includes(node.level)?'h'+node.level:'h3') as 'h1'|'h2'|'h3'|'h4';body=<Tag className={'rich-heading'+toneClass(node.tone)}>{label(v(node.content))}</Tag>;break}
      case 'markdown':{const content=label(v(node.content));if(validateRichMarkdownContent(content))throw Error('表示できない文書です。');body=<MarkdownContent content={content} strictRich richSvgAccounting={{accounting,scopePath:path+':md',deps:keys}}/>;break}
      case 'icon':{const Icon=richIcon(node.name);body=Icon?<span aria-hidden={node.decorative===true} aria-label={node.decorative?undefined:label(v(node.ariaLabel))||node.name} role={node.decorative?undefined:'img'} className={toneClass(node.tone)}><Icon size={node.size==='lg'?24:node.size==='sm'?14:18}/></span>:<span className="muted-xs">{node.name}</span>;break}
      case 'badge':case 'status':body=<RichBadge tone={node.tone} dot={node.dot}>{label(v(node.label))}</RichBadge>;break;
      case 'stat':case 'kpi_card':{
        const value=v(node.value);
        const deltaVal=node.delta!==undefined?v(node.delta):undefined;
        const deltaToneVal=deltaVal!==undefined&&deltaVal!==null?v(node.deltaTone):undefined;
        body=<div className={'rich-kpi'+(node.type==='stat'?' plain':'')}><span className="muted-sm">{label(v(node.label))}</span><div className="rich-kpi-value">{value==null?node.missingLabel??'—':label(value)}{value!=null&&node.unit&&<small> {label(v(node.unit))}</small>}</div>{value==null&&node.missingReason&&<small>{label(v(node.missingReason))}</small>}{deltaVal!==undefined&&deltaVal!==null&&<span className={deltaToneVal==='positive'?'rich-tone-success':deltaToneVal==='negative'?'rich-tone-danger':''}>{label(deltaVal)}</span>}<small className="rich-cell-meta">{source(node.sourceId,label(v(node.asOf))||undefined,label(v(node.fetchedAt))||undefined)}</small>{children(node.children)}</div>;
        break;
      }
      case 'progress':{const max=Math.max(0.00001,num(v(node.max),100)),value=Math.min(max,Math.max(0,num(v(node.value),0)));body=<label className={'rich-progress'+toneClass(node.tone)}><span className="rich-progress-label"><span>{label(v(node.label))}</span>{node.showPercent&&<strong aria-hidden="true">{Math.round(value/max*100)}%</strong>}</span><progress max={max} value={value}/></label>;break}
      case 'list':case 'checklist':case 'steps':case 'timeline':{
        const items=safeArray<{id?:string;title:string;description?:string;meta?:string;checked?:boolean;status?:string;sourceId?:string;asOf?:string}>(v(node.items),cycle);
        const saved=node.bindKey?read(node.bindKey):undefined;
        const checkedIds=new Set(Array.isArray(saved)?saved:items.flatMap((item,i)=>item.checked?[item.id??String(i)]:[]));
        const checklist=node.type==='checklist';
        const editable=checklist&&Boolean(node.bindKey);
        const Tag=node.type==='steps'?'ol':'ul';
        const done=items.reduce((total,item,i)=>total+Number(checkedIds.has(item.id??String(i))),0);
        body=<>
          {editable&&items.length>0&&<p className="rich-checklist-summary" role="status">{items.length}件中 {done}件完了</p>}
          <Tag role="list" className={'rich-list rich-list-'+node.type}>{items.map((item,i)=>{
            const itemId=item.id??String(i);
            const checked=checkedIds.has(itemId);
            const titleId=unique+'-item-'+i;
            const descriptionId=titleId+'-description';
            const metadata=[item.meta,item.status,source(item.sourceId,item.asOf)].filter(Boolean).join(' · ');
            const copy=<span className="rich-list-copy"><strong id={titleId}>{item.title}</strong>
              {item.description&&<span id={descriptionId} className="rich-list-description">{item.description}</span>}
              {metadata&&<small className="rich-cell-meta">{metadata}</small>}</span>;
            return <li key={itemId}>{editable?
              <label className="rich-list-row rich-checklist-action" data-checked={checked} onClick={event=>event.stopPropagation()}>
                <input type="checkbox" aria-labelledby={titleId} aria-describedby={item.description?descriptionId:undefined} checked={checked} onChange={e=>{
                  const next=new Set(checkedIds);
                  if(e.target.checked)next.add(itemId);else next.delete(itemId);
                  change(node.bindKey!,[...next]);
                }}/>{copy}
              </label>:<div className="rich-list-row" data-checked={checklist ? checked : undefined}>{checklist&&<span className="rich-checklist-mark"><span className="rich-visually-hidden">{checked?'完了':'未完了'}</span>{checked&&<CheckIcon size={12} aria-hidden="true"/>}</span>}{copy}</div>}</li>;
          })}{children(node.children)}</Tag>
        </>;break;
      }
      case 'data_table':{
        const rows=safeArray<Record<string,RichPrimitive|RichCellObject>>(v(node.rows),cycle,Math.max(1,node.columns?.length??1));
        const value=node.selectedRowBind?read(node.selectedRowBind):undefined;
        const selectedRowIndex=typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<rows.length?value:undefined;
        body=<RichDataTable node={node} rows={rows} sources={doc.sources} selectedRowIndex={selectedRowIndex}
          onSelect={node.selectedRowBind||node.onRowSelect?.length?(row,index)=>select(node.selectedRowBind,index,node.onRowSelect,{...c,item:row,index}):undefined}/>;
        break;
      }
      case 'source_attribution':body=<SourceAttribution compact={node.compact} sources={(doc.sources??[]).filter(s=>!node.sourceIds||node.sourceIds.includes(s.id))}/>;break;
      case 'mermaid':body=<MermaidBlock code={label(v(node.code))} zoomable={node.zoomable} strictRich richSvgAccounting={{accounting,scopePath:path+':lazy',deps:keys}}/>;break;
      case 'svg_scene':body=<SvgScene args={[node,c,cycle,unique,dispatch]} accounting={accounting} scopePath={path+':lazy'} deps={keys}/>;break;
      case 'node_edge_diagram':body=<NodeEdgeDiagram args={[node,c,cycle,select,unique]} accounting={accounting} scopePath={path+':lazy'} deps={keys}/>;break;
      case 'chart':body=<RichChart node={node} sources={doc.sources} context={c} cycle={cycle} select={select} clipId={unique+'-clip'} accounting={accounting} scopePath={path+':lazy'} deps={keys}/>;break;
      case 'button':{
        const Icon=richIcon(node.icon);
        body=<button type="button" ref={popoverTrigger?.ref} aria-expanded={popoverTrigger?.expanded} aria-controls={popoverTrigger?.controls}
          className={'btn rich-widget-action btn-'+(node.variant==='danger'?'danger-outline':node.variant??'secondary')}
          disabled={Boolean(node.disabledWhen&&expression(node.disabledWhen,c,cycle))}
          onClick={()=>{popoverTrigger?.toggle();explicit(node.onClick,c)}}>
          {Icon&&<span aria-hidden="true" className="rich-button-icon"><Icon size={16}/></span>}<span className="rich-action-text">{label(v(node.label))}</span>
        </button>;
        break;
      }
      case 'clickable':case 'selectable_card':{
        const selected=Boolean(node.selectedWhen&&expression(node.selectedWhen,c,cycle));
        body=<div className={'rich-selectable'+(selected?' selected':'')} role="button" tabIndex={0} aria-pressed={selected}
          onClick={event=>{
            if (event.defaultPrevented || originatesInControl(event.target,event.currentTarget)) return;
            event.stopPropagation();
            dispatch(node.onClick,c);
          }}
          onKeyDown={event=>{
            if(event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){
              event.preventDefault();
              event.stopPropagation();
              dispatch(node.onClick,c);
            }
          }}>{children(node.children)}</div>;
        break;
      }
      case 'text_input':case 'textarea':case 'date_input':{const val=label(read(node.bind));const common={value:val,onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>change(node.bind,e.target.value,node.onChange)};body=<label className="field">{label(v(node.label))}{node.type==='textarea'?<textarea rows={4} maxLength={node.maxLength??50000} placeholder={node.placeholder} {...common}/>:node.type==='date_input'?<input type="date" min={node.min} max={node.max} {...common}/>:<input type="text" maxLength={node.maxLength??50000} placeholder={node.placeholder} {...common}/>}</label>;break}
      case 'number_input':case 'slider':{
        const min=num(v(node.min),0),max=Math.max(min,num(v(node.max),100)),authoredStep=num(v(node.step),1);
        const step=Math.max(0.000001,authoredStep);
        const value=num(read(node.bind),min);
        const fieldLabel=label(v(node.label));
        if(node.type==='slider'){
          body=<RichSlider id={unique+'-range'} name={fieldLabel} value={value} min={min} max={max}
            step={node.exactInput?(authoredStep>0?authoredStep:1):step} unit={node.unit} exactInput={node.exactInput}
            onChange={next=>change(node.bind,next,node.onChange)}/>;
          break;
        }
        body=<RichNumberInput label={fieldLabel} value={value} min={min} max={max} step={step} unit={node.unit}
          onChange={next=>change(node.bind,next,node.onChange)}/>;
        break;
      }
      case 'checkbox':case 'toggle':body=<label className={node.type==='toggle' ? 'rich-checkbox rich-toggle' : 'rich-checkbox'}><input type="checkbox" role={node.type==='toggle'?'switch':undefined} checked={Boolean(read(node.bind))} onChange={e=>change(node.bind,e.target.checked,node.onChange)}/><span>{label(v(node.label))}</span></label>;break;
      case 'radio_group':case 'select':case 'segmented':{const options=safeArray<{value:string|number;label:string;disabled?:boolean}>(v(node.options),cycle);const index=options.findIndex(o=>Object.is(o.value,read(node.bind)));body=node.type==='select'?<label className="field">{label(v(node.label))}<select className="compact-select" value={String(index)} onChange={e=>{const o=options[Number(e.target.value)];if(o&&!o.disabled)change(node.bind,o.value,node.onChange)}}>{index<0&&<option value="-1" disabled>選択してください</option>}{options.map((o,i)=><option key={i} value={i} disabled={o.disabled}>{o.label}</option>)}</select></label>:<fieldset className={'rich-options '+node.type}><legend>{label(v(node.label))}</legend><div className="rich-option-list">{options.map((o,i)=><label key={i} className={index===i?'selected':''}><input name={unique} type="radio" checked={i===index} disabled={o.disabled} onChange={()=>change(node.bind,o.value,node.onChange)}/><span>{o.label}</span></label>)}</div></fieldset>;break}
      case 'tabs':body=<Tabs accessibleName={node.ariaLabel?label(v(node.ariaLabel)):undefined} items={node.items.map((item,i)=>({id:item.id,label:label(v(item.label)),badge:label(v(item.badge)),content:children(item.content,'tab-'+i)}))} value={node.bind?label(read(node.bind)):undefined} onChange={node.bind?id=>change(node.bind!,id):undefined}/>;break;
      case 'collapsible':body=<Collapsible title={label(v(node.title))} open={node.bind?Boolean(read(node.bind)):undefined} defaultOpen={node.defaultOpen} onChange={node.bind?open=>change(node.bind!,open):undefined}>{children(node.children)}</Collapsible>;break;
      case 'popover':case 'tooltip':{
        const triggerPath=path+'-trigger';
        const trigger=renderNode(node.trigger,c,triggerPath);
        const content=Array.isArray(node.content)?children(node.content):label(v(node.content));
        if(node.type==='popover'){
          const popoverTrigger=node.trigger.type==='button'&&!node.trigger.repeat?
            (binding:RichPopoverTrigger)=><RichNodeView node={node.trigger} local={local} path={triggerPath}
              environment={environment} popoverTrigger={binding}/>:trigger;
          body=<RichPopover trigger={popoverTrigger}>{content}</RichPopover>;
        }else body=<RichTooltip trigger={trigger}>{content}</RichTooltip>;
        break;
      }
      case 'form':{
        const submitLabel = richFormActionLabel(node.onSubmit);
        if(inForm){
          const submitNested=(section:HTMLElement)=>{
            if(validateRichFormFields(section)) explicit(node.onSubmit,c);
          };
          body=<div role="form" className="rich-form rich-form-nested" onKeyDown={e=>{
            if(e.key!=='Enter'||(e.target as HTMLElement)?.tagName!=='INPUT'||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
            e.preventDefault();e.stopPropagation();if(isSubmittableInput(e.target))submitNested(e.currentTarget);
          }}>{children(node.children)}<button className="btn btn-primary rich-submit-action" type="button" onClick={e=>{
            e.preventDefault();e.stopPropagation();const section=e.currentTarget.closest<HTMLElement>('.rich-form-nested');if(section)submitNested(section);
          }}>{submitLabel}</button></div>;
        }else{
          body=<form className="rich-form" noValidate onKeyDown={e=>{if(e.key==='Enter'&&(e.target as HTMLElement)?.tagName==='INPUT'&&!isSubmittableInput(e.target)){e.preventDefault()}}} onSubmit={e=>{
            e.preventDefault();e.stopPropagation();
            if(validateRichFormFields(e.currentTarget))explicit(node.onSubmit,c);
          }}><RichFormNestingContext.Provider value={true}>{children(node.children)}</RichFormNestingContext.Provider><button className="btn btn-primary rich-submit-action" type="submit">{submitLabel}</button></form>;
        }
        break;
      }
      case 'editable_draft':body=<div className="rich-form">{node.format==='code'
        ?<div className="field">{label(v(node.label))}<CodeDraft language={node.language} value={label(read(node.bind))} onChange={value=>change(node.bind,value)}/></div>
        :<label className="field">{label(v(node.label))}<textarea rows={6} value={label(read(node.bind))} onChange={e=>change(node.bind,e.target.value)}/></label>}{node.format==='markdown'&&<MarkdownContent content={label(read(node.bind))} strictRich richSvgAccounting={{accounting,scopePath:path+':draft-md',deps:keys}}/>}{node.saveAction&&<button type="button" className="btn btn-secondary" onClick={()=>{if(node.saveAction?.type==='save_to_artifact')explicit([node.saveAction],c);else fail()}}>ファイルに保存</button>}</div>;break;
      case 'code_block':body=<CodeBlock code={label(v(node.code))} language={node.language??''} copyable={node.copyable}/>;break;
      case 'diff_block':body=<div className="rich-diff"><div><span className="muted-sm">変更前</span><CodeBlock code={label(v(node.oldText))} language={node.language??''}/></div><div><span className="muted-sm">変更後</span><CodeBlock code={label(v(node.newText))} language={node.language??''}/></div></div>;break;
      case 'math_block':{const tex=label(v(node.tex));body=<RichMathBlock tex={tex} displayMode={node.displayMode!==false} accounting={accounting} scopePath={path+':math'} deps={keys}/>;break}
      case 'media_asset':{const alt=label(v(node.alt));let media:ReactNode;if(node.sourceKind==='inline_svg'&&node.svgScene)media=<RichNodeView node={node.svgScene} local={local} path={path+':svgScene'} environment={environment}/>;else{const artifact=authorized.get(label(v(node.artifactId)));if(!artifact)throw Error('ファイルを表示できません。');const src=buildArtifactContentUrl(artifact);media=artifact.previewKind==='image'||artifact.previewKind==='svg'?<img alt={alt} src={src} loading="lazy"/>:artifact.previewKind==='video'?<video controls playsInline preload="metadata" src={src} aria-label={alt}/>:artifact.previewKind==='audio'?<RichAudioPlayer src={src} label={alt}/>:<button type="button" className="btn btn-secondary rich-artifact-open" aria-label={artifact.filename} disabled={!host.openArtifact} onClick={()=>{void Promise.resolve(host.openArtifact?.(artifact.id)).catch(fail)}}><span className="rich-artifact-icon" aria-hidden="true"><FileIcon size={17}/></span><span className="rich-artifact-name">{artifact.filename}</span><span className="rich-artifact-action">開く</span></button>}body=<figure className="rich-media">{media}{node.caption&&<figcaption>{label(v(node.caption))}</figcaption>}</figure>;break}
      default:body=<div className="error-box">この項目は表示できません。</div>;
    }
    if(node.type==='svg_scene'||node.type==='node_edge_diagram'){
      body=<DiagramZoom enabled={node.zoomable} id={unique}>{body}</DiagramZoom>;
    }
    const responsive=node.type==='responsive_box';
    const content=<Suspense fallback={<span className="muted-xs" role="status">読み込み中…</span>}>{body}</Suspense>;
    const ariaLabel=node.ariaLabel?label(v(node.ariaLabel)):undefined;
    const rendered=insideViewport?<div aria-label={ariaLabel}>{content}</div>:
      <div className={'rich-node'+(responsive?' rich-responsive-layout':node.layout?.hideOn?' rich-hide-'+node.layout.hideOn:'')}
        style={responsive?responsiveLayout(node.layout,node.pc,node.mobile):styleLayout(node.layout)}
        data-rich-node-id={node.id} aria-label={ariaLabel}>{content}</div>;
    lastPaint.current=rendered;
    return rendered;
});

export function RichRenderer(props:RichRendererProps){
  const root = props.document.root;
  const docKey = useMemo(() => JSON.stringify(props.document), [props.document]);
  const theme = useRichTheme();
  const isChartStream = props.preserveChartInstance && root.type === 'chart';
  const revisionIdentity = isChartStream ? root.chartType : docKey;
  return <BlockErrorBoundary
    key={JSON.stringify([props.userId, props.chatId, revisionIdentity])}
    revision={isChartStream ? theme + ':' + docKey : undefined}
    onChartRenderError={isChartStream ? props.onChartRenderError : undefined}
  ><RichRendererInner {...props} theme={theme}/></BlockErrorBoundary>;
}
