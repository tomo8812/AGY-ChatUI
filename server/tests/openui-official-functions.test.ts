// Exercise the package's actual function inventory, rather than inferring
// coverage from a gallery or counting source identifiers.
import {createRequire} from 'node:module';
import {describe,expect,it} from 'vitest';
import {nativeProgramBudget} from '../../web/src/components/openui/nativeProgramBudget';
const req=createRequire(new URL('../../web/package.json',import.meta.url));
const core=req('@openuidev/lang-core');
import {library} from '../../web/vendor/openui-intelligent-ui/src/index';
const schema=library.toJSONSchema();
const functions=Object.fromEntries(Object.entries(schema.functions).map(([name,s])=>[name,{...(s as object),fn:library.functions[name].fn}]));
const rows=[{k:'a',n:2,d:'2025-03-04'},{k:'b',n:6,d:'2025-03-05'}];
const arg:Record<string,unknown[]>={Append:[[1],2],Prepend:[[1],2],Concat:[[1],[2]],Remove:[rows,'k','a'],RemoveAt:[[1,2],0],Update:[rows,'k','a','n',6],Toggle:[[1,2],2],Includes:[[1,2],2],Find:[rows,'k','a'],IndexOf:[[1,2],2],Take:[[1,2],1],Slice:[[1,2],1],Unique:[[1,1,2]],Reverse:[[1,2]],Range:[0,4],Pick:[[1]],Shuffle:[[1]],Flatten:[[[1],[2]]],Chunk:[[1,2],1],Pow:[2,4],Sqrt:[16],Random:[1,1],Clamp:[9,0,2],Percent:[1,4],Lerp:[2,4,.5],Allocate:[10,[3,2]],Payment:[300,0,3],Convert:[1,'km','m'],Format:[42],Join:[['a','b'],'/'],Plural:[2,'point'],Pad:['7',3],Upper:['Straße'],Lower:['Hello'],Trim:['  y '],Capitalize:['a b'],Split:['a, b'],Replace:['abab','ab','x'],Duration:[60],Default:[null,42],MixColor:['#000','#fff',.5],Now:[],Today:[],FormatDate:['2025-03-04','short'],AddDays:['2025-03-04',2],AddMonths:['2025-03-04',1],DaysBetween:['2025-03-04','2025-03-06'],MonthsBetween:['2025-03-04','2025-04-04'],StartOf:['2025-03-04','month'],GroupBy:[rows,'k','n','sum'],Pivot:[rows,'k','k','n','sum'],Top:[rows,'n',1],Between:[rows,'n',4,9],Bucket:[rows,'d','day','n'],Cumulative:[rows,'n'],MovingAvg:[rows,'n',2],Change:[5,4],Histogram:[[1,2,3],2],Stats:[[1,3,5]]};

describe('all upstream library functions at the native admission boundary',()=>{
 it('uses exactly the installed catalog rather than a separately chosen subset',()=>{
   expect(Object.keys(arg).sort()).toEqual(Object.keys(schema.functions).sort());
 });
 it.each(Object.keys(arg))('%s admits a bounded example and yields the pinned library result',name=>{
   const args=arg[name],create=(parts:(string|undefined)[])=>'@'+name+'('+parts.join(',')+')';
   const p=args.map(x=>JSON.stringify(x)),expr=create(p);
   const source=(x:string)=>'root = Text(result == null ? "absent" : "present")\nresult = '+x;
   expect(nativeProgramBudget(source(expr),false,{snapshot:{}}).ok).toBe(true);
   if(p.length&&args[0]!==null){
     const reactive=source(create(['$input',...p.slice(1)]))+'\n$input = '+p[0];
     for(const snapshot of [{},{$input:args[0]}])expect(nativeProgramBudget(reactive,false,{snapshot}).ok).toBe(true);
   }
   const errors:string[]=[];
   const actual=core.evaluate(core.parseExpression(core.tokenize(expr)),{getState:()=>null,resolveRef:()=>null,functions,reportError:(e:string)=>errors.push(e)});
   const params=Object.keys(schema.functions[name].params.properties);
   const expected=functions[name].fn(Object.fromEntries(args.map((x,i)=>[params[i],x])));
   expect(errors).toEqual([]);expect(actual).not.toBeNull();
   // Two independent calls to the clock need not have the same millisecond.
   if(name==='Now')expect(Math.abs(Date.parse(actual)-Date.now())).toBeLessThan(60000);
   else expect(actual).toEqual(expected);
 });
});
