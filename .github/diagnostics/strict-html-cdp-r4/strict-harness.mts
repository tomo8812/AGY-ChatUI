import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const [repository, probeDir, runtimeDir, hostChromium] = process.argv.slice(2);
if (![repository,probeDir,runtimeDir,hostChromium].every(x=>typeof x==='string'&&path.isAbsolute(x))) throw Error('Absolute candidate, probe, runtime and Chromium paths required');
const absRuntime = path.resolve(runtimeDir);
if (!path.resolve(hostChromium).startsWith(absRuntime + '/playwright/') || !hostChromium.endsWith('/chrome-headless-shell')) throw Error('Only the provisioned Playwright headless shell is permitted');
const sandboxedChromium = '/opt/agy-doc-runtime' + path.resolve(hostChromium).slice(absRuntime.length);
const imp = p => import(pathToFileURL(path.join(repository,p)).href);
const {DocWorkerSandbox, WORKER_RSS_LIMIT_MB, readProcessTreeRssKb} = await imp('server/src/artifacts/sandbox-worker.ts');
const {ResourceGovernor} = await imp('server/src/artifacts/resource-governor.ts');
const {loadConfig} = await imp('server/src/config.ts');
const {HTML_SANDBOX_CSP, injectSandboxZoomBridge} = await imp('server/src/files/sandbox-bridge.ts');
if (WORKER_RSS_LIMIT_MB.chromium!==512) throw Error('Expected unchanged strict Chromium budget');
const preflight=spawnSync('bwrap',['--unshare-all','--unshare-net','--die-with-parent','--new-session','--proc','/proc','--dev','/dev','--tmpfs','/tmp','--ro-bind','/usr','/usr','--ro-bind','/bin','/bin','--ro-bind','/lib','/lib','--ro-bind','/lib64','/lib64','--','/bin/true'],{stdio:'ignore',timeout:5000});
if(preflight.status!==0) throw Error('Runner cannot prove strict bubblewrap; no fallback');

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'agy-cdp-html-probe-'));
const config = loadConfig({nodeEnv:'test',dataRoot:temp,docRuntimeDir:runtimeDir,installDocRuntime:'full',sandboxMode:'strict',allowUnsandboxedDocWorkers:false});
const governor = new ResourceGovernor(config);
const sandbox = new DocWorkerSandbox(config,governor);
if(sandbox.getIsolationStatus()!=='bwrap') throw Error('Local runner cannot prove strict bubblewrap; no fallback');
const mod = f => path.join(repository,'server','scripts',f);
const source = fs.readFileSync(mod('artifact_web_renderer.mjs'),'utf8');
const needle = "const { chromium } = require('playwright');";
if(source.split(needle).length!==2) throw Error('Expected unmodified upstream launcher integration');
const cdpRoot=path.join(temp,'cdp.mjs');
fs.writeFileSync(cdpRoot,source.replace(needle, "const { createChromiumPoc } = await import('./cdp-adapter.mjs');\nconst chromium = createChromiumPoc(runtimeDir, 'https://artifact.invalid/fixture.html');"));
const fixedFiles = [
  {hostPath:mod('artifact_web_verify.mjs'),sandboxName:'artifact_web_verify.mjs'},
  {hostPath:path.join(probeDir,'cdp-adapter.mjs'),sandboxName:'cdp-adapter.mjs'}
];
const fixtureCases = [
  { name:'clean', src:'<!doctype html><meta charset=utf-8><title>Clean</title><h1>Clean local fixture</h1>', checks:{html_browser_dom:'passed',html_browser_csp:'passed',html_browser_execution:'passed',html_browser_dependencies:'passed'} },
  { name:'observer', src:"<!doctype html><meta charset=utf-8><title>Observed</title><link rel='stylesheet' href='fixed.css'><h1 id='dupe'>One</h1><p id='dupe'>Two</p><img src='missing.png' alt='missing fixture'><script>fetch('https://blocked.invalid/synthetic').catch(()=>{});throw new Error('synthetic fixture script');</script>", checks:{html_browser_dom:'failed',html_browser_csp:'failed',html_browser_execution:'failed',html_browser_dependencies:'failed'} },
];
function sampleWorkerRss() {
  try {
    const roots = new Set();
    for (const tid of fs.readdirSync('/proc/'+process.pid+'/task')) {
      const n=fs.readFileSync('/proc/'+process.pid+'/task/'+tid+'/children','utf8');
      for (const x of n.trim().split(/\s+/)) if (/^[1-9][0-9]+$/.test(x)) roots.add(Number(x));
    }
    return [...roots].reduce((a,p)=>a+readProcessTreeRssKb(p),0);
  } catch { return 0; }
}
const repetitions=Number(process.env.HTML_PROBE_REPS||'2');
if(!Number.isInteger(repetitions)||repetitions<1||repetitions>5) throw Error('Probe repetitions out of scope');
const candidates=['playwright','cdp'];
const records=[];
try {
  for (let rep=0;rep<repetitions;rep++) {
    for (const fixture of fixtureCases) {
      const files=path.join(temp,fixture.name); fs.mkdirSync(files,{recursive:true});
      fs.writeFileSync(path.join(files,'document'),fixture.src);
      fs.writeFileSync(path.join(files,'viewer'),injectSandboxZoomBridge(fixture.src));
      fs.writeFileSync(path.join(files,'fixed.css'),'h1 { color: #125aa6; }');
      fs.writeFileSync(path.join(files,'request.json'),JSON.stringify({format:'html',action:'verify',entry:'fixture.html',viewerPolicy:HTML_SANDBOX_CSP,timeoutMs:15000,assets:[{relPath:'fixed.css',mimeType:'text/css',sandboxName:'fixed.css'}]}));
      const inputs=['document','viewer','request.json','fixed.css'].map(n=>({hostPath:path.join(files,n),sandboxName:n}));
      for (const driver of candidates) {
        let peak=0; const begin=performance.now();
        const timer=setInterval(()=>{peak=Math.max(peak,sampleWorkerRss());},60);
        try {
          const script=driver==='cdp'?'cdp.mjs':'artifact_web_renderer.mjs';
          const result=await sandbox.run({
            kind:'chromium',command:'/opt/agy-doc-runtime/bin/node',args:['/work/in/'+script],inputFiles:[...fixedFiles,...inputs,{hostPath:driver==='cdp'?cdpRoot:mod('artifact_web_renderer.mjs'),sandboxName:script}],
            expectedOutputRelPath:'result',timeoutMs:15_000,
            env:{AGY_DOC_RUNTIME_DIR:'/opt/agy-doc-runtime',PLAYWRIGHT_BROWSERS_PATH:'/opt/agy-doc-runtime/playwright',AGY_POC_CHROMIUM_BIN:sandboxedChromium}
          });
          if(result.isolation!=='bwrap'||result.exitCode!==0||!result.outputBuffer) {
            records.push({rep,fixture:fixture.name,driver,pass:false,peakKiB:peak,peakMiB:+(peak/1024).toFixed(1),ms:Math.round(performance.now()-begin),error:'NO_STRICT_OUTPUT',diagnostic:result.stderr.split('\n').find(x=>x.includes('sandbox')||x.includes('Unproven')||x.includes('Protocol error'))?.slice(0,220)});
            continue;
          }
          const report=JSON.parse(result.outputBuffer);
          const observed=Object.fromEntries(report.checks.map(c=>[c.id,c.status]));
          const pass=Object.entries(fixture.checks).every(([k,v])=>observed[k]===v);
          records.push({rep,fixture:fixture.name,driver,pass,peakKiB:peak,peakMiB:+(peak/1024).toFixed(1),ms:Math.round(performance.now()-begin),sha:createHash('sha256').update(result.outputBuffer).digest('hex'),observed});
        } catch(e) {
          records.push({rep,fixture:fixture.name,driver,pass:false,peakKiB:peak,peakMiB:+(peak/1024).toFixed(1),ms:Math.round(performance.now()-begin),error:e.code||e.name,message:String(e.message).slice(0,200)});
        } finally { clearInterval(timer); }
      }
    }
  }
} finally { fs.rmSync(temp,{force:true,recursive:true}); }
const cdpRecords = records.filter(x=>x.driver==='cdp');
const complete = records.length === 2 * repetitions * fixtureCases.length && cdpRecords.length === repetitions * fixtureCases.length;
const parity = complete && cdpRecords.every(x=> {
  const b=records.find(y=>y.rep===x.rep&&y.fixture===x.fixture&&y.driver==='playwright');
  return x.pass&&b?.pass&&x.sha&&x.sha===b.sha;
});
const allNewWithinBudget=complete && cdpRecords.every(x=>x.pass&&x.peakKiB>0&&x.peakKiB<=512*1024);
console.log(JSON.stringify({diagnosticOnly:true,strict:'bwrap',limitMiB:512,parity,allNewWithinBudget,records},null,2));
if(!parity||!allNewWithinBudget)process.exitCode=1;
