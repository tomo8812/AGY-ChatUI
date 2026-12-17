import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const [repoArg, runtimeArg] = process.argv.slice(2);
if (!repoArg || !runtimeArg || !path.isAbsolute(repoArg) || !path.isAbsolute(runtimeArg)) throw Error('candidate and Full runtime absolute paths required');
const repo=fs.realpathSync(repoArg), runtime=fs.realpathSync(runtimeArg);
const sha='22b2e0f93aab8c81576297113c441eb441377e5d';
const tree='b352fd5dc924f5a7ad41dd0efb4aa97c511357de';
const git=(ref:string)=>String(spawnSync('git',['-C',repo,'rev-parse',ref],{encoding:'utf8'}).stdout).trim();
if (git('HEAD')!==sha || git('HEAD^{tree}')!==tree) throw Error('wrong frozen R4 checkout');
if (process.getuid?.()===0) throw Error('strict child must be nonroot');
const pwPackage=JSON.parse(fs.readFileSync(path.join(runtime,'node/node_modules/playwright/package.json'),'utf8'));
if (pwPackage.version!=='1.66.0') throw Error('wrong Full Playwright');
const runtimeNode=path.join(runtime,'bin/node');
if (!String(spawnSync(runtimeNode,['--version'],{encoding:'utf8'}).stdout).startsWith('v24.')) throw Error('wrong Full Runtime Node');
const needChrome='160.0.8195.19';
const imp=(f:string)=>import(pathToFileURL(path.join(repo,f)).href);
const {DocWorkerSandbox,WORKER_RSS_LIMIT_MB,parseProcRssKb}=await imp('server/src/artifacts/sandbox-worker.ts');
const {ResourceGovernor}=await imp('server/src/artifacts/resource-governor.ts');
const {loadConfig}=await imp('server/src/config.ts');
const {HTML_SANDBOX_CSP,injectSandboxZoomBridge}=await imp('server/src/files/sandbox-bridge.ts');
const limitKiB=512*1024;
if (WORKER_RSS_LIMIT_MB.chromium!==512) throw Error('unchanged 512MiB worker policy required');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-residency-floor-'));
const opts=loadConfig({nodeEnv:'test',dataRoot:dir,docRuntimeDir:runtime,installDocRuntime:'full',sandboxMode:'strict',allowUnsandboxedDocWorkers:false});
const governor=new ResourceGovernor(opts);
const worker=new DocWorkerSandbox(opts,governor);
if(worker.getIsolationStatus()!=='bwrap') throw Error('actual strict bubblewrap unavailable; no fallback');
const files=(name:string)=>path.join(repo,'server','scripts',name);
const workerMain='artifact_web_renderer.mjs', verifyMain='artifact_web_verify.mjs';
function once(raw:string,before:string,after:string){
  if(raw.split(before).length!==2) throw Error('candidate integration point changed');
  return raw.replace(before,after);
}
const first="const { chromium } = require('playwright');";
let instrumented=once(fs.readFileSync(files(workerMain),'utf8'),first,first+`
const floorStage=process.env.AGY_PROBE_FLOOR_STAGE;
async function stopBeforeDocument(version){
  if (version && version !== '${needChrome}') throw new Error('unexpected browser version');
  const startMs=Date.now();
  await new Promise(resolve=>setTimeout(resolve,850));
  await fs.writeFile(path.join(outputDir,'result'),JSON.stringify({probe:true,stage:floorStage,version,startMs,endMs:Date.now()}));
}
if (floorStage==='node') { await stopBeforeDocument(); process.exit(0); }
`);
instrumented=once(instrumented,"const browser = await chromium.launch(launchOptions);","const browser = await chromium.launch(launchOptions);\nif (browser.version() !== '"+needChrome+"') throw new Error('unexpected browser version');\nif(floorStage==='browser'){await stopBeforeDocument(browser.version()); await browser.close(); process.exit(0);}");
const entry="  const origin = 'https://artifact.invalid';";
instrumented=once(instrumented,entry,"  if(floorStage==='page'){await stopBeforeDocument(browser.version()); await browser.close(); process.exit(0);}\n"+entry);
let instrumentedVerify=once(fs.readFileSync(files(verifyMain),'utf8'),"  await page.waitForTimeout(350);",`  const startMs=Date.now();
  await page.waitForTimeout(350);
  if(process.env.AGY_PROBE_FLOOR_STAGE==='opaque') {
    const endMs=Date.now();
    const proof=await frame.evaluate(()=>({origin:globalThis.origin,loaded:document.getElementById('floor')?.textContent}));
    return {probe:true,stage:'opaque',version:'${needChrome}',startMs,endMs,opaque:proof.origin==='null',loaded:proof.loaded==='offline booted',ready:observations.ready,obsRequests:observations.requests,servedAssets:observations.served};
  }`);
const probeFiles=[['probe-renderer.mjs',instrumented],['probe-verify.mjs',instrumentedVerify]];
for(const [name,content] of probeFiles) fs.writeFileSync(path.join(dir,name),content,{mode:0o600});
const sampleDoc='<!doctype html><meta charset="utf-8"><title>Offline floor</title><p id="floor">before script</p><script>document.getElementById("floor").textContent="offline booted";</script>';
const inputs=Object.entries({
  document:sampleDoc,
  viewer:injectSandboxZoomBridge(sampleDoc),
  'request.json':JSON.stringify({format:'html',action:'verify',entry:'floor.html',viewerPolicy:HTML_SANDBOX_CSP,assets:[]}),
}).map(([sandboxName,content])=>{
  const hostPath=path.join(dir,sandboxName);
  fs.writeFileSync(hostPath,content,{mode:0o600});
  return {hostPath,sandboxName};
});
function children(pid:number){
  const found=new Set<number>();
  try {
    for(const tid of fs.readdirSync('/proc/'+pid+'/task')) {
      try { for(const v of fs.readFileSync('/proc/'+pid+'/task/'+tid+'/children','utf8').trim().split(/\s+/)) if(/^[1-9]\d*$/.test(v)) found.add(Number(v)); } catch {}
    }
  } catch {}
  return found;
}
function role(cmd:string){
  if(/(^|\/)bwrap($|\s)/.test(cmd)) return 'bwrap';
  if (/(^|\/)node($|\s)/.test(cmd)) return 'node';
  if(!cmd.includes('chrome-headless-shell')) return 'other';
  const type=/ --type=([a-z-]+)/.exec(cmd)?.[1];
  return type && ['zygote','utility','renderer','gpu-process'].includes(type)?type:'browser';
}
function observe(){
  const byRole: Record<string,number>={};
  const timeMs=Date.now(), seen=new Set<number>();
  const queue=[...children(process.pid)];
  while(queue.length){
    const pid=queue.pop()!;
    if(seen.has(pid)) continue;
    seen.add(pid);
    let rss:number|null=null;
    try{rss=parseProcRssKb(fs.readFileSync('/proc/'+pid+'/smaps_rollup','utf8'),null)} catch{}
    try { if(rss===null) rss=parseProcRssKb(null,fs.readFileSync('/proc/'+pid+'/status','utf8')); } catch {}
    if(rss!==null){
      let cat='unknown';
      try{cat=role(fs.readFileSync('/proc/'+pid+'/cmdline','utf8').replaceAll('\0',' ').trim())}catch{}
      byRole[cat]=(byRole[cat]??0)+rss;
    }
    queue.push(...children(pid));
  }
  return {timeMs,totalKiB:Object.values(byRole).reduce((a,b)=>a+b,0),byRole};
}
function median(xs:number[]){
  if(!xs.length) return null;
  xs=[...xs].sort((a,b)=>a-b);
  return (xs[Math.floor((xs.length-1)/2)]+xs[Math.floor(xs.length/2)])/2;
}
const records:any[]=[];
try {
  for(let rep=0;rep<3;rep++) for(const stage of ['node','browser','page','opaque','full']){
    const samples:ReturnType<typeof observe>[]=[];
    const poll=setInterval(()=>samples.push(observe()),36);
    const start=Date.now();
    const probe=stage!=='full';
    const mounted=[
      ...inputs,
      {hostPath:probe?path.join(dir,'probe-renderer.mjs'):files(workerMain),sandboxName:workerMain},
      {hostPath:probe?path.join(dir,'probe-verify.mjs'):files(verifyMain),sandboxName:verifyMain},
    ];
    let record:any={stage,rep};
    try {
      const r=await worker.run({
        kind:'chromium',command:'/opt/agy-doc-runtime/bin/node',args:['/work/in/'+workerMain],inputFiles:mounted,
        expectedOutputRelPath:'result',
        env:{AGY_DOC_RUNTIME_DIR:'/opt/agy-doc-runtime',PLAYWRIGHT_BROWSERS_PATH:'/opt/agy-doc-runtime/playwright',...(probe?{AGY_PROBE_FLOOR_STAGE:stage}:{})}
      });
      if(r.isolation!=='bwrap'||r.exitCode!==0||!r.outputBuffer) throw Error('no strict worker result');
      const report=JSON.parse(r.outputBuffer.toString('utf8'));
      if(probe){
        if(report.probe!==true||report.stage!==stage||(stage!=='node'&&report.version!==needChrome)
          ||(stage==='opaque'&&(report.opaque!==true||report.ready!==true||report.loaded!==true||report.servedAssets!==0)))
          throw Error('expected synthetic phase proof not observed');
        const stable=samples.filter(s=>s.timeMs>=report.startMs&&s.timeMs<=report.endMs&&s.totalKiB>0);
        if(stable.length<4) throw Error('insufficient samples within phase checkpoint');
        const roles=[...new Set(stable.flatMap(s=>Object.keys(s.byRole)))];
        record={...record,completed:true,report,windowSamples:stable.length,
          phaseMedianKiB:median(stable.map(s=>s.totalKiB)),phasePeakKiB:Math.max(...stable.map(s=>s.totalKiB)),
          phaseByRoleMedianKiB:Object.fromEntries(roles.map(c=>[c,median(stable.map(s=>s.byRole[c]??0))]))};
      } else {
        const names=new Set(report.checks?.filter((x:any)=>x.status==='passed').map((x:any)=>x.id));
        const expected=['html_browser_dom','html_browser_csp','html_browser_execution','html_browser_dependencies'];
        if(report.ok!==true||report.coverage!=='complete'||report.metrics?.browser?.servedResources!==0||!expected.every(x=>names.has(x))) throw Error('unmodified baseline failed relevant checks');
        record={...record,completed:true,reportSha256:createHash('sha256').update(r.outputBuffer).digest('hex')};
      }
    } catch(e:any) {
      record={...record,completed:false,code:e?.code??'PROBE_FAILURE',message:String(e?.message??e).slice(0,130)};
    } finally {
      clearInterval(poll);
      const peak=samples.reduce((a,b)=>a.totalKiB>=b.totalKiB?a:b,{timeMs:start,totalKiB:0,byRole:{}});
      record={...record,elapsedMs:Date.now()-start,samples:samples.length,peak};
      records.push(record);
    }
  }
} finally {fs.rmSync(dir,{recursive:true,force:true});}
const evidenceValid=records.length===15&&records.every(r=>(r.completed||r.code==='DOC_WORKER_RSS_EXCEEDED')&&r.samples>=4&&r.peak.totalKiB>0)
  &&new Set(records.filter(r=>r.reportSha256).map(r=>r.reportSha256)).size<=1;
const phaseSummary=Object.fromEntries(['node','browser','page','opaque','full'].map(stage=>{
  const use=records.filter(r=>r.stage===stage), stable=use.filter(r=>typeof r.phaseMedianKiB==='number');
  return [stage,{completed:use.filter(r=>r.completed).length,rssStops:use.filter(r=>r.code==='DOC_WORKER_RSS_EXCEEDED').length,
    residentMedianKiB:median(stable.map(r=>r.phaseMedianKiB)), peakKiB:Math.max(...use.map(r=>r.peak.totalKiB)),
    stableRolesMedian:stable.length ? Object.fromEntries([...new Set(stable.flatMap(r=>Object.keys(r.phaseByRoleMedianKiB)))].map(c=>[c,median(stable.map(r=>r.phaseByRoleMedianKiB[c]??0))])):null}];
}));
console.log(JSON.stringify({diagnosticOnly:true,evidenceValid,strict:'bwrap',limitKiB,gitSha:sha,tree,playwright:pwPackage.version,chrome:needChrome,phaseSummary,records},null,2));
if(!evidenceValid)process.exitCode=1;
