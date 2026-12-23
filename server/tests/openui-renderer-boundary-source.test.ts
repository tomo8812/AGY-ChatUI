import {expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {verifiedOpenUiRenderer} from '../../web/build/openui-store-boundary';
it('builds one pinned upstream engine with only the optional store factory changed',()=>{
 const req=createRequire(new URL('../../web/package.json',import.meta.url));
 const original=readFileSync(resolve(dirname(req.resolve('@openuidev/react-lang')),'index.mjs'),'utf8');
 expect(createHash('sha256').update(original).digest('hex')).toBe('1f4ef65cc887d1367bfa8b910a4566385e85b811ab7061d7a3c519bddedf4f0f');
 const entry=verifiedOpenUiRenderer(),gen=readFileSync(resolve(dirname(entry),'engine.mjs'),'utf8');
 const old=original.split('\n'),updated=gen.split('\n');
 expect(old.length).toBe(updated.length);
 const diffs=old.flatMap((l,i)=>l===updated[i]?[]:[[l,updated[i]]]);
 expect(diffs).toHaveLength(1);expect(diffs[0][0].trim()).toBe('const store = useMemo(() => createStore(), []);');
 expect(diffs[0][1]).toContain('guard ? guard(original) : original; }, []);');
 expect(verifiedOpenUiRenderer()).toBe(entry);
});
