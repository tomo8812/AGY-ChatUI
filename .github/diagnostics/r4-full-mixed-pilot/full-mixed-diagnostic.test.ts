import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';
import { WORKER_RSS_LIMIT_MB } from '../src/artifacts/sandbox-worker.js';

const runtime = process.env.AGY_TEST_FULL_RUNTIME_DIR;
if (!runtime || process.getuid?.() === 0 || WORKER_RSS_LIMIT_MB.chromium !== 768) throw Error('Diagnostic-only Full 768 environment required');
const fixture = execFileSync(path.join(runtime,'venv/bin/python3'), ['-c',
  'import sys,random; from PIL import Image; n=1600*1200*3; b=random.Random(41).randbytes(n); Image.frombytes("RGB",(1600,1200),b).save(sys.stdout.buffer,format="PNG")'
], { maxBuffer: 32*1024*1024 });
expect(fixture.length).toBeGreaterThan(5_000_000);

const memory = () => {
  const m=process.memoryUsage();
  return {rss:m.rss,external:m.external,arrayBuffers:m.arrayBuffers};
};
const lane = Number(process.env.AGY_PILOT_LANES);
if(lane!==1 && lane!==2) throw Error('Diagnostic lane count was not set');
for (const lanes of [lane]) {
  it('mixed strict Full fixture with '+lanes+' eligible browser operations', async () => {
    const srv = await createTestServer({ installDocRuntime:'full',docRuntimeDir:runtime,
      sandboxMode:'strict',allowUnsandboxedDocWorkers:false,docWorkerBudget:2*lanes,maxConcurrentAcp:1,maxAcpPerUser:1 });
    let client:Awaited<ReturnType<typeof registerAndSeedAgy>>['client']|undefined;
    let pending:Promise<unknown>[]=[];
    try {
      const actor=await registerAndSeedAgy(srv,'full_mix_'+lanes);client=actor.client;
      await client.connectWs();
      const made=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Mixed Full memory synthetic fixture'});
      expect(made.status).toBe(201);
      const chat=made.data.chat.id;
      const service=srv.ctx.artifactService;
      const governor=service.governor;
      expect(governor.getRuntimeProfile()).toBe('full_runtime');
      const file=(relPath:string,content:Buffer)=>service.createArtifact({
        userId:actor.userId,scopeKind:'chat',chatId:chat,relPath,content,actorKind:'user'});
      const viewer=await file('baseline.md',Buffer.from('# Simultaneous viewer fixture'));
      const ids:string[]=[];
      for(let i=0;i<lanes;i++) {
        const site='site-'+i;
        await file(site+'/a.png',fixture);
        await file(site+'/b.png',fixture);
        const html=await file(site+'/index.html',Buffer.from('<!doctype html><body><img width="480" src="a.png"><img width="480" src="b.png"><p>Strict local fixture</p></body>'));
        ids.push(html.artifact.id);
      }
      const before=memory();
      let appPeak=before, weightPeak=0;
      const meter=setInterval(()=>{
        const m=memory();
        appPeak={rss:Math.max(m.rss,appPeak.rss),external:Math.max(m.external,appPeak.external),arrayBuffers:Math.max(m.arrayBuffers,appPeak.arrayBuffers)};
        weightPeak=Math.max(weightPeak,governor.getUsedWeight());
      },12);
      const start=performance.now();
      try {
        const renders=ids.map(id=>fetch(srv.baseUrl+'/api/files/'+id+'/render',{headers:{Cookie:client!.cookieHeader}}).then(async response=>{
          const bytes=Buffer.from(await response.arrayBuffer());
          expect(response.status).toBe(200);
          expect(response.headers.get('content-type')).toContain('image/png');
          expect(bytes.subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));
          return Math.round(performance.now()-start);
        }));
        pending=renders;
        const bounded=Promise.all(renders); void bounded.catch(()=>{});
        while(governor.getUsedWeight()<2*lanes && performance.now()-start<6000) {
          await new Promise(r=>setTimeout(r,10));
          if(performance.now()-start>=6000) break;
        }
        expect(governor.getUsedWeight()).toBe(2*lanes);
        const chatStart=performance.now();
        const [stream,resource]=await Promise.all([
          client.request<{run:{id:string}}>('POST','/api/chats/'+chat+'/messages',{text:'Synthetic chat alongside Full document workers'}),
          client.request<string>('GET','/api/files/'+viewer.artifact.id+'/content'),
        ]);
        expect(stream.status).toBe(202);
        expect(resource.status).toBe(200);
        expect(resource.data).toBe('# Simultaneous viewer fixture');
        const ws=await client.waitForFrame(frame=>frame.kind==='event'&&frame.event?.type==='run.finished'&&frame.event?.runId===stream.data.run.id,15000);
        expect((ws.event as {payload?:{run?:{status:string}}}).payload?.run?.status).toBe('completed');
        const renderMs=await bounded;
        expect(weightPeak).toBe(2*lanes);
        expect(governor.getUsedWeight()).toBe(0);
        console.log('FULL_MIXED_768='+JSON.stringify({diagnosticOnly:true,lanes,fixturePngBytes:fixture.length,manifestBytesPerRender:fixture.length*2,
          renderMs,chatMs:Math.round(performance.now()-chatStart),before,appPeak,weightPeak}));
      } finally {
        clearInterval(meter);
        await Promise.allSettled(pending);
      }
    }finally{client?.closeWs();await srv.cleanup();}
  },90000);
}
