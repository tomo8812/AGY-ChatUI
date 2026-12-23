import type { Store } from '@openuidev/lang-core';
import { nativeProgramBudget } from './nativeProgramBudget';
import type {QueryData} from './nativeLocalQuery';
export const storeGuardKey=Symbol.for('agy.openui.store.v1');
export const storeBudgetNotice='この操作は UI の処理量上限を超えるため、状態を変更しませんでした。';

/** Completed answers mount a fresh upstream store per source. Candidate
 * values are checked before the sole mutating methods on that store. */
export function createNativeStoreBoundary(program:string,stop:()=>void,queryData?:QueryData){
  let stopped=false;
  return {
    blocked:()=>stopped,
    decorate(original:Store):Store{
      let initialized=false;
      const deny=()=>{if(!stopped){stopped=true;stop();}};
      const allowed=(candidate:Record<string,unknown>)=>{
        if(stopped)return false;
        if(!nativeProgramBudget(program,false,{snapshot:candidate,queryData}).ok){deny();return false;}
        return true;
      };
      return {
        ...original,
        initialize(defaults,persisted){
          // Native chat does not supply persisted field state. An immutable
          // completed response can initialize once; no persisted merge is run.
          if(stopped)return;
          if(Object.keys(persisted).length){deny();return;}
          if(initialized)return;
          if(allowed(defaults)){initialized=true;original.initialize(defaults,persisted);}
        },
        set(name,value,options){
          if(stopped)return;
          const actual=original.getSnapshot();
          if(allowed({...actual,[name]:value}))original.set(name,value,options);
        },
      };
    },
  };
}
