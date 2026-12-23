export const badgeSizes=Object.freeze({sm:{height:20,font:12,gutter:5,radius:2,icon:12},md:{height:22,font:14,gutter:6,radius:2,icon:16},lg:{height:24,font:14,gutter:8,radius:4,icon:16}});
const weights={normal:400,medium:500,semibold:600,bold:700};
export const semanticNames=new Set(['secondary','success','warning','danger','info','discovery']);
const named=new Set(['red','orange','yellow','green','blue','purple','pink','gray','black','white','transparent']);
const decimal='[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?';
const dimension=new RegExp('^('+decimal+')(px|pt|rem|%)?$','i');
function length(x,scale){
  if(typeof x==='number')return Number.isFinite(x*scale)?String(x*scale)+'px':undefined;
  if(typeof x!=='string')return;
  const m=dimension.exec(x.trim());
  if(m&&Number.isFinite(+m[1])&&(m[2]||+m[1]===0))return m[2]?.toLowerCase()==='rem'?(Number.isFinite(+m[1]*16)?String(+m[1]*16)+'px':undefined):m[1]+(m[2]||'px');
}
export function cssInsets(x){
  if(x==null)return;
  const parts=Array.isArray(x)?x:typeof x==='string'?x.trim().split(/\s+/):[x];
  if(!parts.length||parts.length>4)return;
  const v=parts.map(p=>length(p,4));if(v.some(p=>p===undefined))return;
  const [t,r=t,b=t,l=r]=v;return {paddingBlock:t===b?t:t+' '+b,paddingInline:l===r?l:l+' '+r,height:'auto'};
}
export const cssMaxWidth=v=>length(v,1);
const cssNames=new Set('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'.split(' '));
export function badgeColor(v,supports=s=>globalThis.CSS?.supports('color',s)){
  if(typeof v!=='string')return ['semantic','secondary']; const c=v.trim();
  if(c==='neutral'||semanticNames.has(c))return ['semantic',c==='neutral'?'secondary':c];
  if(named.has(c))return ['named',c];
  if(/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(c))return ['direct',c];
  const literal=/^(?:rgba?|hsla?)\(\s*[\d+.%/e,\sadegturn-]+\)$/i.test(c);
  const word=cssNames.has(c.toLowerCase());
  const finiteLiteral=!literal||(c.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)||[]).every(n=>Number.isFinite(+n));
  if((literal&&finiteLiteral||word)&&supports(c))return ['direct',c];return ['semantic','secondary'];
}
const fallback=(v,values,d)=>typeof v==='string'&&Object.hasOwn(values,v)?v:d;
export function normalizeBadge(o={}){
  const size=fallback(o.size,badgeSizes,'sm'),variant=['solid','outline'].includes(o.variant)?o.variant:'soft',pill=typeof o.pill==='boolean'?o.pill:true,weight=weights[fallback(o.weight,weights,'medium')];
  const rawText=typeof o.text==='string'?o.text:Number.isFinite(o.text)?String(o.text):'';
  const color=badgeColor(o.color,o.supports), invalid={};const bad=(key,ok)=>{if(o[key]!=null&&!ok)invalid[key]='unsupported value or type';};
  bad('text',typeof o.text==='string'||Number.isFinite(o.text));bad('size',Object.hasOwn(badgeSizes,typeof o.size==='string'?o.size:''));bad('variant',['soft','solid','outline'].includes(o.variant));bad('pill',typeof o.pill==='boolean');bad('weight',typeof o.weight==='string'&&Object.hasOwn(weights,o.weight));bad('padding',!!cssInsets(o.padding));bad('maxWidth',cssMaxWidth(o.maxWidth)!==undefined);
  bad('color',color[1]!=='secondary'||o.color==='neutral'||o.color==='secondary');bad('id',typeof o.id==='string');bad('label',typeof o.label==='string');bad('onHover',typeof o.onHover==='function');
  return {rawText,size,variant,pill,weight,color,padding:o.padding,maxWidth:o.maxWidth,id:typeof o.id==='string'?o.id:undefined,label:typeof o.label==='string'?o.label:undefined,onHover:typeof o.onHover==='function'?o.onHover:undefined,invalid};
}
export function badgePaint(n){const [kind,name]=n.color;const tone=kind==='semantic'?name:'secondary';const v=n.variant;const token=k=>'var(--bw-'+tone+'-'+k+')';return {backgroundColor:kind==='direct'?name:kind==='named'?'var(--bw-name-'+name+')':v==='outline'?'transparent':token(v+'-bg'),color:token(v+'-ink'),boxShadow:v==='outline'?'inset 0 0 0 1px '+token('outline-border'):undefined};}
