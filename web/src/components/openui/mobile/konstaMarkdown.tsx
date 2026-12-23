// SwiftUI Markdown.swift supplies the block composition reference. The
// installed PC/PWA parser and inline semantics are shared to avoid a new dialect.
import { memo, useMemo } from 'react';
import type { ComponentRenderProps } from '@openuidev/react-lang';
import { Block, BlockTitle, List, ListItem } from 'konsta/react';
import { blocks, inline, type MarkdownBlock as B } from '@agy/openui-inline';
import { str } from '@agy/openui-strings';
import { KonstaWindowedTable } from './konstaMediaViews';

const Draw=memo(function Draw({b,gap}:{b:B;gap:number}){
  const style={marginBlockStart:gap};
  if(b.kind==='hr')return <hr style={style}/>;
  if(b.kind==='list'){
    const items=b.items.map((w,i)=><ListItem key={i} dividers={false} innerChildren={inline(w)}/>);
    // Konsta List always renders a UL in its wrapper. Retain a real OL/start
    // for running ordinals and use the exact same Konsta ListItem in each row.
    return b.ordered
      ? <ol className="pwa-oiu-md-ordered" style={style} start={b.start}>{items}</ol>
      : <List nested dividers={false} style={style}>{items}</List>;
  }
  if(b.kind==='h')return <BlockTitle component={'h'+(b.level+1)} medium={b.level===2} large={b.level===1} style={style}>{inline(b.text)}</BlockTitle>;
  if(b.kind==='table')return <div style={style}><KonstaWindowedTable className="pwa-oiu-md-table" headerWidthsOnly columns={b.head} rows={b.rows}
      renderHeader={value=>inline(value)} renderCell={value=>inline(str(value))} numericColumns={[]}/></div>;
  if(b.kind==='code')return <Block nested component="pre" className="pwa-oiu-md-code" style={style}><code>{b.text}</code></Block>;
  if(b.kind==='quote')return <Block nested component="blockquote" className="pwa-oiu-quote" style={style}>{inline(b.text)}</Block>;
  return <p style={style}>{inline(b.text)}</p>;
},(a,b)=>a.gap===b.gap&&JSON.stringify(a.b)===JSON.stringify(b.b));
export function KonstaMarkdown({props}:ComponentRenderProps){
  const text=str(props.text);
  const parsed=useMemo(()=>blocks(text),[text]);
  return <Block nested data-pwa-view="Markdown" className="pwa-oiu-md">{parsed.map((b,i)=>{
    const prev=parsed[i-1]?.kind;
    return <Draw key={i} b={b} gap={prev==='h'?8:b.kind==='hr'?20:!prev?0:b.kind==='h'?26:prev==='p'&&b.kind==='list'?6:12}/>;
  })}</Block>;
}
