// Component registrations preserve existing argument order. Rendered children pass through
// the host renderer, so SVG state, streaming and AGY's local action boundaries remain intact.
import type { ComponentRenderProps, Library } from '@openuidev/react-lang';
import { defineComponent, useIsStreaming } from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { InSvg } from '@agy/openui-svg-painter';
import { isElement } from '@agy/openui-slots';
import { BarChart } from '@openuidev/react-components';
import { Icon, SVG, Link, CodeBlock, WritingBlock } from './drawing/views';
import { useIntelligentTheme } from '@agy/openui-intelligent-theme';

const shapes = new Set(['G','Circle','Ellipse','Rect','Line','Path','Polyline','Polygon','SvgText']);
const dim = (v:unknown) => typeof v === 'string' || typeof v === 'number' ? v : undefined;
const str = (v:unknown) => typeof v === 'string' ? v : undefined;
function Drawing({props:p,renderNode}:ComponentRenderProps,alt=false){
  const nodes=Array.isArray(p.children)?p.children:[], drawable=(n:unknown)=>isElement(n)&&shapes.has(n.typeName);
  const rest=nodes.filter(n=>!drawable(n)),label=str(p.label)?.trim();
  const value=str(p.viewBox)??(alt?'0 0 40 40':'');
  const vb=value.length<20000 && /^\s*[-\d.]+(\s*[\s,]\s*[-\d.]+){3}\s*$/.test(value)?value:'0 0 100 100';
  return <><SVG viewBox={vb} width={dim(p.width)} height={dim(p.height)} preserveAspectRatio={str(p.preserveAspectRatio)}
    role={label?'img':undefined} aria-label={label||undefined} aria-hidden={label?undefined:true}>
    <InSvg.Provider value={true}>{renderNode(nodes.filter(drawable))}</InSvg.Provider></SVG>{rest.length?renderNode(rest):null}</>;
}
function Writing({props:p}:ComponentRenderProps){
  const streaming=useIsStreaming();
  return <WritingBlock title={str(p.title)} defaultValue={str(p.value)} editable={p.editable===true&&!streaming} copyable={p.copyable!==false}/>;
}
function HorizontalBar({props:p}:ComponentRenderProps){
  const theme=useIntelligentTheme()?.theme;
  const rows=(Array.isArray(p.data)?p.data:[]).filter((r):r is Record<string,string|number>=>!!r&&typeof r==='object'&&!Array.isArray(r));
  const first=rows[0]; if(!first)return null;
  const category=str(p.x)||Object.keys(first).find(k=>typeof first[k]==='string')||Object.keys(first)[0];
  if(!category)return null;
  const series=Array.isArray(p.series)&&p.series.length ? p.series.filter((x):x is string=>typeof x==='string'):Object.keys(first).filter(k=>k!==category&&typeof first[k]==='number');
  const palette=Array.from({length:Math.max(series.length,1)},(_,i)=>theme?.['intelligentChart'+(i%6+1)]||['#0285ff','#00a67d','#8b5cf6','#f4a340','#e46d91','#4b9ca6'][i%6]!);
  if(palette.length>2 && palette.length%2===0)palette.unshift(palette.pop()!);
  const data=rows.map(row=>Object.fromEntries([[category,row[category]??''],...series.map(s=>[s,typeof row[s]==='number'?row[s]:0])]));
  return <BarChart data={data} categoryKey={category} orientation="horizontal" variant={p.stacked===true?'stacked':'grouped'}
    customPalette={palette} isAnimationActive={false} height={typeof p.height==='number'?p.height:undefined}/>;
}
export function createDrawingComponents(base:Required<Library>){
  const c=base.components, chart=c.Chart!, svg=c.Svg!, icon=c.Icon!,link=c.Link!;
  const nativeSvg=svg.props.extend({preserveAspectRatio:z.string().optional()});
  const NativeChart=chart.component;
  return {override:[
    defineComponent({name:'Icon',props:icon.props.extend({size:z.string().optional(),color:z.string().optional()}),description:icon.description,
      component:({props:p})=><Icon name={str(p.name)??''} size={str(p.size)} color={str(p.color)}/>}),
    defineComponent({name:'Svg',props:nativeSvg,description:svg.description,component:r=>Drawing(r)}),
    defineComponent({name:'Link',props:link.props,description:link.description,component:({props:p})=><Link href={str(p.url)??''}>{str(p.text)}</Link>}),
    defineComponent({name:'Chart',props:chart.props.extend({orientation:z.enum(['vertical','horizontal']).optional()}),description:chart.description,
      component:r=>r.props.type==='bar'&&r.props.orientation==='horizontal'?<HorizontalBar {...r}/>:<NativeChart {...r}/>}),
  ], add:[
    defineComponent({name:'SVG',props:nativeSvg.extend({viewBox:z.string().optional()}),description:svg.description,component:r=>Drawing(r,true)}),
    defineComponent({name:'CodeBlock',props:z.object({code:z.string(),language:z.string().optional(),title:z.string().optional(),showLineNumbers:z.boolean().optional(),wrap:z.boolean().optional(),copyable:z.boolean().optional()}),description:'A standalone code sample with a local copy action.',component:({props:p})=><CodeBlock {...p}/>}),
    defineComponent({name:'WritingBlock',props:z.object({value:z.string(),title:z.string().optional(),editable:z.boolean().optional(),copyable:z.boolean().optional()}),description:'Read or edit a draft locally inside this answer.',component:Writing}),
  ]};
}
// These mobile presentations now use the same schema and measured geometry; keep the existing mobile Chart chrome.
export const drawingMobileNames:string[]=[];
