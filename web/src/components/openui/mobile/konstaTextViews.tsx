import {renderAnswerRuns} from '../batch/answerRuns';
// OpenUIIntelligentUI/Text, pinned at ddaec487. WebKit supplies inline line
// breaking/selection; Konsta supplies iOS primitives. No model data is rewritten.
import type {ComponentRenderProps,Library} from '@openuidev/react-lang';
import {useIsStreaming} from '@openuidev/react-lang';
import {Badge,Block,Card,BlockFooter,BlockHeader,BlockTitle,Button,Link,List as KonstaList,ListItem} from 'konsta/react';
import {Fragment,memo,useEffect,useRef,useState,type ComponentType,type CSSProperties} from 'react';
import {inline} from '@agy/openui-inline';
import {fg} from '@agy/openui-props';
import {str} from '@agy/openui-strings';
import {isElement} from '@agy/openui-slots';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import {KonstaMarkdown} from './konstaMarkdown';

type P=ComponentRenderProps;
const heading={sm:4,md:3,lg:2,xl:2,'2xl':2,'3xl':1} as const;

function Title({props:p}:P){
  const s: keyof typeof heading=typeof p.size==='string' && Object.hasOwn(heading,p.size)?p.size as keyof typeof heading:'md';
  const Heading=(`h${heading[s]}`) as 'h1'|'h2'|'h3'|'h4';
  return <BlockTitle medium={s==='lg'} large={['xl','2xl','3xl'].includes(s)} className="pwa-oiu-title"
    data-pwa-view="Title" data-size={s} style={{color:fg(p.color)}}><Heading className="pwa-oiu-heading">{inline(str(p.text))}</Heading></BlockTitle>;
}
function TextView({props:p,renderNode}:P){
  const content=Array.isArray(p.text)?p.text.flat():[p.text];
  const clamp=typeof p.maxLines==='number'&&Number.isFinite(p.maxLines)?Math.round(p.maxLines):0;
  const mixed=content.some(isElement);
  const weight=p.weight==='normal'?440:p.weight==='medium'?560:p.weight==='semibold'?640:undefined;
  return <Block nested component={mixed?'div':'p'} className="pwa-oiu-text openui-intelligent-text" data-pwa-view="Text" data-size={p.size} data-struck={p.lineThrough||undefined}
    style={{color:fg(p.color), fontWeight:weight,fontStyle:p.italic?'italic':undefined,textDecoration:p.lineThrough?'line-through':undefined,
      fontVariantNumeric:p.tabularNums?'tabular-nums':undefined,...(clamp>0&&{display:'-webkit-box',WebkitBoxOrient:'vertical',WebkitLineClamp:clamp,overflow:'hidden'})}}>
    {renderAnswerRuns(content,isElement,(part,i)=>isElement(part)?renderNode(part):inline(str(part),'t'+i))}
  </Block>;
}
function Caption({props:p}:P){
  return <BlockFooter component="p" className="pwa-oiu-caption" data-pwa-view="Caption" style={{color:fg(p.color)}}>{inline(str(p.text))}</BlockFooter>;
}
function Label({props:p}:P){
  return <BlockHeader component="span" className="pwa-oiu-label" data-pwa-view="Label">{str(p.text)}</BlockHeader>;
}
function KonstaLink({props:p}:P){
  const label=str(p.text), raw=str(p.url).trim(); let u:URL|undefined;
  try{u=new URL(raw);}catch{/* invalid URLs draw the verbatim text */}
  if(!u||!['https:','http:'].includes(u.protocol))return <Block nested component="span" className="pwa-oiu-invalid-link" data-pwa-view="Link">{label}</Block>;
  return <Link className="pwa-oiu-link dil-link" data-pwa-view="Link" data-d-component="link" href={raw}
    target="_blank" rel="noopener noreferrer"><span data-d-text-decoration="underline-dotted" className="dil-link-text">{label||u.hostname}</span></Link>;
}
function Quote({props:p}:P){
  return <Block nested component="blockquote" className="pwa-oiu-quote" data-pwa-view="Quote"><div>{inline(str(p.text))}</div>
    {Boolean(p.cite)&&<cite>{inline(str(p.cite))}</cite>}</Block>;
}
// CodeBody.display: preserve the unmodified bytes for copying. Browser tab
// stops are eight columns; a final newline has no second, visible empty row.
function Source({source}:{source:string}){
  const text=source.replace(/\r/g,'').replace(/\n$/,'');
  // The native CodeBody draws 16 source rows per immutable block to avoid
  // re-laying every previous row on each appended stream update.
  const lines=text.split('\n'), groups:string[]=[];
  for(let i=0;i<lines.length;i+=16)groups.push(lines.slice(i,i+16).join('\n'));
  return <pre className="pwa-oiu-source"><code>{groups.map((v,i)=><SourceGroup key={i} value={v} trailing={i+1<groups.length}/>)}</code></pre>;
}
function MathView({props:p}:P){
  const isInline=p.inline===true;
  // Math has no stock Konsta leaf. Preserve the Web renderer's KaTeX
  // options and MathML, with no trusted links or external resources.
  const html=katex.renderToString(str(p.tex),{displayMode:!isInline,throwOnError:false,trust:false,strict:'ignore',output:'htmlAndMathml'});
  return <Block nested component={isInline?'span':'div'} className={isInline?'pwa-oiu-math-inline':'pwa-oiu-math'}
    data-pwa-view="Math" dangerouslySetInnerHTML={{__html:html}}/>;
}
const SourceGroup=memo(function SourceGroup({value,trailing}:{value:string;trailing:boolean}){
  return <>{value}{trailing?'\n':''}</>;
});
function languageLabel(v:string){
  if(!v) return 'code';
  const words=v.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g,'').replace(/[ \t\r\n]+/g,' ');
  const bytes=new TextEncoder().encode(words);
  if(bytes.length<=4096)return words;
  let end=4096;while((bytes[end]&0xc0)===0x80)end++;
  return new TextDecoder().decode(bytes.subarray(0,end));
}
function Code({props:p}:P){
  const code=str(p.code), streaming=useIsStreaming();
  const [state,setState]=useState('Copy');
  const timeout=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const sequence=useRef(0);
  useEffect(()=>()=>{sequence.current++;clearTimeout(timeout.current);},[]);
  async function copy(){
    const turn=++sequence.current;clearTimeout(timeout.current);
    let feedback='Copied';
    try{await navigator.clipboard.writeText(code);}catch{feedback="Couldn't copy";}
    if(sequence.current!==turn)return;setState(feedback);
    timeout.current=setTimeout(()=>setState('Copy'),1500);
  }
  return <Card outline className="pwa-oiu-code" data-pwa-view="Code">
    <div className="pwa-oiu-code-header"><span>{languageLabel(str(p.language))}</span>
      <Button type="button" inline clear small disabled={streaming} aria-label={state==='Copy'?'Copy code':state==='Copied'?state:"Couldn't copy code"}
        onClick={copy}><span aria-hidden="true">{state==='Copied'?'✓':state==='Copy'?'⧉':'×'}</span> {state}</Button>
    </div><Source source={code}/></Card>;
}
function ListBody({props:p,renderNode}:P){
  const rich=Boolean(p.description)||Array.isArray(p.children);
  return <Block nested className="pwa-oiu-list-body" data-pwa-view="ListItem" data-rich={rich||undefined}>
    <div>{inline(str(p.title))}</div>
    {Boolean(p.description)&&<div className="openui-intelligent-list-description">{inline(str(p.description))}</div>}
    {p.children!=null&&<div className="pwa-oiu-list-children">{renderNode(p.children)}</div>}
  </Block>;
}
function List({props:p,renderNode}:P){
  const items:unknown[]=Array.isArray(p.items)?p.items.flat().filter(x=>x!=null):[];
  const markers=items.map(x=>isElement(x)&&x.typeName==='ListItem'?str(x.props.marker):'');
  const wide=markers.some(s=>s.length>2),step=(s:string)=>/^[A-Za-z0-9]{1,2}$/.test(s);
  const num=p.marker==='number',none=p.marker==='none',timeline=p.timeline===true;
  const dots=!wide&&!markers.some(step)&&!num&&!none&&!timeline;
  const stack=none&&!wide&&!markers.some(step);
  return <KonstaList nested dividers={false} className="pwa-oiu-list" data-pwa-view="List" data-wide={wide||undefined}
    data-dots={dots||undefined} data-stack={stack||undefined} data-timeline={timeline||undefined}>
    {items.map((x,i)=>{
      const m=markers[i],has=Boolean(m)||!none, rich=isElement(x)&&Boolean(x.props.description||x.props.children);
      const kind=step(m)?'step':m?'custom':num?'number':timeline?'ring':'dot';
      return <ListItem key={i} className="pwa-oiu-list-row" dividers={false} contentClassName="pwa-oiu-list-content"
        mediaClassName="pwa-oiu-list-media" innerClassName="pwa-oiu-list-inner" data-rich={rich||undefined}
        data-line={timeline&&i<items.length-1&&(!none||wide)||undefined} data-nolane={!has||undefined}
        media={has ? kind==='step'||kind==='number'
          ? <Badge className="pwa-oiu-marker" data-kind={kind}>{m||i+1}</Badge>
          : <span className="pwa-oiu-marker" data-kind={kind} aria-hidden={!m}>{m}</span> : undefined}
        innerChildren={isElement(x)?renderNode(x):inline(str(x))}/>;
    })}
  </KonstaList>;
}
export function konstaTextViews(catalog:Required<Library>):Record<string,ComponentType<P>>{
  // render the actual Icon node by the same mobile registry so the Swift image
  // family owns glyph lookup; the schema/allowlist is not widened here.
  function KonstaBadge({props:p,renderNode}:P){
    const chosen=typeof p.color==='string'?fg(p.color==='neutral'?'ink':p.color):undefined;
    return <Badge className="pwa-oiu-badge" data-pwa-view="Badge" data-tone={p.color}
      colors={chosen?{bg:'bg-primary/15',text:'text-primary'}:undefined}
      style={chosen?{'--color-primary':chosen} as CSSProperties:undefined}>
      {Boolean(p.icon)&&catalog.components.Icon&&<span className="pwa-oiu-badge-icon">{renderNode({type:'element',typeName:'Icon',props:{name:p.icon,size:'sm'},partial:false})}</span>}
      <span>{str(p.text)}</span></Badge>;
  }
  return {Title,Text:TextView,Label,Caption,Link:KonstaLink,Quote,Math:MathView,Code,List,ListItem:ListBody,Markdown:KonstaMarkdown,Badge:KonstaBadge};
}
