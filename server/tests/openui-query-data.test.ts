import {describe,expect,it} from 'vitest';
import {readQueryData} from '../../web/src/components/openui/nativeLocalQuery';
import {nativeProgramBudget} from '../../web/src/components/openui/nativeProgramBudget';

const program='root = Col([Title("Totals"), Text(@Format(@Sum(report.rows.amount))), Chart("line", @Bucket(report.rows, "date", "day", "amount"), "key", ["value"])])\n$period = "week"\nreport = Query("report.read", {kind: $period, page: 1}, {rows: []}, 300)';
const rows=[{date:'2026-12-12',amount:4},{date:'2026-12-14',amount:8}];
const sample={tool:'report.read',arguments:{page:1,kind:'week'},result:{rows}};
const parse=(responses:unknown[])=>readQueryData(JSON.stringify({responses}),['report.read']);
describe('the upstream read-only Query host',()=>{
  it('admits official defaults without starting an external provider',()=>{
    expect(nativeProgramBudget(program,false,{snapshot:{}})).toMatchObject({ok:true,queryNames:['report.read']});
  });
  it('only supplies local results for the exact tool and arguments, in any key order',async()=>{
    const q=parse([sample]);expect(nativeProgramBudget(program,false,{snapshot:{},queryData:q})).toMatchObject({ok:true});
    expect(await q.provider['report.read']({kind:'week',page:1})).toEqual({rows});
    await expect(q.provider['report.read']({kind:'week',page:'1'})).rejects.toThrow();
    expect(Object.getPrototypeOf(q.provider)).toBeNull();expect(q.provider['not-bound']).toBeUndefined();
  });
  it('rejects duplicate/unknown records, unsupported names, invalid or excessively deep values',()=>{
    expect(()=>parse([sample,sample])).toThrow();expect(()=>parse([{...sample,tool:'other'}])).toThrow();
    expect(()=>readQueryData('{"responses":[{"tool":"callTool","arguments":{},"result":1}]}',['callTool'])).toThrow();
    let value:unknown=3;for(let i=0;i<50;i++)value=[value];expect(()=>parse([{...sample,result:value}])).toThrow();
  });
  it('validates the actual data as part of admission before exposing it to the SDK',()=>{
    const q=parse([{...sample,result:{rows:[{date:'1800-01-01',amount:1},{date:'2600-01-01',amount:2}]}}]);
    expect(nativeProgramBudget(program,false,{snapshot:{},queryData:q}).ok).toBe(false);
    expect(nativeProgramBudget(program,false,{snapshot:{}}).ok).toBe(true);
  });
  it('does not convert nested Query() expressions or methods into registered tools',()=>{
    for(const p of ['root = Text(Query("report.read", {}, "empty"))','root = Text("ok")\nr = Query("callTool", {}, 0)','root = Text("ok")\nr = Query("report.read", {}, 0, 0.00001)'])
      expect(nativeProgramBudget(p,false,{snapshot:{}}).ok).toBe(false);
  });
});
