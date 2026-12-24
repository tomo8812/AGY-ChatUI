// Only Card geometry and paint. Children retain their own renderers and handlers.
import {badgeColor} from './badge-style.mjs';
const token=/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(px|rem|%)$/i;
function length(v,scale,spacing){
 if(typeof v==='number')return Number.isFinite(v*scale)?(spacing?Math.max(0,v*scale):v*scale)+'px':undefined;
 if(typeof v!=='string')return;
 const m=token.exec(v.trim()); if(!m||!Number.isFinite(+m[1]))return;
 return (spacing?Math.max(0,+m[1]):+m[1])+m[2].toLowerCase();
}
function space(v,max){
 const parts=Array.isArray(v)?v:typeof v==='string'?v.trim().split(/\s+/):[v];
 if(parts.length<1||parts.length>max)return;
 const ns=parts.map(p=>length(p,4,true));if(ns.every(x=>x!==undefined))return ns.join(' ');
}
const sizes={sm:'360px',md:'440px',lg:'560px',full:'100vw'};
const justifies={start:'flex-start',center:'center',end:'flex-end',between:'space-between',around:'space-around',evenly:'space-evenly'};
function paint(bg,soft){
 if(bg==null)return soft?'var(--cw-soft)':'var(--cw-surface)';
 if(bg==='surface')return 'var(--cw-canvas)';
 if(bg==='surface-secondary')return 'var(--cw-secondary)';
 if(bg==='info'||bg==='blue')return 'color-mix(in srgb,#0285ff 13%,transparent)';
 if(bg==='red')return 'color-mix(in srgb,#fa423e 16%,transparent)';
 if(bg==='pink')return 'color-mix(in oklab,#ff66ad 16%,transparent)';
 const [kind,literal]=badgeColor(bg);return kind==='direct'?literal:kind==='named'?('var(--bw-name-'+literal+', '+literal+')'):'transparent';
}
export function cardPresentation({padding,gap,variant,options:o}={}){
 if(o===null||typeof o!=='object'||Array.isArray(o))o={};
 const soft=variant==='soft',explicitGap=space(gap,2),theme=['light','dark'].includes(o.theme)?o.theme:undefined;
 const preferred=Object.hasOwn(sizes,o.size)?sizes[o.size]:'100%';
 const dimension=x=>x==='auto'?'auto':length(x,1,false);
 const w=dimension(o.width), h=dimension(o.height);
 return {soft,shadow:o.shadow===true,auto:explicitGap===undefined&&o.disableAutoSpacing!==true,theme,
 style:{width:w&&!(parseFloat(w)<0)?w:preferred,height:h&&!(parseFloat(h)<0)?h:undefined,flexShrink:o.height!=null?0:undefined,
 justifyContent:Object.hasOwn(justifies,o.justify)?justifies[o.justify]:undefined,
 padding:space(padding,4)??(soft?'12px':'16px'),gap:explicitGap,backgroundColor:paint(o.background,soft)}};
}
