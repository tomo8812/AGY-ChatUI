import { TranscriptAnchorContext, useTranscriptAnchor } from '../../hooks/useTranscriptAnchor';
import { useRichTheme } from './useRichTheme';
import React, { createContext, lazy, Suspense, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { Row as KitRow } from '@agy/v1-view/Row';
import { Col as KitCol } from '@agy/v1-view/Col';
import { Grid as KitGrid } from '@agy/v1-view/Grid';
import { Card as KitCard } from '@agy/v1-view/Card';
import { Box as KitBox } from '@agy/v1-view/Box';
import { Text as KitText } from '@agy/v1-view/Text';
import { Quote as KitQuote } from '@agy/v1-view/Quote';
import { Caption as KitCaption } from '@agy/v1-view/Caption';
import { Title as KitTitle } from '@agy/v1-view/Title';
import { BlockTitle, Icon as KIcon, Link as KLink, Card as KCard, ListInput, ListItem, Progressbar, Segmented, SegmentedButton, Radio, Checkbox as KCheckbox } from 'konsta/react';
import {useIntelligentUiMobile} from '../openui/mobile/IntelligentUiMobile';
import {V1Action,V1Boolean,V1BoxCarrier} from './V1MobileChrome';
import './v1-mobile.css';
import { z } from 'zod/v4';
import { defineComponent, useRenderNode, type OpenUIError } from '@openuidev/react-lang';
import { Button as OpenButton, RadioGroup, RadioItem, Tabs as OpenTabs, TabsList, TabsTrigger, TabsContent, Input as OpenInput, Separator as OpenSeparator, TextArea as OpenTextArea } from '@openuidev/react-components';
import { agyOpenUiLibrary } from '../openui/catalog';
import { OpenUiSurface } from '../openui/OpenUiSurface';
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
import './v1-openui-layout.css';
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
export interface V1DocumentProps {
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
      <V1Action type="button" className="btn btn-secondary btn-xs" aria-label="前の項目" aria-disabled={activePosition===0} onClick={()=>goTo(activePosition-1)}>‹</V1Action>
      <div className="rich-carousel-indicators" role="group" aria-label="カルーセルの項目">{state.stops.map((index,position)=><V1Action
        key={index} type="button" aria-label={`項目 ${index+1}`} data-index={index} aria-current={state.active===index?'true':undefined}
        onClick={()=>goTo(position)}/>)}</div>
      <span className="rich-carousel-count" role="status" aria-label="表示位置">{activePosition+1} / {state.stops.length}</span>
      <V1Action type="button" className="btn btn-secondary btn-xs" aria-label="次の項目" aria-disabled={activePosition===lastPosition} onClick={()=>goTo(activePosition+1)}>›</V1Action>
    </div>}
  </div>;
}
function SourceAttribution({sources,compact}:{sources:RichSourceEntry[];compact?:boolean}){
  const SourceLink=useIntelligentUiMobile()?KLink:'a';
  return <div className={'rich-sources'+(compact?' rich-sources-compact':'')}>{sources.map(s=><div key={s.id} className="rich-source"><span className="rich-source-id">{s.id}</span>
    {s.url&&isValidHttpUrl(s.url)?<SourceLink href={s.url} target="_blank" rel="noopener noreferrer">{s.name}</SourceLink>:<span>{s.name}</span>}
    <small>{[s.asOf&&'基準 '+s.asOf,s.fetchedAt&&'取得 '+s.fetchedAt,s.timezone,s.unit,s.currency,s.period,s.valueStatus,s.delayNotice].filter(Boolean).join(' · ')}</small></div>)}</div>;
}
function DiagramZoom({enabled,id,children}:{enabled?:boolean;id:string;children:ReactNode}){
  return enabled?<div className="rich-diagram-zoom"><UnifiedViewerZoomShell resetKey={id} scrollClassName="rich-diagram-scroll">{children}</UnifiedViewerZoomShell></div>:<>{children}</>;
}
function Tabs({items,value,onChange,accessibleName}:{accessibleName?:string;items:Array<{id:string;label:string;badge:string;content:ReactNode}>;value?:string;onChange?:(id:string)=>void}){
  const [local,setLocal]=useState(items[0]?.id??'');
  const mobile=useIntelligentUiMobile(), id=useId();
  const active=items.some(i=>i.id===(value??local))?(value??local):items[0]?.id;
  const strip=useRef<HTMLDivElement>(null);
  const captureAnchor=useTranscriptAnchor(useContext(TranscriptAnchorContext));
  useLayoutEffect(()=>{
    const list=strip.current,selected=list?.querySelector('[aria-selected="true"]');
    if(!list||!selected)return;
    const frame=list.getBoundingClientRect(),tab=selected.getBoundingClientRect();
    if(tab.left<frame.left)list.scrollLeft+=tab.left-frame.left;
    else if(tab.right>frame.right)list.scrollLeft+=Math.min(tab.right-frame.right,tab.left-frame.left);
  },[active]);
  function choose(next:string){if(next===active)return;if(strip.current)captureAnchor(strip.current);if(onChange)onChange(next);else setLocal(next)}
  if(mobile)return <><Segmented rounded ref={strip} role="tablist" aria-label={accessibleName||'回答の表示切り替え'} className="rich-tabs" onKeyDown={e=>{
    const tabs=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')];const at=tabs.indexOf(e.target as HTMLButtonElement);if(at<0)return;
    const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:e.key==='ArrowLeft'?(at+tabs.length-1)%tabs.length:e.key==='ArrowRight'?(at+1)%tabs.length:-1;
    if(next>=0){e.preventDefault();tabs[next]!.focus();choose(items[next]!.id);}
  }}>{items.map((i,n)=><SegmentedButton key={i.id} type="button" role="tab" active={i.id===active} aria-selected={active===i.id} tabIndex={active===i.id?0:-1} id={id+'-tab'+n} aria-controls={id+'-panel'+n} onClick={()=>choose(i.id)}><span className="rich-tab-label" title={i.label}>{i.label}</span>{i.badge&&<small>{i.badge}</small>}</SegmentedButton>)}</Segmented>
    {items.map((i,n)=><div key={i.id} id={id+'-panel'+n} role="tabpanel" aria-labelledby={id+'-tab'+n} hidden={i.id!==active} tabIndex={i.id===active?0:-1}><fieldset className="rich-visibility-scope" disabled={i.id!==active}>{i.content}</fieldset></div>)}</>;
  return <OpenTabs value={active} onValueChange={choose}>
    <TabsList ref={strip} className="rich-tabs" aria-label={accessibleName||'回答の表示切り替え'}>
      {items.map(i=><TabsTrigger key={i.id} value={i.id} text={<><span className="rich-tab-label" title={i.label}>{i.label}</span>{i.badge&&<small>{i.badge}</small>}</>}/>)}
    </TabsList>
    {items.map(i=><TabsContent key={i.id} value={i.id} forceMount hidden={active!==i.id} tabIndex={active===i.id?0:-1}><fieldset className="rich-visibility-scope" disabled={active!==i.id}>{i.content}</fieldset></TabsContent>)}
  </OpenTabs>;
}
function Collapsible({title,open,defaultOpen,onChange,children}:{title:string;open?:boolean;defaultOpen?:boolean;onChange?:(open:boolean)=>void;children:ReactNode}){
  const [local,setLocal]=useState(Boolean(defaultOpen));const expanded=open??local;const id=useId();
  const captureAnchor=useTranscriptAnchor(useContext(TranscriptAnchorContext));
  return <div className="rich-collapsible"><V1Action type="button" className="btn btn-ghost rich-disclosure-toggle" aria-expanded={expanded} aria-controls={id} onClick={event=>{captureAnchor(event.currentTarget);if(onChange)onChange(!expanded);else setLocal(!expanded)}}><span>{title}</span><ChevronIcon dir={expanded?'down':'right'} size={15}/></V1Action><div id={id} hidden={!expanded}><fieldset className="rich-visibility-scope" disabled={!expanded}>{children}</fieldset></div></div>;
}
export class BlockErrorBoundary extends React.Component<{
  children: ReactNode;
  revision?: string;
  onChartRenderError?: (revision: string) => void;
  onFailure?:()=>void;
}, { failed: boolean; revision?: string }> {
  state = { failed: false, revision: this.props.revision };
  static getDerivedStateFromProps(
    props: { revision?: string }, state: { failed: boolean; revision?: string }
  ) {
    return props.revision === state.revision ? null : { failed: false, revision: props.revision };
  }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {
    this.props.onFailure?.();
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
  rejectBlock:()=>void;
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
function V1DocumentBody({document:doc,userId,chatId,artifacts=noArtifacts,actions=noActions,theme}:V1DocumentProps & {theme:'dark'|'light'}){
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
  // Upstream reports errors per element. V1's public contract is block-wide
  // invalidation and, for charts, reversion to the last valid revision.
  const [failedKey,setFailedKey]=useState<string>();
  const rejectBlock=React.useCallback(()=>setFailedKey(docKey),[docKey]);
  const onError=React.useCallback((events:OpenUIError[])=>{
    if(events.some(event=>event.severity!=='warning'))setFailedKey(docKey);
  },[docKey]);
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
  return {store,doc,authorized,prefix,host,accounting,rejectBlock,fail,dispatch,select,explicit};
  },[store,doc,authorized,prefix,actions,accounting,rejectBlock]);
  if(failedKey===docKey)throw new Error('表示できない文書です。');
  return <section className="rich-document"><RichTitle value={doc.title} store={store} accounting={accounting}/>{copied&&<p role="status">コピーしました。</p>}{error&&<div className="error-box" role="alert">{error}<V1Action className="btn btn-ghost btn-xs" type="button" onClick={()=>setError(null)}>閉じる</V1Action></div>}<V1Scope.Provider value={{node:doc.root,local:emptyLocal,path:'root',environment}}>
    <OpenUiSurface library={v1Library} response={'root = '+v1Name(doc.root.type)+'()'} isStreaming={false} mode={theme} onError={onError}/>
  </V1Scope.Provider></section>;
}
interface NodeProps {
  node: RichNode;
  local: LocalContext;
  path: string;
  environment: NodeEnvironment;
  repeat?: boolean;
  popoverTrigger?: RichPopoverTrigger;
}

// The backend never receives this catalog. Nodes are already validated, and
// callbacks, repeats, scope bindings and artifact identifiers never become Lang
// source code or model-visible props. Each child is rendered by the ORIGINAL
// OpenUI renderNode with its own registry entry (not a nested renderer).
const V1Scope=createContext<NodeProps|null>(null);
const v1Name=(kind:RichNode['type'])=>'AgyV1'+kind.split('_').map(word=>word[0]!.toUpperCase()+word.slice(1)).join('');
const V1NodeCall=React.memo(function V1NodeCall(props:NodeProps){
  const render=useRenderNode();
  const element=useMemo(()=>({type:'element',typeName:v1Name(props.node.type),partial:false,props:{}}),[props.node.type]);
  return <V1Scope.Provider value={props}>{render(element)}</V1Scope.Provider>;
});
const heavyNodes = new Set(['chart', 'svg_scene', 'node_edge_diagram', 'mermaid', 'data_table']);
const V1ScopedNode = React.memo(function V1ScopedNode(props: NodeProps) {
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
  return <>{items.map(({key, context}) => <V1NodeCall key={key} node={node} repeat={false}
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
  const {store,accounting}=environment;
  const present=useContext(V1Presentation);
  const mobile=useIntelligentUiMobile();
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
  addNode(cycle);
  const scope=preparePaintScope({node,local,path,environment,popoverTrigger},keys,inForm,cycle,mobile);
  const {v,label,unique}=scope;
  if(!present)throw new Error('無効な表示スコープです。');
  let body=present(node,scope);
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

type MatchKind<K,U> = U extends {type:infer T} ? K extends T ? U : never : never;
type V1Kind<K extends RichNode['type']>=MatchKind<K,RichNode>;
function preparePaintScope({node,local,path,environment,popoverTrigger}:NodeProps,keys:string[],inForm:boolean,cycle:RenderCycle,mobile:boolean){
  const {store,doc,authorized,prefix,host,accounting,fail,dispatch,select,explicit}=environment;
  const c=store.context(local.item,local.index,local.aliases);
  const source=(id:string|undefined,asOf?:string,fetchedAt?:string)=>formatRichSource(doc.sources,id,asOf,fetchedAt);
    const renderNode=(child:RichNode,_context:RichEvalContext,childPath:string)=><V1NodeCall node={child} local={local} path={childPath} environment={environment}/>;

    const v=<T,>(x:T|{expr:string}|undefined)=>evaluate<T>(x,c,cycle);
    const label=(x:unknown)=>text(x);
    const read=(key:string)=>c.state[key];
    const change=(bind:string,value:unknown,a?:RichStateAction[])=>select(bind,value,a,c);
    const children=(nodes:RichNode[]|undefined,suffix='children')=>nodes?.map((n,i)=><React.Fragment key={n.id}>{renderNode(n,c,path+'-'+suffix+'-'+i)}</React.Fragment>);
    const unique=prefix+'-'+Array.from(path,c=>c.codePointAt(0)!.toString(16)).join('-');
  return {mobile,store,doc,authorized,prefix,host,accounting,fail,dispatch,select,explicit,keys,inForm,cycle,c,source,renderNode,v,label,read,change,children,unique,local,path,environment,popoverTrigger};
}

type V1PaintScope=ReturnType<typeof preparePaintScope>;
function viewStack(node:V1Kind<'stack'>, {children}:V1PaintScope):ReactNode {
  const direction=typeof node.direction==='string'?{pc:node.direction,mobile:node.direction}:node.direction;
  const View=direction.pc==='row'?KitRow:KitCol;
  return <View gap={10} className="agy-v1-stack" style={{...styleLayout(node.layout),'--v1-pc-dir':direction.pc==='row'?'row':'column','--v1-mobile-dir':direction.mobile==='row'?'row':'column','--v1-pc-wrap':direction.pc==='row'?'wrap':'nowrap','--v1-mobile-wrap':direction.mobile==='row'?'wrap':'nowrap'} as CSSProperties}>{children(node.children)}</View>;
}

function viewGrid(node:V1Kind<'grid'>, {children}:V1PaintScope):ReactNode {
  const columns=typeof node.columns==='number'?{pc:node.columns,mobile:Math.min(2,node.columns)}:node.columns;
  const cols=columns==='auto-fit'?{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,'+finiteBound(node.minColWidthPx,100,600,180)+'px),1fr))'}:{'--v1-cols-pc':finiteBound(columns.pc,1,12,2),'--v1-cols-mobile':finiteBound(columns.mobile,1,12,1),gridTemplateColumns:'repeat(var(--v1-cols),minmax(0,1fr))'};
  return <KitGrid className="agy-v1-grid" gap={10} style={{...styleLayout(node.layout),...cols} as CSSProperties}>{children(node.children)}</KitGrid>;
}

function viewColumns(node:V1Kind<'columns'>, {children}:V1PaintScope):ReactNode {
  return <KitGrid gap={10} className={node.keepRowOnMobile?'agy-v1-cols agy-v1-keep':'agy-v1-cols'} style={{...styleLayout(node.layout),'--v1-col-weights':node.children.map((_,i)=>'minmax(0,'+finiteBound(node.ratios?.[i],0.1,20,1)+'fr)').join(' '),gridTemplateColumns:'var(--v1-weighted-cols)'} as CSSProperties}>{children(node.children)}</KitGrid>;
}

function viewContainer(node:V1Kind<'container'|'card'>, {mobile, c, renderNode, v, label, children, path}:V1PaintScope):ReactNode {
  const className='rich-panel rich-panel-'+(node.variant??'default');
  const body=<>{node.type==='card'&&<>{(node.title||node.headerAction)&&<div className="rich-card-header"><strong>{label(v(node.title))}</strong>{node.headerAction&&renderNode(node.headerAction,c,path+'-header')}</div>}{node.subtitle&&<div className="muted-sm">{label(v(node.subtitle))}</div>}</>}{children(node.children)}{node.type==='card'&&node.footer&&renderNode(node.footer,c,path+'-footer')}</>;
  return mobile?<KCard contentWrap={false} outline={node.variant!=='subtle'} data-v1-konsta="card" className={className} style={styleLayout(node.layout)}>{body}</KCard>:<KitCard variant={node.variant==='subtle'?'soft':'outline'} className={className} style={styleLayout(node.layout)}>{body}</KitCard>;
}
function viewResponsiveBox(node:V1Kind<'responsive_box'>, {children}:V1PaintScope):ReactNode {
  return <KitCol gap={10} className="rich-responsive-box">{children(node.children)}</KitCol>;
}
function viewScrollArea(node:V1Kind<'scroll_area'>, {children}:V1PaintScope):ReactNode {
  return <KitBox className="rich-scroll-area" style={{maxHeight:finiteBound(node.maxHeightPx,80,1200,400),overflowX:node.axis==='y'?'hidden':'auto',overflowY:node.axis==='x'?'hidden':'auto'}}>{children(node.children)}</KitBox>;
}
function viewCarousel(node:V1Kind<'carousel'>, {children}:V1PaintScope):ReactNode {
  return <RichCarousel width={finiteBound(node.itemMinWidthPx,120,500,220)} indicators={node.showIndicators}>{children(node.children)}</RichCarousel>;
}
function viewDivider(node:V1Kind<'divider'>, {v, label}:V1PaintScope):ReactNode {
  return <OpenSeparator decorative={false} orientation={node.orientation??'horizontal'} className={'rich-divider '+(node.orientation==='vertical'?'vertical':'')}>{node.label&&<span>{label(v(node.label))}</span>}</OpenSeparator>;
}
function viewSpacer(node:V1Kind<'spacer'>, {}:V1PaintScope):ReactNode {
  return <KitBox aria-hidden="true" height={space[node.size]}/>;
}
function viewText(node:V1Kind<'text'|'caption'|'note'|'quote'|'emphasis'>, {v, label}:V1PaintScope):ReactNode {
  const content=label(v(node.content)), cls='rich-'+node.type+toneClass(node.tone)+(node.mono?' rich-mono':'');
  const style={textAlign:node.align};
  if(node.type==='quote')return <KitQuote className={cls} style={style}>{content}</KitQuote>;
  if(node.type==='caption')return <KitCaption className={cls} style={style}>{content}</KitCaption>;
  return <KitText className={cls} style={style} weight={node.type==='emphasis'?'semibold':'normal'}>{node.type==='emphasis'?<strong>{content}</strong>:content}</KitText>;
}

function viewHeading(node:V1Kind<'heading'>, {mobile,v, label}:V1PaintScope):ReactNode {
  const sizes={1:'3xl',2:'lg',3:'md',4:'sm'} as const;
  if(mobile)return <BlockTitle component={'h'+node.level} className={'rich-heading agy-v1-ios-title'+toneClass(node.tone)}>{label(v(node.content))}</BlockTitle>;
  return <KitTitle className={'rich-heading'+toneClass(node.tone)} size={sizes[node.level]}>{label(v(node.content))}</KitTitle>;
}

function viewMarkdown(node:V1Kind<'markdown'>, {accounting, keys, v, label, path}:V1PaintScope):ReactNode {
  {const content=label(v(node.content));if(validateRichMarkdownContent(content))throw Error('表示できない文書です。');return <MarkdownContent content={content} strictRich richSvgAccounting={{accounting,scopePath:path+':md',deps:keys}}/>;}
}
function viewIcon(node:V1Kind<'icon'>, {mobile,v, label}:V1PaintScope):ReactNode {
  const Slot=mobile?KIcon:'span';
  {const Icon=richIcon(node.name);return Icon?<Slot aria-hidden={node.decorative===true} aria-label={node.decorative?undefined:label(v(node.ariaLabel))||node.name} role={node.decorative?undefined:'img'} className={toneClass(node.tone)}><Icon size={node.size==='lg'?24:node.size==='sm'?14:18}/></Slot>:<span className="muted-xs">{node.name}</span>;}
}
function viewBadge(node:V1Kind<'badge'|'status'>, {v, label}:V1PaintScope):ReactNode {
  return <RichBadge tone={node.tone} dot={node.dot}>{label(v(node.label))}</RichBadge>;
}
function viewStat(node:V1Kind<'stat'|'kpi_card'>, {mobile,source, v, label, children}:V1PaintScope):ReactNode {
  {
        const value=v(node.value);
        const deltaVal=node.delta!==undefined?v(node.delta):undefined;
        const deltaToneVal=deltaVal!==undefined&&deltaVal!==null?v(node.deltaTone):undefined;
        const Panel=mobile&&node.type==='kpi_card'?KCard:'div';
        return <Panel {...(mobile&&node.type==='kpi_card'?{contentWrap:false}:{})} className={'rich-kpi'+(node.type==='stat'?' plain':'')}><span className="muted-sm">{label(v(node.label))}</span><div className="rich-kpi-value">{value==null?node.missingLabel??'—':label(value)}{value!=null&&node.unit&&<small> {label(v(node.unit))}</small>}</div>{value==null&&node.missingReason&&<small>{label(v(node.missingReason))}</small>}{deltaVal!==undefined&&deltaVal!==null&&<span className={deltaToneVal==='positive'?'rich-tone-success':deltaToneVal==='negative'?'rich-tone-danger':''}>{label(deltaVal)}</span>}<small className="rich-cell-meta">{source(node.sourceId,label(v(node.asOf))||undefined,label(v(node.fetchedAt))||undefined)}</small>{children(node.children)}</Panel>;

      }
}
function viewProgress(node:V1Kind<'progress'>, {mobile,v, label}:V1PaintScope):ReactNode {
  {const max=Math.max(0.00001,num(v(node.max),100)),value=Math.min(max,Math.max(0,num(v(node.value),0)));return <label className={'rich-progress'+toneClass(node.tone)}><span className="rich-progress-label"><span>{label(v(node.label))}</span>{node.showPercent&&<strong aria-hidden="true">{Math.round(value/max*100)}%</strong>}</span>{mobile?<Progressbar className="agy-v1-ios-progress" data-v1-konsta="progress" role="progressbar" aria-label={label(v(node.label))} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} progress={value/max}/>:<progress max={max} value={value}/>}</label>;}
}
function viewList(node:V1Kind<'list'|'checklist'|'steps'|'timeline'>, {mobile,cycle, source, v, label, read, change, children, unique}:V1PaintScope):ReactNode {
  {
        const items=safeArray<{id?:string;title:string;description?:string;meta?:string;checked?:boolean;status?:string;sourceId?:string;asOf?:string}>(v(node.items),cycle);
        const saved=node.bindKey?read(node.bindKey):undefined;
        const checkedIds=new Set(Array.isArray(saved)?saved:items.flatMap((item,i)=>item.checked?[item.id??String(i)]:[]));
        const checklist=node.type==='checklist';
        const editable=checklist&&Boolean(node.bindKey);
        const Tag=node.type==='steps'?'ol':'ul';
        const done=items.reduce((total,item,i)=>total+Number(checkedIds.has(item.id??String(i))),0);
        return <>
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
            function toggle(nextChecked:boolean){const next=new Set(checkedIds);if(nextChecked)next.add(itemId);else next.delete(itemId);change(node.bindKey!,[...next]);}
            if(mobile&&!editable)return <ListItem key={itemId} title={item.title} text={item.description} after={metadata||undefined}
              media={checklist?<span className="rich-checklist-mark" data-checked={checked} aria-label={checked?'完了':'未完了'}>{checked?'✓':'○'}</span>:undefined} data-v1-konsta="list-item"/>;
            return <li key={itemId}>{editable?
              <label className="rich-list-row rich-checklist-action" data-checked={checked} onClick={event=>event.stopPropagation()}>
                {mobile?<KCheckbox component={V1BoxCarrier} data-label-id={titleId} data-details-id={item.description?descriptionId:undefined} checked={checked} onChange={e=>toggle(e.currentTarget.checked)}/>:<input type="checkbox" aria-labelledby={titleId} aria-describedby={item.description?descriptionId:undefined} checked={checked} onChange={e=>toggle(e.currentTarget.checked)}/>}{copy}
              </label>:<div className="rich-list-row" data-checked={checklist ? checked : undefined}>{checklist&&<span className="rich-checklist-mark"><span className="rich-visually-hidden">{checked?'完了':'未完了'}</span>{checked&&<CheckIcon size={12} aria-hidden="true"/>}</span>}{copy}</div>}</li>;
          })}{children(node.children)}</Tag>
        </>;
      }
}
function viewDataTable(node:V1Kind<'data_table'>, {doc, select, cycle, c, v, read}:V1PaintScope):ReactNode {
  {
        const rows=safeArray<Record<string,RichPrimitive|RichCellObject>>(v(node.rows),cycle,Math.max(1,node.columns?.length??1));
        const value=node.selectedRowBind?read(node.selectedRowBind):undefined;
        const selectedRowIndex=typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<rows.length?value:undefined;
        return <RichDataTable node={node} rows={rows} sources={doc.sources} selectedRowIndex={selectedRowIndex}
          onSelect={node.selectedRowBind||node.onRowSelect?.length?(row,index)=>select(node.selectedRowBind,index,node.onRowSelect,{...c,item:row,index}):undefined}/>;

      }
}
function viewSourceAttribution(node:V1Kind<'source_attribution'>, {doc}:V1PaintScope):ReactNode {
  return <SourceAttribution compact={node.compact} sources={(doc.sources??[]).filter(s=>!node.sourceIds||node.sourceIds.includes(s.id))}/>;
}
function viewMermaid(node:V1Kind<'mermaid'>, {accounting, keys, v, label, path}:V1PaintScope):ReactNode {
  return <MermaidBlock code={label(v(node.code))} zoomable={node.zoomable} strictRich richSvgAccounting={{accounting,scopePath:path+':lazy',deps:keys}}/>;
}
function viewSvgScene(node:V1Kind<'svg_scene'>, {accounting, dispatch, keys, cycle, c, unique, path}:V1PaintScope):ReactNode {
  return <SvgScene args={[node,c,cycle,unique,dispatch]} accounting={accounting} scopePath={path+':lazy'} deps={keys}/>;
}
function viewNodeEdgeDiagram(node:V1Kind<'node_edge_diagram'>, {accounting, select, keys, cycle, c, unique, path}:V1PaintScope):ReactNode {
  return <NodeEdgeDiagram args={[node,c,cycle,select,unique]} accounting={accounting} scopePath={path+':lazy'} deps={keys}/>;
}
function viewChart(node:V1Kind<'chart'>, {doc, accounting, select, keys, cycle, c, unique, path}:V1PaintScope):ReactNode {
  return <RichChart node={node} sources={doc.sources} context={c} cycle={cycle} select={select} clipId={unique+'-clip'} accounting={accounting} scopePath={path+':lazy'} deps={keys}/>;
}
function viewButton(node:V1Kind<'button'>, {mobile,explicit, cycle, c, v, label, popoverTrigger}:V1PaintScope):ReactNode {
  {
        const Icon=richIcon(node.icon);
        const style=node.variant??'secondary';
        const action={type:'button' as const,ref:popoverTrigger?.ref,'aria-expanded':popoverTrigger?.expanded,'aria-controls':popoverTrigger?.controls,
          className:'btn rich-widget-action btn-'+(style==='danger'?'danger-outline':style),
          disabled:Boolean(node.disabledWhen&&expression(node.disabledWhen,c,cycle)),onClick:()=>{popoverTrigger?.toggle();explicit(node.onClick,c)}};
        const content=<>{Icon&&<span aria-hidden="true" className="rich-button-icon"><Icon size={16}/></span>}<span className="rich-action-text">{label(v(node.label))}</span></>;
        return mobile?<V1Action {...action} primary={style==='primary'}>{content}</V1Action>
          :<OpenButton {...action} variant={style==='primary'?'primary':'secondary'} tone={style==='danger'?'destructive':'default'}>{content}</OpenButton>;

      }
}
function viewClickable(node:V1Kind<'clickable'|'selectable_card'>, {mobile,dispatch, cycle, c, children}:V1PaintScope):ReactNode {
  {
        const selected=Boolean(node.selectedWhen&&expression(node.selectedWhen,c,cycle));
        const Selectable=mobile&&node.type==='selectable_card'?KCard:'div';
        return <Selectable {...(mobile&&node.type==='selectable_card'?{contentWrap:false}:{})} className={'rich-selectable'+(selected?' selected':'')} role="button" tabIndex={0} aria-pressed={selected}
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
          }}>{children(node.children)}</Selectable>;

      }
}
function viewTextInput(node:V1Kind<'text_input'|'textarea'|'date_input'>, {mobile,unique,v, label, read, change}:V1PaintScope):ReactNode {
  {const val=label(read(node.bind));const common={value:val,onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>change(node.bind,e.target.value,node.onChange)};
    if(mobile)return <ListInput component="div" inputId={unique+'-input'} label={<label htmlFor={unique+'-input'}>{label(v(node.label))}</label>} type={node.type==='textarea'?'textarea':node.type==='date_input'?'date':'text'} placeholder={node.type==='date_input'?undefined:node.placeholder} min={node.type==='date_input'?node.min:undefined} max={node.type==='date_input'?node.max:undefined} maxLength={node.type==='date_input'?undefined:node.maxLength??50000} {...common} data-v1-konsta="input"/>;
    return <label className="field">{label(v(node.label))}{node.type==='textarea'?<OpenTextArea rows={4} maxLength={node.maxLength??50000} placeholder={node.placeholder} {...common}/>:node.type==='date_input'?<OpenInput type="date" min={node.min} max={node.max} {...common}/>:<OpenInput type="text" maxLength={node.maxLength??50000} placeholder={node.placeholder} {...common}/>}</label>;}
}
function viewNumberInput(node:V1Kind<'number_input'|'slider'>, {v, label, read, change, unique}:V1PaintScope):ReactNode {
  {
        const min=num(v(node.min),0),max=Math.max(min,num(v(node.max),100)),authoredStep=num(v(node.step),1);
        const step=Math.max(0.000001,authoredStep);
        const value=num(read(node.bind),min);
        const fieldLabel=label(v(node.label));
        if(node.type==='slider'){
          return <RichSlider id={unique+'-range'} name={fieldLabel} value={value} min={min} max={max}
            step={node.exactInput?(authoredStep>0?authoredStep:1):step} unit={node.unit} exactInput={node.exactInput}
            onChange={next=>change(node.bind,next,node.onChange)}/>;

        }
        return <RichNumberInput label={fieldLabel} value={value} min={min} max={max} step={step} unit={node.unit}
          onChange={next=>change(node.bind,next,node.onChange)}/>;

      }
}
function viewCheckbox(node:V1Kind<'checkbox'|'toggle'>, {v, label, read, change}:V1PaintScope):ReactNode {
  const value=Boolean(read(node.bind)), title=label(v(node.label)),onChange=(next:boolean)=>change(node.bind,next,node.onChange);
  return <V1Boolean toggle={node.type==='toggle'} label={title} checked={value} onChange={onChange}/>;
}

function viewRadioGroup(node:V1Kind<'radio_group'|'select'|'segmented'>, {mobile,select, cycle, v, label, read, change, unique}:V1PaintScope):ReactNode {
  const options=safeArray<{value:string|number;label:string;disabled?:boolean}>(v(node.options),cycle);
  const index=options.findIndex(option=>Object.is(option.value,read(node.bind))), title=label(v(node.label));
  const choose=(raw:string)=>{const i=Number(raw),option=options[i];if(i!==index&&option&&!option.disabled)change(node.bind,option.value,node.onChange)};
  if(mobile&&node.type==='select')return <ListInput component="div" type="select" dropdown inputId={unique+'-input'} label={<label htmlFor={unique+'-input'}>{title}</label>} value={String(index)} onChange={e=>choose(e.currentTarget.value)} data-v1-konsta="select">{index<0&&<option value="-1" disabled>選択してください</option>}{options.map((o,i)=><option key={i} value={i} disabled={o.disabled}>{o.label}</option>)}</ListInput>;
  if(mobile&&node.type==='radio_group')return <fieldset className="rich-options agy-v1-choices radio_group"><legend>{title}</legend><div role="radiogroup" aria-label={title}>{options.map((o,i)=><label key={i} className="agy-v1-ios-boolean"><Radio component="span" checked={index===i} name={unique} value={i} disabled={o.disabled} onChange={()=>choose(String(i))}/>{o.label}</label>)}</div></fieldset>;
  if(mobile&&node.type==='segmented')return <fieldset className="rich-options agy-v1-choices segmented"><legend>{title}</legend><Segmented rounded role="radiogroup" aria-label={title} onKeyDown={e=>{
    const choices=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')],at=choices.indexOf(e.target as HTMLButtonElement);
    if(at<0||!choices.length)return;
    const next=e.key==='Home'?0:e.key==='End'?choices.length-1:['ArrowLeft','ArrowUp'].includes(e.key)?(at+choices.length-1)%choices.length:['ArrowRight','ArrowDown'].includes(e.key)?(at+1)%choices.length:-1;
    if(next>=0){e.preventDefault();e.stopPropagation();choices[next]!.focus();choose(choices[next]!.value);}
  }}>{options.map((o,i)=><SegmentedButton key={i} type="button" role="radio" active={index===i} aria-checked={index===i} tabIndex={(index<0?options.findIndex(x=>!x.disabled):index)===i?0:-1} value={i} disabled={o.disabled} onClick={()=>choose(String(i))}><span className="agy-v1-choice-label">{o.label}</span></SegmentedButton>)}</Segmented></fieldset>;
  if(node.type==='select')return <label className="field">{title}<select className="compact-select" value={String(index)} onChange={e=>choose(e.target.value)}>{index<0&&<option value="-1" disabled>選択してください</option>}{options.map((o,i)=><option key={i} value={i} disabled={o.disabled}>{o.label}</option>)}</select></label>;
  return <fieldset className={'rich-options agy-v1-choices '+node.type}><legend>{title}</legend><RadioGroup aria-label={title} name={unique} value={String(index)} onValueChange={choose}
      onKeyDownCapture={event=>{
        if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
        const active=event.target instanceof Element?event.target.closest<HTMLElement>('[role="radio"]'):null;
        if(!active)return;
        const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)')];
        const at=items.indexOf(active as HTMLButtonElement); if(at<0)return;
        const next=event.key==='Home'?0:event.key==='End'?items.length-1:(at+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1)+items.length)%items.length;
        event.preventDefault();event.stopPropagation();items[next]!.focus();choose(items[next]!.value);
      }}>{options.map((o,i)=><RadioItem key={i} value={String(i)} disabled={o.disabled} label={<span className="agy-v1-choice-label">{o.label}</span>}/>)}</RadioGroup></fieldset>;
}

function viewTabs(node:V1Kind<'tabs'>, {v, label, read, change, children}:V1PaintScope):ReactNode {
  return <Tabs accessibleName={node.ariaLabel?label(v(node.ariaLabel)):undefined} items={node.items.map((item,i)=>({id:item.id,label:label(v(item.label)),badge:label(v(item.badge)),content:children(item.content,'tab-'+i)}))} value={node.bind?label(read(node.bind)):undefined} onChange={node.bind?id=>change(node.bind!,id):undefined}/>;
}
function viewCollapsible(node:V1Kind<'collapsible'>, {v, label, read, change, children}:V1PaintScope):ReactNode {
  return <Collapsible title={label(v(node.title))} open={node.bind?Boolean(read(node.bind)):undefined} defaultOpen={node.defaultOpen} onChange={node.bind?open=>change(node.bind!,open):undefined}>{children(node.children)}</Collapsible>;
}
function viewPopover(node:V1Kind<'popover'|'tooltip'>, {c, renderNode, v, label, children, local, path, environment, popoverTrigger}:V1PaintScope):ReactNode {
  {
        const triggerPath=path+'-trigger';
        const trigger=renderNode(node.trigger,c,triggerPath);
        const content=Array.isArray(node.content)?children(node.content):label(v(node.content));
        if(node.type==='popover'){
          const popoverTrigger=node.trigger.type==='button'&&!node.trigger.repeat?
            (binding:RichPopoverTrigger)=><V1NodeCall node={node.trigger} local={local} path={triggerPath}
              environment={environment} popoverTrigger={binding}/>:trigger;
          return <RichPopover trigger={popoverTrigger}>{content}</RichPopover>;
        }else return <RichTooltip trigger={trigger}>{content}</RichTooltip>;

      }
}
function viewForm(node:V1Kind<'form'>, {explicit, inForm, c, children}:V1PaintScope):ReactNode {
  {
        const submitLabel = richFormActionLabel(node.onSubmit);
        if(inForm){
          const submitNested=(section:HTMLElement)=>{
            if(validateRichFormFields(section)) explicit(node.onSubmit,c);
          };
          return <div role="form" className="rich-form rich-form-nested" onKeyDown={e=>{
            if(e.key!=='Enter'||(e.target as HTMLElement)?.tagName!=='INPUT'||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
            e.preventDefault();e.stopPropagation();if(isSubmittableInput(e.target))submitNested(e.currentTarget);
          }}>{children(node.children)}<V1Action primary className="btn btn-primary rich-submit-action" type="button" onClick={e=>{
            e.preventDefault();e.stopPropagation();const section=e.currentTarget.closest<HTMLElement>('.rich-form-nested');if(section)submitNested(section);
          }}>{submitLabel}</V1Action></div>;
        }else{
          return <form className="rich-form" noValidate onKeyDown={e=>{if(e.key==='Enter'&&(e.target as HTMLElement)?.tagName==='INPUT'&&!isSubmittableInput(e.target)){e.preventDefault()}}} onSubmit={e=>{
            e.preventDefault();e.stopPropagation();
            if(validateRichFormFields(e.currentTarget))explicit(node.onSubmit,c);
          }}><RichFormNestingContext.Provider value={true}>{children(node.children)}</RichFormNestingContext.Provider><V1Action primary className="btn btn-primary rich-submit-action" type="submit">{submitLabel}</V1Action></form>;
        }

      }
}
function viewEditableDraft(node:V1Kind<'editable_draft'>, {mobile,unique,accounting, fail, explicit, keys, c, v, label, read, change, path}:V1PaintScope):ReactNode {
  return <div className="rich-form">{node.format==='code'
        ?<div className="field">{label(v(node.label))}<CodeDraft language={node.language} value={label(read(node.bind))} onChange={value=>change(node.bind,value)}/></div>
        :mobile?<ListInput component="div" inputId={unique+'-draft'} type="textarea" label={<label htmlFor={unique+'-draft'}>{label(v(node.label))}</label>} value={label(read(node.bind))} onChange={e=>change(node.bind,e.currentTarget.value)} data-v1-konsta="input"/>:<label className="field">{label(v(node.label))}<OpenTextArea rows={6} value={label(read(node.bind))} onChange={e=>change(node.bind,e.target.value)}/></label>}{node.format==='markdown'&&<MarkdownContent content={label(read(node.bind))} strictRich richSvgAccounting={{accounting,scopePath:path+':draft-md',deps:keys}}/>}{node.saveAction&&<V1Action type="button" className="btn btn-secondary" onClick={()=>{if(node.saveAction?.type==='save_to_artifact')explicit([node.saveAction],c);else fail()}}>ファイルに保存</V1Action>}</div>;
}
function viewCodeBlock(node:V1Kind<'code_block'>, {v, label}:V1PaintScope):ReactNode {
  return <CodeBlock code={label(v(node.code))} language={node.language??''} copyable={node.copyable}/>;
}
function viewDiffBlock(node:V1Kind<'diff_block'>, {v, label}:V1PaintScope):ReactNode {
  return <div className="rich-diff"><div><span className="muted-sm">変更前</span><CodeBlock code={label(v(node.oldText))} language={node.language??''}/></div><div><span className="muted-sm">変更後</span><CodeBlock code={label(v(node.newText))} language={node.language??''}/></div></div>;
}
function viewMathBlock(node:V1Kind<'math_block'>, {accounting, keys, v, label, path}:V1PaintScope):ReactNode {
  {const tex=label(v(node.tex));return <RichMathBlock tex={tex} displayMode={node.displayMode!==false} accounting={accounting} scopePath={path+':math'} deps={keys}/>;}
}
function viewMediaAsset(node:V1Kind<'media_asset'>, {authorized, host, fail, v, label, local, path, environment}:V1PaintScope):ReactNode {
  {const alt=label(v(node.alt));let media:ReactNode;if(node.sourceKind==='inline_svg'&&node.svgScene)media=<V1NodeCall node={node.svgScene} local={local} path={path+':svgScene'} environment={environment}/>;else{const artifact=authorized.get(label(v(node.artifactId)));if(!artifact)throw Error('ファイルを表示できません。');const src=buildArtifactContentUrl(artifact);media=artifact.previewKind==='image'||artifact.previewKind==='svg'?<img alt={alt} src={src} loading="lazy"/>:artifact.previewKind==='video'?<video controls playsInline preload="metadata" src={src} aria-label={alt}/>:artifact.previewKind==='audio'?<RichAudioPlayer src={src} label={alt}/>:<V1Action type="button" className="btn btn-secondary rich-artifact-open" aria-label={artifact.filename} disabled={!host.openArtifact} onClick={()=>{void Promise.resolve(host.openArtifact?.(artifact.id)).catch(fail)}}><span className="rich-artifact-icon" aria-hidden="true"><FileIcon size={17}/></span><span className="rich-artifact-name">{artifact.filename}</span><span className="rich-artifact-action">開く</span></V1Action>}return <figure className="rich-media">{media}{node.caption&&<figcaption>{label(v(node.caption))}</figcaption>}</figure>;}
}

const v1Presentations={
  stack: viewStack,
  grid: viewGrid,
  columns: viewColumns,
  container: viewContainer,
  card: viewContainer,
  responsive_box: viewResponsiveBox,
  scroll_area: viewScrollArea,
  carousel: viewCarousel,
  divider: viewDivider,
  spacer: viewSpacer,
  text: viewText,
  caption: viewText,
  note: viewText,
  quote: viewText,
  emphasis: viewText,
  heading: viewHeading,
  markdown: viewMarkdown,
  icon: viewIcon,
  badge: viewBadge,
  status: viewBadge,
  stat: viewStat,
  kpi_card: viewStat,
  progress: viewProgress,
  list: viewList,
  checklist: viewList,
  steps: viewList,
  timeline: viewList,
  data_table: viewDataTable,
  source_attribution: viewSourceAttribution,
  mermaid: viewMermaid,
  svg_scene: viewSvgScene,
  node_edge_diagram: viewNodeEdgeDiagram,
  chart: viewChart,
  button: viewButton,
  clickable: viewClickable,
  selectable_card: viewClickable,
  text_input: viewTextInput,
  textarea: viewTextInput,
  date_input: viewTextInput,
  number_input: viewNumberInput,
  slider: viewNumberInput,
  checkbox: viewCheckbox,
  toggle: viewCheckbox,
  radio_group: viewRadioGroup,
  select: viewRadioGroup,
  segmented: viewRadioGroup,
  tabs: viewTabs,
  collapsible: viewCollapsible,
  popover: viewPopover,
  tooltip: viewPopover,
  form: viewForm,
  editable_draft: viewEditableDraft,
  code_block: viewCodeBlock,
  diff_block: viewDiffBlock,
  math_block: viewMathBlock,
  media_asset: viewMediaAsset,
} satisfies { [K in RichNode['type']]: (node:V1Kind<K>,scope:V1PaintScope)=>ReactNode };
type Presentation=(node:RichNode,scope:V1PaintScope)=>ReactNode;
const V1Presentation=createContext<Presentation|null>(null);
const v1Library=agyOpenUiLibrary.extend({components:{add:[
  ...Object.keys(v1Presentations).map(key=>{
    const kind=key as RichNode['type'];
    return defineComponent({name:v1Name(kind),description:'Trusted V1 '+kind+' binding.',props:z.object({}),component:function BoundV1Node(){
      const context=useContext(V1Scope);
      if(!context||context.node.type!==kind)throw new Error('無効な表示スコープです。');
      // The checked registration and typed registry are the discriminator.
      // The upstream boundary records a failed element, but its public
      // onError effect is tied to Lang reevaluation. A V1 store update does
      // not reevaluate Lang: fail the entire V1 document on that update too.
      return <BlockErrorBoundary onFailure={context.environment.rejectBlock}><V1Presentation.Provider value={v1Presentations[kind] as Presentation}><V1ScopedNode {...context}/></V1Presentation.Provider></BlockErrorBoundary>;
    }});
  }),
]}});
export function V1DocumentSurface(props:V1DocumentProps){
  const root = props.document.root;
  const docKey = useMemo(() => JSON.stringify(props.document), [props.document]);
  const theme = useRichTheme();
  const isChartStream = props.preserveChartInstance && root.type === 'chart';
  const revisionIdentity = isChartStream ? root.chartType : docKey;
  return <BlockErrorBoundary
    key={JSON.stringify([props.userId, props.chatId, revisionIdentity])}
    revision={isChartStream ? theme + ':' + docKey : undefined}
    onChartRenderError={isChartStream ? props.onChartRenderError : undefined}
  ><V1DocumentBody {...props} theme={theme}/></BlockErrorBoundary>;
}
