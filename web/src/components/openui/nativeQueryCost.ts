// Transfer functions for the pinned library's data.mjs. The upstream library,
// not this resource accounting module, computes and renders the actual results.
import type {ASTNode} from '@openuidev/lang-core';
import type {NativeCost as Cost,NativeCostContext} from './nativeCostTypes';
import {nativeSequenceCost} from './nativeSequenceCost';
const num:Cost={kind:'number',chars:32};
const bound=(v:Cost)=>v.domain??(typeof v.literal==='number'||typeof v.literal==='string'?[v.literal]:undefined);
function day(v:string|number){
  if(typeof v==='string'){
    const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
    if(m){const t=Date.UTC(+m[1],+m[2]-1,+m[3]);const d=new Date(t);return d.getUTCMonth()===+m[2]-1&&d.getUTCDate()===+m[3]?t/86400000:NaN;}
  }
  const d=new Date(v);return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
}
const arr=(items:readonly Cost[]):Cost=>({kind:'other',items,chars:items.reduce((a,b)=>a+b.chars,0)});
const row=(fields:Map<string,Cost>):Cost=>({kind:'other',fields,chars:[...fields].reduce((s,[k,v])=>s+k.length+v.chars,2)});
export function nativeQueryCost(n:Extract<ASTNode,{k:'Comp'}>,ctx:NativeCostContext):Cost|undefined {
  if(!n.fn||!['GroupBy','Pivot','Bucket','Top','Between','MovingAvg','Change'].includes(n.name))return nativeSequenceCost(n,ctx);
  const a=n.args.map(ctx.walk);
  const spec:Record<string,[number,number]>={GroupBy:[2,4],Pivot:[3,5],Bucket:[3,5],Top:[3,4],Between:[2,4],MovingAvg:[3,3],Change:[2,2]};
  if(a.length<spec[n.name][0]||a.length>spec[n.name][1])return ctx.reject();
  if(n.name==='Change'){
    if(a.some(v=>v.kind!=='number'))return ctx.reject();return {...num,missing:true};
  }
  const rows=a[0].items;if(!rows)return ctx.reject();const size=rows.length;
  const path=(idx:number)=>{const k=a[idx]?.literal;if(typeof k!=='string'||k.split('.').some(p=>p in Object.prototype||p==='prototype'))return ctx.reject();return k;};
  const getter=(item:Cost,p:string):Cost=>{if(!p)return item;for(const k of p.split('.')){const child=item.fields?.get(k);if(!child)return ctx.reject();item=child;}return item;};
  const field=path(1);
  ctx.charge(1+size*(field.length+2));const vals=rows.map(x=>getter(x,field));
  const enumArg=(i:number,choices:string[])=>{if(a[i]&&!choices.includes(String(a[i].literal)))ctx.reject();};
  if(n.name==='Between'){
    if([...vals,...a.slice(2)].some(v=>v.kind==='other'&&v.literal!==null))return ctx.reject();
    ctx.charge(1+vals.reduce((s,v)=>s+v.chars+2,0)+size*a.slice(2).reduce((s,v)=>s+v.chars,0));return arr(rows);
  }
  if(n.name==='Top'){
    enumArg(3,['asc','desc']);if(a[2].kind!=='number'||vals.some(v=>v.kind==='other'))return ctx.reject();
    const max=Math.max(0,Math.min(size,Math.trunc(a[2].max??size)));
    ctx.charge(1+size*size+vals.reduce((s,v)=>s+v.chars,0));return arr(max?Array<Cost>(max).fill(ctx.join(rows)):[]);
  }
  if(n.name==='MovingAvg'){
    if(a[2].kind!=='number'||(a[2].min??0)<1||vals.some(v=>v.kind==='other'))return ctx.reject();
    const window=Math.min(size,Math.max(1,Math.trunc(a[2].max??size)));
    ctx.charge(1+size*(window+1)+rows.reduce((s,v)=>s+(v.fields?.size??0),0));
    return arr(rows.map(v=>field?row(new Map([...(v.fields??[]),[field,num]])):num));
  }
  const valIndex=n.name==='GroupBy'?2:3;
  if(a[valIndex]){const p=path(valIndex);ctx.charge(1+size*(1+p.length));for(const v of rows){const cell=getter(v,p);if(cell.kind==='other'&&cell.literal!==null)return ctx.reject();ctx.charge(1+cell.chars);}}
  enumArg(valIndex+1,['sum','avg','count','min','max']);
  if(n.name==='Bucket'){
    enumArg(2,['day','week','month']);const unit=a[2].literal;let lo=Infinity,hi=-Infinity;
    for(const v of vals){
      const values=bound(v);if(!values)return ctx.reject();ctx.charge(values.length);
      for(const x of values){const t=day(x);if(Number.isFinite(t)){lo=Math.min(lo,t);hi=Math.max(hi,t);}}
    }
    if(hi<lo)return arr([]);
    // Inclusive UTC days; week alignment can cross an extra period. Use exact
    // UTC calendar month numbers rather than assuming months have 30 days.
    const month=(d:number)=>{const x=new Date(d*86400000);return x.getUTCFullYear()*12+x.getUTCMonth();};
    const monday=(d:number)=>d-((new Date(d*86400000).getUTCDay()+6)%7);
    const periods=unit==='day'?hi-lo+1:unit==='week'?(monday(hi)-monday(lo))/7+1:month(hi)-month(lo)+1;
    if(!Number.isSafeInteger(periods)||periods<1||periods>10_000)return ctx.limit();
    ctx.charge(1+size*(size+3)+periods*8);
    return arr(Array<Cost>(periods).fill(row(new Map([['key',{kind:'string',chars:10}],['value',num]]))));
  }
  if(vals.some(v=>v.kind!=='string'&&v.kind!=='number'))return ctx.reject();
  if(!size)return arr([]);
  const key=ctx.join(vals);
  if(n.name==='GroupBy'){
    ctx.charge(1+size*8+vals.reduce((s,v)=>s+v.chars,0));
    return arr(Array<Cost>(size).fill(row(new Map([['key',key],['value',num]]))));
  }
  const col=path(2),cols=new Set<string>();for(const r of rows){
    const c=bound(getter(r,col));if(!c)return ctx.reject();ctx.charge(1+c.length+col.length);
    for(const value of c){const k=String(value);if(k in Object.prototype||k==='prototype')return ctx.reject();cols.add(k);}
  }
  ctx.charge(1+size*(cols.size+8));const fields=new Map<string,Cost>([['key',key]]);
  for(const c of cols)fields.set(c,c==='key'?ctx.join([key,num]):num);
  return arr(Array<Cost>(size).fill(row(fields)));
}
