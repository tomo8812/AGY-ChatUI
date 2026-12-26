import {useLayoutEffect, useRef, useState} from "react";

// The SVG's map coordinates must not double as its CSS pixels: on a large
// display the fixed 360x184 viewBox used to magnify text and pins 4–5 times.
import {fallback,measuredFrame} from "./map-frame.mjs";
const top=".oi-map-open,.oi-map-controls:not(.oi-map-rail),.oi-route-inline,.oi-route-expanded,.iui-map-open-filter,.oi-map-extras";
const bottom=".iui-map-results,.map-chat-composer-slot,.oi-map-inline-zoom,.oi-svg-credits,.maplibregl-ctrl-attrib";
function visible(root,selector){
  return [...root.querySelectorAll(selector)].map(n=>n.getBoundingClientRect()).filter(r=>r.width&&r.height);
}
export function mapFitPadding(root,defaults){
  if(!root)return defaults;
  const rect=root.getBoundingClientRect();
  if(rect.width<2||rect.height<2)return defaults;
  const f=measuredFrame(rect,visible(root,top),visible(root,bottom),root.classList.contains("is-expanded")?visible(root,".oi-map-rail")[0]:null);
  const gutter=Math.min(72,rect.width*.22);
  return {left:Math.max(gutter,f.x-f.fitWidth/2),right:gutter,
    top:Math.max(0,f.y-f.fitHeight/2),bottom:Math.max(0,f.height-f.y-f.fitHeight/2)};
}
export function useSvgMapFrame(expanded){
  const svg=useRef(null),[frame,setFrame]=useState(fallback);
  useLayoutEffect(()=>{
    const el=svg.current, root=el?.closest(".iui-map");
    if(!root) return;
    const update=()=>{
      const next=measuredFrame(el.getBoundingClientRect(),visible(root,top),visible(root,bottom),expanded?visible(root,".oi-map-rail")[0]:null);
      setFrame(old=>Object.keys(next).every(k=>old[k]===next[k])?old:next);
    };
    const sizes=new ResizeObserver(update);
    const watch=()=>{ sizes.disconnect();sizes.observe(el);root.querySelectorAll(top+","+bottom+",.oi-map-rail").forEach(n=>sizes.observe(n));update();};
    const children=new MutationObserver(watch);
    children.observe(root,{childList:true}); watch();
    return ()=>{children.disconnect();sizes.disconnect();};
  },[expanded]);
  return [svg,frame];
}
