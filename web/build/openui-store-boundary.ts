import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

// The published 1.1.1 renderer has no API to validate a proposed store
// mutation. Replace exactly its construction site, not the evaluator, parser,
// rendering, state implementation or any shipped npm file. All imports use
// the same generated ESM instance from the installed dependency cache.
export function verifiedOpenUiRenderer(){
  const req=createRequire(import.meta.url);
  const dist=dirname(req.resolve('@openuidev/react-lang'));
  const pristine=readFileSync(resolve(dist,'index.mjs'),'utf8');
  const digest=createHash('sha256').update(pristine).digest('hex');
  if(digest!=='1f4ef65cc887d1367bfa8b910a4566385e85b811ab7061d7a3c519bddedf4f0f')throw Error('Unsupported OpenUI renderer. Review its store boundary before upgrading.');
  const from='const store = useMemo(() => createStore(), []);';
  const to='const store = useMemo(() => { const guard=library[Symbol.for("agy.openui.store.v1")]; const original=createStore(); return guard ? guard(original) : original; }, []);';
  const at=pristine.indexOf(from);
  if(at<0||pristine.indexOf(from,at+from.length)!==-1)throw Error('Expected exactly one OpenUI store creation site.');
  const cache=resolve(dist,'../../..','.cache','agy-openui',digest);mkdirSync(cache,{recursive:true});
  const emit=(name:string,data:string)=>{
    const file=resolve(cache,name);
    if(!existsSync(file)||readFileSync(file,'utf8')!==data){const tmp=file+'.'+process.pid+'.tmp';writeFileSync(tmp,data);renameSync(tmp,file);}
    return file;
  };
  emit('engine.mjs',pristine.slice(0,at)+to+pristine.slice(at+from.length));
  return emit('verified.mjs','export * from "./engine.mjs";\nexport const agyStoreBoundaryRevision=1;\n');
}
