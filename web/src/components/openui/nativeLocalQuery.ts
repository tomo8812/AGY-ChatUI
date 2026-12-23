import type { ASTNode } from '@openuidev/lang-core';
import { RICH_LIMITS as L } from '../shared-ui/RichExprEvaluator';
import type {NativeCost,NativeCostContext} from './nativeCostTypes';

// A local recording is optional, scoped to this answer and never persisted or sent.
// It keys *both* the exact tool name and arguments, just like the upstream query cache.
interface Entry {tool:string; key:string; result:unknown; ast:ASTNode}
export interface QueryData {entries:readonly Entry[]; provider:Record<string,(args:Record<string,unknown>)=>Promise<unknown>>}
const utf8=new TextEncoder();
const safeKey=(s:string)=>s!=='prototype'&&!(s in Object.prototype);
const toolName=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=L.maxExprLength&&safeKey(v)&&v!=='callTool';
function record(v:unknown):v is Record<string,unknown>{return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function ast(v:unknown,d=0,c={n:0}):ASTNode {
  if(d>L.maxTreeDepth||++c.n>L.maxArrayPoints)throw Error('データの構造が大きすぎます。');
  if(v===null)return {k:'Null'};
  if(typeof v==='boolean')return {k:'Bool',v};
  if(typeof v==='number'&&Number.isFinite(v))return {k:'Num',v};
  if(typeof v==='string'&&v.length<=L.maxExprLength)return {k:'Str',v};
  if(Array.isArray(v))return {k:'Arr',els:v.map(x=>ast(x,d+1,c))};
  if(record(v))return {k:'Obj',entries:Object.keys(v).sort().map(k=>{
    if(!safeKey(k)||k.length>L.maxExprLength)throw Error('データのキーが使用できません。');
    return [k,ast(v[k],d+1,c)];
  })};
  throw Error('データには有限のJSON値を指定してください。');
}
export function readQueryData(source:string,names:readonly string[]):QueryData{
  if(source.length>L.maxJsonBytes||utf8.encode(source).length>L.maxJsonBytes)throw Error('データのサイズ上限を超えています。');
  const value:unknown=JSON.parse(source);
  if(!record(value)||!Array.isArray(value.responses)||Object.keys(value).length!==1)throw Error('responses 配列を含むJSONを選択してください。');
  const entries:Entry[]=[],byName=new Map<string,Map<string,unknown>>(),budget={n:0};
  for(const row of value.responses){
    if(!record(row)||!toolName(row.tool)||!names.includes(row.tool)||!record(row.arguments)||!Object.hasOwn(row,'result')||Object.keys(row).length!==3)throw Error('tool・arguments・result が必要です。');
    const key=JSON.stringify(ast(row.arguments,0,budget)),output=ast(row.result,0,budget);
    const byArgs=byName.get(row.tool)??new Map<string,unknown>();
    if(byArgs.has(key))throw Error('同じツールと引数が重複しています。');
    byArgs.set(key,row.result);byName.set(row.tool,byArgs);
    entries.push({tool:row.tool,key,result:row.result,ast:output});
  }
  const provider:QueryData['provider']=Object.create(null);
  for(const name of new Set(names))provider[name]=async args=>{
    const set=byName.get(name),key=JSON.stringify(ast(args));
    if(!set?.has(key))throw Error('この引数に一致するローカルの応答がありません。');
    return set.get(key);
  };
  return {entries,provider};
}
// For each top-level declaration, account for the real upstream default plus every
// result this answer can receive. The original program, not a rewritten DSL, runs.
export function queryCost(node:Extract<ASTNode,{k:'Comp'}>,ctx:NativeCostContext,data:QueryData|undefined,names:Set<string>):NativeCost{
  const [name,args,defaults,refresh]=node.args;
  if(!name||name.k!=='Str'||!toolName(name.v)||node.args.length>4)return ctx.reject();
  if(args&&args.k!=='Null'&&!ctx.walk(args).fields)return ctx.reject();
  if(refresh){const r=ctx.walk(refresh);if(typeof r.literal!=='number'||r.literal<0||(r.literal>0&&r.literal<1)||r.literal>2147483)return ctx.reject();}
  const result=defaults?ctx.walk(defaults):{kind:'other' as const,chars:4,literal:null};
  names.add(name.v);
  const cases=data?.entries.filter(x=>x.tool===name.v)??[];
  if(!cases.length)return result;
  ctx.charge(cases.length);return ctx.join([result,...cases.map(x=>ctx.walk(x.ast))]);
}

// Register the upstream mutation declaration separately. Run() still has to be
// activated by the user; the optional local provider can only replay a fixed
// result, never grant network, execute code, or write an AGY record.
export function mutationCost(node:Extract<ASTNode,{k:'Comp'}>,ctx:NativeCostContext,data:QueryData|undefined,names:Set<string>):NativeCost{
  const [name,args]=node.args;
  if(!name||name.k!=='Str'||!toolName(name.v)||node.args.length>2)return ctx.reject();
  if(args&&args.k!=='Null'&&!ctx.walk(args).fields)return ctx.reject();
  names.add(name.v);
  const outputs=data?.entries.filter(x=>x.tool===name.v)??[];ctx.charge(1+outputs.length);
  const nil:NativeCost={kind:'other',chars:4,literal:null,missing:true};
  return {kind:'other',chars:128,fields:new Map<string,NativeCost>([
    ['status',{kind:'string',chars:7,domain:['idle','loading','success','error']}],
    ['data',outputs.length?ctx.join([nil,...outputs.map(x=>ctx.walk(x.ast))]):nil],
    ['error',{kind:'string',chars:128,missing:true}],
  ])};
}
