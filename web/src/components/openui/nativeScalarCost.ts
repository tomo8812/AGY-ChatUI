// Cost transfer for the fixed @openuidev/lang-core@1.1.1 builtins and
// intelligent-ui-library@0.0.1 functions/{numbers,text,dates,colors}. No eval,
// new RegExp from model text, formatter/provider calls, or user-defined names.
import type { ASTNode } from '@openuidev/lang-core';
import { RICH_LIMITS as L } from '../shared-ui/RichExprEvaluator';
import type {NativeCost,NativeCostContext} from './nativeCostTypes';
const lib:Readonly<Record<string,readonly [number,number,string]>>=Object.freeze({
  Pow:[2,2,'nn'],Sqrt:[1,1,'n'],Clamp:[3,3,'nnn'],Percent:[2,2,'nn'],
  Lerp:[3,3,'nnn'],Payment:[3,3,'nnn'],Convert:[3,3,'nss'],Random:[2,3,'nnb'],
  Format:[1,4,'nsns'],Plural:[2,3,'nss'],Pad:[2,3,'dns'],Trim:[1,1,'s'],
  Upper:[1,1,'s'],Lower:[1,1,'s'],Capitalize:[1,1,'s'],Replace:[3,3,'sss'],Duration:[1,2,'ns'],
  MixColor:[3,3,'ssn'],Now:[0,0,''],Today:[0,0,''],FormatDate:[1,2,'ds'],
  AddDays:[2,2,'dn'],AddMonths:[2,2,'dn'],DaysBetween:[2,2,'dd'],MonthsBetween:[2,2,'dd'],StartOf:[2,2,'ds'],
  Default:[2,2,'aa'],
});
const core:Readonly<Record<string,readonly [number,number,string]>>=Object.freeze({
  Round:[1,2,'nn'],Floor:[1,1,'n'],Ceil:[1,1,'n'],Abs:[1,1,'n'],
});
export function nativeScalarCost(node:Extract<ASTNode,{k:'Comp'}>,ctx:NativeCostContext):NativeCost|undefined {
  const table=node.fn?lib:core;
  if(!Object.hasOwn(table,node.name))return undefined;
  const [required,total,types]=table[node.name];
  if(node.args.length<required||node.args.length>total)ctx.reject();
  const args=node.args.map(arg=>ctx.walk(arg));
  let inputChars=0;
  for(const [i,a] of args.entries()){
    if(!Number.isSafeInteger(a.chars)||a.chars<0||a.chars>L.maxExprLength)ctx.limit();
    const t=types[i];
    const ok=t==='n'?a.kind==='number':t==='s'?a.kind==='string':t==='b'?a.kind==='boolean':t==='d'?a.kind==='string'||a.kind==='number':
      (a.kind!=='other'||a.literal===null);
    if(!ok)ctx.reject();
    if(a.kind==='string')inputChars+=a.chars;
  }
  ctx.charge(1+inputChars); // numeric/boolean arguments do not scan a display string
  const num=():NativeCost=>({kind:'number',chars:32});
  const str=(size:number):NativeCost=>{
    if(!Number.isSafeInteger(size)||size<0||size>L.maxExprLength)ctx.limit();
    ctx.charge(size,size);return {kind:'string',chars:size};
  };
  const [a,b,c]=args;
  switch(node.name){
    case 'Clamp': {
      // Include zero for a failed evaluation (null in a numeric context).
      if(typeof b.literal==='number'&&Number.isFinite(b.literal)&&typeof c.literal==='number'&&Number.isFinite(c.literal)){
        return {...num(),min:Math.min(0,b.literal,c.literal),max:Math.max(0,b.literal,c.literal)};
      }
      // Do not infer a finite extent from only one side or reverse the bounds.
      return num();
    }
    case 'Format': {
      // en-US, at most ten fraction digits, at most one grouping separator
      // per three integral digits. Reserve a full extra integral digit for
      // rounding (or a power-of-ten boundary) and 24 for sign, currency,
      // compact/unit affixes and decimal point. Finite doubles without a
      // proven smaller interval use the original universal 512-unit bound.
      const min=a.min??a.literal, max=a.max??a.literal;
      if(typeof min!=='number'||typeof max!=='number'||!Number.isFinite(min)||!Number.isFinite(max)||min>max)return str(512);
      const magnitude=Math.max(Math.abs(min),Math.abs(max));
      const digits=magnitude<1?2:Math.max(2,Math.floor(Math.log10(magnitude))+2);
      return str(digits+Math.floor((digits-1)/3)+10+24);
    }
    case 'Plural': return str(514+Math.max(b.chars,c?.chars??0));
    case 'Pad':{
      // Upstream clamps requested length to 1000 even for reactive parameters.
      const max=typeof b.literal==='number'?Math.max(0,Math.min(1000,Math.trunc(b.literal))):1000;
      return str(Math.max(a.chars,max));
    }
    case 'Trim':return str(a.chars);
    case 'Upper':case 'Lower':case 'Capitalize':{
      const convert=(value:string)=>node.name==='Upper'?value.toUpperCase():node.name==='Lower'?value.toLowerCase():
        value.replace(/(^|[\s\-(/"])(\p{L})/gu,(_,before:string,letter:string)=>before+letter.toUpperCase());
      if(typeof a.literal==='string'){const out=convert(a.literal);return {...str(out.length),literal:out};}
      if(a.domain?.every(v=>typeof v==='string')){
        const domain=(a.domain as string[]).map(v=>{ctx.charge(v.length);return convert(v);});
        return {...str(Math.max(a.missing?4:0,...domain.map(v=>v.length))),domain,missing:a.missing};
      }
      // Unicode's default full, non-locale-specific case mappings expand a
      // code point to at most three UTF-16 units per original unit. Exact
      // reactive values take the branch above, including longer strings.
      if(a.chars>Math.floor(L.maxExprLength/3))return ctx.reject();
      return str(a.chars*3);
    }
    case 'Replace':{
      if(b.literal==='')return str(a.chars); // pinned implementation explicitly returns text
      const minNeedle=typeof b.literal==='string'?Math.max(1,b.literal.length):1;
      const hits=Math.floor(a.chars/minNeedle);
      ctx.charge(a.chars*(1+b.chars)+hits);
      return str(a.chars+hits*Math.max(0,c.chars-minNeedle));
    }
    case 'Default':return ctx.join(args);
    case 'Duration':case 'FormatDate':return str(128); // fixed en-US fields / three clock parts. Not user-specified locales or templates.
    case 'Now':return str(27);
    case 'Today':case 'AddDays':case 'AddMonths':case 'StartOf':return str(10); // upstream isoDay().slice(0,10).
    case 'MixColor':return str(typeof c.literal==='number'&&Number.isFinite(c.literal)?7:10); // dynamic NaN could stringify each channel as 'NaN'
    default:return num();
  }
}
