import {useId,useRef,useState,type PointerEvent} from 'react';
import {Button} from 'konsta/react';
import {worldLand} from './worldLand';
import type {Place} from './upstream-map/map';
import {useIntelligentUiMobile} from './mobile/IntelligentUiMobile';
type View={x:number;y:number;s:number};
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
const wrap=(v:number)=>((v+180)%360+360)%360-180;

function fit(places:Place[]):View{
  if(!places.length)return {x:0,y:0,s:1};
  const longs=places.map(p=>p.lng).sort((a,b)=>a-b);
  let start=longs[0]!,gap=-1;
  for(let i=0;i<longs.length;i++){
    const next=longs[(i+1)%longs.length]!+(i+1===longs.length?360:0);
    if(next-longs[i]!>gap){gap=next-longs[i]!;start=next;}
  }
  const span=360-gap;
  let south=90,north=-90;for(const p of places){south=Math.min(south,p.lat);north=Math.max(north,p.lat);}
  return {x:wrap(start+span/2),y:-(north+south)/2,
    s:clamp(Math.min(306/Math.max(span,.25),142/Math.max(north-south,.25)),1,65536)};
}
export function MapCanvas({places,selected,onSelect,route,height,streaming}:{places:Place[];selected:string|null;onSelect:(label:string)=>void;route:boolean;height:number;streaming:boolean}){
  const mobile=useIntelligentUiMobile();
  const MapButton=mobile?Button:'button';
  const initial=fit(places);
  const [manual,setManual]=useState<View|null>(null);
  const cam=manual??initial,landId=useId();
  const suppressClick=useRef(false);
  const drag=useRef<{id:number;x:number;y:number;cam:View;scale:number;moved:boolean}|null>(null);
  const move=(dx:number,dy:number)=>setManual({...cam,x:wrap(cam.x+dx/cam.s),y:clamp(cam.y+dy/cam.s,-90,90)});
  const zoom=(factor:number)=>setManual({...cam,s:clamp(cam.s*factor,1,65536)});
  const points=places.map(p=>({p,x:180+wrap(p.lng-cam.x)*cam.s,y:92+(-p.lat-cam.y)*cam.s}));
  function start(e:PointerEvent<SVGSVGElement>){
    const scale=e.currentTarget.getScreenCTM()?.a;
    if(!e.isPrimary||e.button!==0||!scale)return;
    suppressClick.current=false;
    drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,cam,scale,moved:false};
  }
  function pan(e:PointerEvent<SVGSVGElement>){
    const d=drag.current;if(!d||e.pointerId!==d.id)return;
    const dx=e.clientX-d.x,dy=e.clientY-d.y;
    if(!d.moved&&Math.hypot(dx,dy)<4)return;
    d.moved=true;suppressClick.current=true;e.currentTarget.setPointerCapture(e.pointerId);
    setManual({...d.cam,x:wrap(d.cam.x-dx/d.scale/d.cam.s),y:clamp(d.cam.y-dy/d.scale/d.cam.s,-90,90)});
  }
  // Each route segment takes the short longitude arc. Repeat at the edges so
  // panning across the antimeridian cannot draw a line across the entire world.
  const routeLines=route?points.slice(1).map(({p,x,y},i)=>{
    const prev=points[i]!,lastX=prev.x+wrap(p.lng-prev.p.lng)*cam.s;
    return {x:prev.x,y:prev.y,lastX,endY:y,shift:x-lastX};
  }):[];
  return <>
    <svg className="agy-openui-map-canvas" role="img" tabIndex={0} aria-label="オフライン地図。矢印キーで移動、プラス・マイナスで拡大縮小" viewBox="0 0 360 184"
      style={{height:clamp(height,160,560)}} onPointerDown={start} onPointerMove={pan}
      onPointerUp={e=>{if(drag.current?.id===e.pointerId)drag.current=null;}}
      onPointerCancel={()=>{drag.current=null;}}
      onKeyDown={e=>{
        if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','=','-','Home'].includes(e.key))e.preventDefault();else return;
        if(e.key==='Home')setManual(null);else if(e.key==='+'||e.key==='=')zoom(2);else if(e.key==='-')zoom(.5);
        else move(e.key==='ArrowLeft'?-45:e.key==='ArrowRight'?45:0,e.key==='ArrowUp'?-30:e.key==='ArrowDown'?30:0);
      }}>
      <defs><path id={landId} d={worldLand}/></defs>
      <g transform={'translate(180 92) scale('+cam.s+') translate('+(-cam.x)+' '+(-cam.y)+')'} className="agy-openui-map-land">
        {[-360,0,360].map(x=><use key={x} href={'#'+landId} x={x}/>)}
      </g>
      {routeLines.map((v,i)=><g key={i}>{(Math.abs(v.shift)>.01?[0,v.shift]:[0]).map(dx=>
        <polyline key={dx} points={(v.x+dx)+','+v.y+' '+(v.lastX+dx)+','+v.endY} fill="none" stroke="currentColor" strokeDasharray="4 3"/>)}</g>)}
      {points.map(({p,x,y})=><g key={p.key} transform={'translate('+x+' '+y+')'} onClick={()=>{if(!streaming&&!suppressClick.current)onSelect(p.label);}}>
        <title>{p.label}</title><circle r={selected===p.label?13:10} className={selected===p.label?'is-selected':''}/>
        <text textAnchor="middle" dy=".35em">{p.order+1}</text></g>)}
    </svg>
    <div className="agy-openui-map-tools" role="group" aria-label="地図の表示">
      <MapButton type="button" aria-label="地図を拡大" disabled={cam.s>=65536} onClick={()=>zoom(2)}>＋</MapButton>
      <MapButton type="button" aria-label="地図を縮小" disabled={cam.s<=1} onClick={()=>zoom(.5)}>−</MapButton>
      <MapButton type="button" onClick={()=>setManual(null)}>全地点を表示</MapButton>
    </div><small>地図: Natural Earth 1:110m · 道路情報なし</small>
  </>;
}
