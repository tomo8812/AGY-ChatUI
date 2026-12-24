import '../dev-policy';
// Separate Vite dev entry. No AGY server, chat, external service, or shared state.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OpenUiSurface } from '../OpenUiSurface';
const layout = window.matchMedia('(max-width: 700px)');
function demoViewport() { document.documentElement.dataset.layoutMode=layout.matches?'mobile':'desktop'; }
demoViewport(); layout.addEventListener('change', demoViewport);
const fixture=new URLSearchParams(location.search).get('fixture');
const lines=fixture==='timer'?[
 'root = Col([Timer($left,"Clock"),Text("Remaining " + $left)])',
 '$left = 60',
]:fixture==='embeds'?[
  'root = Col([Text("前の本文"), HtmlView("<b>HTMLセンチネル</b>", 240, "HTML題名センチネル"), YouTube("https://example.invalid/video","動画題名センチネル"),Text("後ろの本文")])',
]:fixture==='copy'?[
 'root = Col([Button("コピーを依頼", @CopyToClipboard("検証用テキスト"))])'
]:fixture==='fields'?[
 'root = Col([Input($value, "短文"), TextArea($long,"長文"),Input($n,"数値","number"),Text($value),Text($long),Text("数: "+$n)])',
 '$value = "入力前"', '$long = "編集前"', '$n = 2',
]:fixture==='offline'?[
 'root = Col([SearchImage("公園の入口"),map,Text("選択: " + $selected)])',
 '$selected = ""',
 'map = Map([MapMarker("北の入口", 35.71, 139.77, "入口"), MapMarker("南の広場", 35.70, 139.76, "広場")], true, $selected)',
]:[
 'root = Col([title, badge, actions, status, tabs, table, chart, drawing], 4)',
 'title = Title("Independent OpenUI", "xl")',
 'badge = Badge("確認済み", "success", "check")',
 '$count = 0',
 'actions = Row([Button("増やす", Action([@Set($count, $count + 1)]), "solid")], 2)',
 'status = Text("回数: " + $count)',
 'tabs = SegmentedControl($view, ["一覧", "推移"])',
 '$view = "一覧"',
 'table = Card([Title("計測結果", "md"), Table(["区分","値"], [["A",12],["B",18]])], "outline")',
 'chart = Chart("bar", [{label:"A", score:12},{label:"B", score:18}], "label", ["score"], "number", false, 180)',
 'drawing = Svg([Rect(0,0,70,30,"info")], "0 0 100 40", "図")',
];
function Demo(){
 const [step,setStep]=useState(lines.length),[mode,setMode]=useState<'light'|'dark'>('light');
 return <article style={{maxWidth:'48rem',margin:'auto',padding:'1rem',minHeight:'100vh',boxSizing:'border-box',background:mode==='dark'?'#171717':'#fff',color:mode==='dark'?'#eee':'#151515'}}>
 <nav aria-label="検証操作" style={{display:'flex',gap:12,marginBottom:24}}><button onClick={()=>setStep(2)}>開始</button><button onClick={()=>setStep(x=>Math.min(lines.length,x+1))}>次の行</button><button onClick={()=>setStep(lines.length)}>確定</button><button onClick={()=>setMode(x=>x==='light'?'dark':'light')}>テーマ</button></nav>
 <OpenUiSurface onAction={fixture==='copy'?event=>{ const captured=(window as Window & {copyRequests?:unknown[]}).copyRequests??=[]; captured.push(event); }:undefined} onStateUpdate={fixture==='fields'?state=>{ const samples=(window as Window & {fieldSamples?:number[]}).fieldSamples??=[]; samples.push(Math.max(0,...Object.values(state).map(v=>typeof v==='string'?v.length:0))); }:undefined} response={lines.slice(0,step).join('\n')} isStreaming={step<lines.length} mode={mode}/>
 </article>;
}
createRoot(document.getElementById('root')!).render(<Demo/>);
