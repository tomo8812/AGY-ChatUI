// Layout/*.swift (pinned OpenUIIntelligentUI): CSS flex/grid are the Web host's
// layout engine; the outer elements are Konsta containers, not desktop views.
import type { ComponentRenderProps, Library } from '@openuidev/react-lang';
import { Block, Card } from 'konsta/react';
import { useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { bg, radius, space, size, flexStyle } from '@agy/openui-props';
import { onColor } from '@agy/openui-color';
import { isElement } from '@agy/openui-slots';
import { str } from '@agy/openui-strings';
import { konstaTextViews } from './konstaTextViews';
import './konstaLayout.css';

type P = ComponentRenderProps;
type View = ComponentType<P>;
const nodes = (v: unknown): unknown[] => Array.isArray(v) ? v.flat().filter(x => x != null) : [];
const draw = (v: unknown, render: P['renderNode']): ReactNode => isElement(v) ? render(v) : str(v);
const num = (n: unknown, fallback: number) => typeof n === 'number' && Number.isFinite(n) ? n : fallback;

function panel(kind: 'Box'|'Card'): View {
  return function KonstaPanel({props: p, renderNode}: P) {
    const row = kind === 'Box' && p.direction === 'row';
    const soft = kind === 'Card' && p.variant === 'soft';
    const media = row && nodes(p.children).some(c => isElement(c) && c.typeName === 'Image');
    const style: CSSProperties = {...flexStyle(p, !row), padding: space(p.padding),
      ...(kind === 'Box' && {background: bg(p.background), ...onColor(p.background),
        borderRadius: radius(p.radius), overflow: p.radius == null ? undefined : 'hidden',
        border: p.border ? '1px solid var(--agy-oiu-color-border)' : undefined,
        width: size(p.width), height: size(p.height), flex: typeof p.flex === 'number' && Number.isFinite(p.flex)
        ? Math.max(0,p.flex) : typeof p.width === 'number' ? '0 0 auto' : undefined}),
      ...(media && {alignItems:'flex-start',gap:16})};
    const attrs = {'data-pwa-view':kind,'data-axis':row?'row':'col','data-flow':!row && p.gap == null?'':undefined,
      'data-pwa-media-row':media?'':undefined, style};
    const children = renderNode(p.children);
    // The real Konsta Card owns paint, padding, surface and border. Only an
    // explicit OpenUI padding override replaces its stock content padding.
    return kind === 'Card'
      ? <Card component="section" outline={!soft} data-pwa-view="Card" contentWrapPadding={p.padding==null?undefined:''}>
          <div {...attrs} data-pwa-view={undefined} className="pwa-oiu-panel pwa-oiu-card-content">{children}</div>
        </Card>
      : <Block {...attrs} nested className="pwa-oiu-panel">{children}</Block>;
  };
}

function Carousel({props:p,renderNode}:P) {
  const track=useRef<HTMLDivElement>(null);
  const [edges,setEdges]=useState({start:false,end:false});
  const children=nodes(p.children), width=Math.max(80,Math.min(640,num(p.itemWidth,240)));
  const gap=space(p.gap)??'12px';
  useLayoutEffect(()=>{
    const el=track.current;
    if(!el)return;
    function measure(){
      if(!el)return;
      const offset=Math.abs(el.scrollLeft), start=offset>0, end=Math.ceil(offset)+el.clientWidth<el.scrollWidth;
      setEdges(old=>old.start===start&&old.end===end?old:{start,end});
    }
    measure(); const observer=new ResizeObserver(measure);
    observer.observe(el); for(const c of el.children)observer.observe(c);
    el.addEventListener('scroll',measure,{passive:true});
    return ()=>{observer.disconnect();el.removeEventListener('scroll',measure);};
  },[children.length,width,gap]);
  return <Block nested className="pwa-oiu-carousel" data-pwa-view="Carousel"
    data-start={edges.start||undefined} data-end={edges.end||undefined}>
    <div ref={track} className="pwa-oiu-track" role="region" aria-label="カルーセル" tabIndex={0} style={{gap}}>
      {children.map((n,i)=><div className="pwa-oiu-item" key={i} style={{flexBasis:`min(${width}px,85%)`}}>{draw(n,renderNode)}</div>)}
    </div>
  </Block>;
}
export function konstaLayoutViews(catalog: Required<Library>): Record<string, View> {
  return { ...konstaTextViews(catalog), Card:panel('Card'), Box:panel('Box'), Carousel };
}
