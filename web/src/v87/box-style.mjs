// Box inputs are geometry/paint, never an arbitrary style object.
const dimPattern=/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(px|%|em|rem|vh|vw|pt)?$/i;
function length(v,scale=1){
 if(typeof v==='number')return Number.isFinite(v*scale)?v*scale+'px':undefined;
 if(typeof v!=='string')return;const m=dimPattern.exec(v.trim());
 if(m&&Number.isFinite(+m[1]))return +m[1]+(m[2]?.toLowerCase()||'px');
}
const positive=v=>v!==undefined&&parseFloat(v)>=0?v:undefined;
const dimension=v=>v==='auto'?'auto':positive(length(v));
function space(v,n){
 const arr=Array.isArray(v)?v:typeof v==='string'?v.trim().split(/\s+/):[v];
 if(!arr.length||arr.length>n)return;
 const xs=arr.map(x=>positive(length(x,4)));return xs.every(x=>x!==undefined)?xs.join(' '):undefined;
}
const radii={none:'0px',xs:'4px',sm:'6px',md:'8px',lg:'12px',xl:'16px',full:'9999px'};
const align={start:'flex-start',end:'flex-end',center:'center',stretch:'stretch',baseline:'baseline'};
const justify={start:'flex-start',end:'flex-end',center:'center',between:'space-between',around:'space-around',evenly:'space-evenly'};
const paint={surface:'var(--bx-surface)',secondary:'transparent',info:'color-mix(in srgb,#0285ff 13%,transparent)',pink:'color-mix(in oklab,#ff66ad 16%,transparent)'};
function ratio(v){if(typeof v==='number')return Number.isFinite(v)&&v>0?String(v):undefined;
 if(typeof v!=='string')return;const parts=v.trim().split(/\s*\/\s*/);return parts.length<=2&&parts.every(x=>/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(x)&&Number.isFinite(+x)&&+x>0)?parts.map(Number).join(' / '):undefined;}
function borderValue(v){
 if(v===true)return '1px solid var(--cw-border)';
 // CSS border shorthand is intentional: a color or width alone has no visible stroke.
 if(typeof v==='string' && (typeof CSS==='undefined'||CSS.supports('border',v)) && /^[\w#.,()%\s-]+$/.test(v)&&!/[();]/.test(v.replace(/rgba?\([\d%.\s,]+\)/ig,''))&&!/url|var\s*\(/i.test(v))return v;
}
export function boxPresentation({direction,gap,padding,background,radius,border,width,height,flex,align:a,justify:j,wrap,options={},legacyColor}={}){
 const o=options&&typeof options==='object'?options:{},row=direction==='row',g=space(gap,2),ap=ratio(o.aspectRatio);
 return {row,auto:gap==null,hasWidth:width!=null,scroll:o.scrollable===true,clip:o.clip===true,style:{
 display:'flex',flexDirection:row?'row':'column',flexWrap:wrap===true?'wrap':wrap===false?'nowrap':['nowrap','wrap','wrap-reverse'].includes(wrap)?wrap:undefined,
 gap:g,padding:space(padding,4),alignItems:Object.hasOwn(align,a)?align[a]:row?'center':undefined,justifyContent:Object.hasOwn(justify,j)?justify[j]:undefined,
 width:dimension(width),height:dimension(height),minWidth:dimension(o.minWidth),maxWidth:dimension(o.maxWidth),minHeight:dimension(o.minHeight),maxHeight:dimension(o.maxHeight),aspectRatio:ap,
 flex:typeof flex==='number'&&Number.isFinite(flex)?Math.max(0,flex)+' 1 0%':undefined,flexShrink:flex==null&&height!=null?0:undefined,
 backgroundColor:Object.hasOwn(paint,background)?paint[background]:legacyColor,
 border:borderValue(border),borderRadius:Object.hasOwn(radii,radius)?radii[radius]:positive(length(radius)),overflow:o.clip===true?'hidden':o.scrollable===true?'auto':undefined}};
}
