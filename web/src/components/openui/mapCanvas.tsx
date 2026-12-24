import {useId,useMemo,useRef,useState,type PointerEvent,type ReactNode} from 'react';
import {worldLand} from './worldLand';
import type {Place} from './upstream-map/map';
import {SvgMapCredits, useSvgMapFrame} from '../../v87/answers.jsx';
type View={x:number;y:number;s:number};
export type SvgMapCamera = { scale: number; maxScale: number; zoom: (factor: number) => void; fit: () => void };
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
const wrap=(v:number)=>((v+180)%360+360)%360-180;

function fit(places:Pick<Place, "lat" | "lng">[], frame:{fitWidth:number;fitHeight:number}):View{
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
    s:clamp(Math.min(frame.fitWidth/Math.max(span,.004),frame.fitHeight/Math.max(north-south,.004)),1,65536)};
}
export function MapCanvas({places,selected,onSelect,route,height,streaming,expanded,renderControls}:{places:Place[];selected:string|null;onSelect:(label:string)=>void;route:boolean | [number,number][];height:number;streaming:boolean;expanded:boolean;renderControls:(camera:SvgMapCamera)=>ReactNode}){
  const [viewport,frame]=useSvgMapFrame(expanded);
  const routePoints = useMemo(() => Array.isArray(route) ? route.map(([lat,lng])=>({lat,lng})) : places, [route, places]);
  const initial=useMemo(() => fit(Array.isArray(route) ? [...places,...routePoints] : places, frame), [places, routePoints, route, frame]);
  const maxScale=Math.max(65536, initial.s*16);
  const [manual,setManual]=useState<View|null>(null);
  const cam=manual??initial,landId=useId();
  const suppressClick=useRef(false);
  const drag=useRef<{id:number;x:number;y:number;cam:View;scale:number;moved:boolean}|null>(null);
  const move=(dx:number,dy:number)=>setManual({...cam,x:wrap(cam.x+dx/cam.s),y:clamp(cam.y+dy/cam.s,-90,90)});
  const zoom=(factor:number)=>setManual({...cam,s:clamp(cam.s*factor,1,maxScale)});
  const points=places.map(p=>({p,x:frame.x+wrap(p.lng-cam.x)*cam.s,y:frame.y+(-p.lat-cam.y)*cam.s}));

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
  const routePath=useMemo(()=>{
    if(!route)return '';
    const pieces:string[]=[];
    let previous:{lng:number;x:number;y:number}|undefined;
    for(const p of routePoints){
      const x=frame.x+wrap(p.lng-cam.x)*cam.s,y=frame.y+(-p.lat-cam.y)*cam.s;
      if(previous){
        const lastX=previous.x+wrap(p.lng-previous.lng)*cam.s;
        const shift=x-lastX;
        pieces.push(`M${previous.x} ${previous.y}L${lastX} ${y}`);
        if(Math.abs(shift)>.01)pieces.push(`M${previous.x+shift} ${previous.y}L${lastX+shift} ${y}`);
      }
      previous={lng:p.lng,x,y};
    }
    return pieces.join('');
  },[route,routePoints,cam.x,cam.y,cam.s,frame.x,frame.y]);
  return <>
    <svg ref={viewport} className="agy-openui-map-canvas" role="group" tabIndex={0} aria-label="オフライン地図。矢印キーで移動、プラス・マイナスで拡大縮小" viewBox={`0 0 ${frame.width} ${frame.height}`}
      style={{height:clamp(height,160,560)}} onPointerDown={start} onPointerMove={pan}
      onPointerUp={e=>{if(drag.current?.id===e.pointerId)drag.current=null;}}
      onPointerCancel={()=>{drag.current=null;}}
      onKeyDown={e=>{
        if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','=','-','Home'].includes(e.key))e.preventDefault();else return;
        if(e.key==='Home')setManual(null);else if(e.key==='+'||e.key==='=')zoom(2);else if(e.key==='-')zoom(.5);
        else move(e.key==='ArrowLeft'?-45:e.key==='ArrowRight'?45:0,e.key==='ArrowUp'?-30:e.key==='ArrowDown'?30:0);
      }}>
      <defs><path id={landId} d={worldLand}/></defs>
      <g transform={'translate('+frame.x+' '+frame.y+') scale('+cam.s+') translate('+(-cam.x)+' '+(-cam.y)+')'} className="agy-openui-map-land">
        {[-360,0,360].map(x=><use key={x} href={'#'+landId} x={x}/>)}
      </g>
      {routePath && <path d={routePath} fill="none" stroke="currentColor" strokeDasharray={Array.isArray(route) ? undefined : "4 3"}/>}
      {points.map(({p,x,y})=><g key={p.key} transform={'translate('+x+' '+y+')'} role="button" tabIndex={streaming ? -1 : 0} aria-label={p.label} aria-pressed={selected===p.label} aria-disabled={streaming}
        onKeyDown={e=>{if(!streaming&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onSelect(p.label);}}}
        onClick={()=>{if(!streaming&&!suppressClick.current)onSelect(p.label);}}>
        <title>{p.label}</title><circle r={22} style={{fill:"transparent",stroke:"none"}}/><circle r={selected===p.label?13:10} className={selected===p.label?'is-selected':''}/>
        <text textAnchor="middle" dy=".35em">{p.icon ?? p.order+1}</text>
        <text className="agy-map-pin-name" textAnchor={x>frame.x?'end':'start'} x={x>frame.x?-16:16} dy=".35em">{p.label}</text></g>)}
    </svg>
    {renderControls({scale:cam.s,maxScale,zoom,fit:()=>setManual(null)})}
    <SvgMapCredits walked={Array.isArray(route)} />
  </>;
}
