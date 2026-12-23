import {expect,test,type Page,type TestInfo} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createTestServer,seedAuthenticatedMockProfile,TestApiClient} from '../server/tests/helpers/test-harness.js';
import type {ArtifactRecord} from '../web/src/types';
import {DocWorkerSandbox} from '../server/src/artifacts/sandbox-worker.js';
import {auditRegions,computeRegionMetrics,decodePng,type RegionAuditSpec} from './helpers/visualAudit.js';

const runtime=process.env.AGY_PR3A_RUNTIME_DIR;
const fixtureDir=process.env.AGY_PR3A_FIXTURE_DIR;
const profile=process.env.AGY_PR3A_PROFILE==='full'?'full':'compact';
if(process.env.CI&&(!runtime||!fixtureDir))throw Error('PR3A real browser fixtures are required in CI');
const targets=[{width:1280,height:720,project:'pc-chromium'},{width:375,height:812,project:'iphone-webkit'}];
const base='http://127.0.0.1:4174/';
const cases=[
  {kind:'markdown',filename:'notes.md',updated:'# Updated notes\n\nNew text\n'},
  {kind:'code',filename:'main.ts',updated:'export const updated = 42;\n'},
  {kind:'xlsx',filename:'sample.xlsx',updated:'42'},
  {kind:'csv',filename:'sample.csv',updated:'Updated item'},
  {kind:'docx',filename:'sample.docx',updated:'Updated paragraph'},
  {kind:'pptx',filename:'sample.pptx',updated:'Updated title'},
  {kind:'pdf',filename:'sample.pdf',updated:''},
] as const;

// Report the native worker exit only for the synthetic PDF fixture. The
// product deliberately hides worker stderr from users and stays unchanged.
async function withPdfFixtureDiagnostics<T>(render:()=>Promise<T>):Promise<T>{
  const run=DocWorkerSandbox.prototype.run;
  DocWorkerSandbox.prototype.run=async function(request){
    const started=performance.now();
    const result=await run.call(this,request);
    if(result.exitCode!==0){
      const categories:[RegExp,string][]=[
        [/resource temporarily unavailable|blockingioerror|eagain/i,'process_unavailable'],
        [/cannot allocate memory|memoryerror|out of memory/i,'memory'],
        [/no such file|modulenotfounderror|not found|enoent/i,'missing_dependency_or_file'],
        [/permission denied|operation not permitted/i,'permission'],
        [/syntax error|unable to read|pdftoppm.*exit status/i,'pdf_converter_rejected'],
      ];
      console.warn('[PDF pin fixture worker]',JSON.stringify({
        exitCode:result.exitCode,signal:result.signal,elapsedMs:Math.round(performance.now()-started),
        reason:categories.find(([pattern])=>pattern.test(result.stderr))?.[1]??'unclassified',
      }));
    }
    return result;
  };
  try{return await render()}finally{DocWorkerSandbox.prototype.run=run}
}

async function openCommand(page:Page,control:ReturnType<Page['getByRole']>){
  const toggle=page.getByRole('button',{name:'その他の編集操作',exact:true});
  await expect(control.or(toggle).first()).toBeVisible();
  if(!await control.isVisible())await toggle.click();
  await expect(control).toBeVisible();
}
async function readySlide(page:Page){
  const scene=page.locator('[data-slide-canvas="true"]');
  await expect(scene).toBeVisible({timeout:90000});
  await expect(scene).toHaveAttribute('data-scene-ready','true',{timeout:90000});
  await expect.poll(async()=>scene.locator('img').evaluateAll(images=>images.length>0&&images.every(img=>(img as HTMLImageElement).complete&&(img as HTMLImageElement).naturalWidth>0)),{timeout:60000}).toBe(true);
  return scene;
}
function comparePng(actual:string,expected:string){
  const script='import sys,json; from PIL import Image; sys.path.insert(0,"server/scripts"); from artifact_doc_worker import compute_image_ssim_and_mae; a=Image.open(sys.argv[1]).convert("RGB"); b=Image.open(sys.argv[2]).convert("RGB").resize(a.size,Image.Resampling.LANCZOS); s,m=compute_image_ssim_and_mae(a,b); print(json.dumps({"ssim":s,"mae":m,"width":a.width,"height":a.height}))';
  return JSON.parse(execFileSync(path.join(runtime!,'venv/bin/python3'),['-c',script,actual,expected],{encoding:'utf8'})) as {ssim:number;mae:number;width:number;height:number};
}
async function capturePptx(page:Page,info:TestInfo,reference:Buffer,name:string){
  const scene=await readySlide(page);
  // Wait for all transparent shape layers rather than comparing a background-only intermediate.
  await expect(scene.locator('img')).toHaveCount(6,{timeout:60000});
  await expect(scene.locator('[data-basic-geometry]')).toHaveCount(61);
  await expect.poll(async()=>scene.locator('img').evaluateAll(imgs=>imgs.every(img=>(img as HTMLImageElement).complete&&(img as HTMLImageElement).naturalWidth>0)),{timeout:60000}).toBe(true);
  await expect.poll(()=>scene.evaluate(el=>{
    const viewport=el.closest('.workspace-pptx-scroll');
    if(!viewport)return false;
    const a=el.getBoundingClientRect(),b=viewport.getBoundingClientRect();
    return a.top>=b.top-2&&a.bottom<=b.bottom+2&&a.left>=b.left-2&&a.right<=b.right+2;
  }),{timeout:10000}).toBe(true);
  // Verify DOM Z-order matches ascending zOrder metadata and collect per-element bboxes (geom + rendered layer ink).
  const layoutAudit=await scene.evaluate(el=>{
    const rootRect=el.getBoundingClientRect();
    const layers=Array.from(el.querySelectorAll<HTMLElement>('[data-shape-id][data-layer-kind]'));
    const zOrders=layers.map(n=>Number(n.dataset.zOrder??0));
    const zMonotonic=zOrders.every((z,i)=>i===0||z>=zOrders[i-1]);
    const hits=Array.from(el.querySelectorAll<HTMLElement>('.workspace-shape-hit[data-shape-id]')).map(btn=>{
      const r=btn.getBoundingClientRect();
      return {
        shapeId:btn.dataset.shapeId??'',
        label:btn.getAttribute('aria-label')??'',
        geom:{x:r.left-rootRect.left,y:r.top-rootRect.top,width:r.width,height:r.height},
      };
    });
    const rendered=layers.map(node=>{
      const r=node.getBoundingClientRect();
      return {
        shapeId:node.dataset.shapeId??'',
        kind:node.dataset.layerKind??'',
        ink:{x:r.left-rootRect.left,y:r.top-rootRect.top,width:r.width,height:r.height},
      };
    });
    return {width:rootRect.width,height:rootRect.height,zMonotonic,hits,rendered};
  });
  expect(layoutAudit.zMonotonic,'PPTX layer DOM Z-order must be monotonic').toBe(true);
  const actual=info.outputPath(name+'-canvas.png'),expected=info.outputPath(name+'-reference.png');
  fs.writeFileSync(expected,reference);
  // The active selection outline is chrome, not document pixels. Temporarily hide
  // hit targets in this capture only; the canvas images remain the actual DOM output.
  const style=await page.addStyleTag({content:'.workspace-shape-hit,.workspace-resize-handle{visibility:hidden!important}'});
  try{await scene.screenshot({path:actual,scale:'device'});}finally{await style.evaluate(el=>el.remove())}
  const result=comparePng(actual,expected);
  expect(result.ssim,'Browser layer composite vs formal LibreOffice PNG').toBeGreaterThanOrEqual(.95);
  expect(result.mae,'Browser layer mean absolute error').toBeLessThanOrEqual(5);

  // Per-element & region-level bbox audit: union of geometric bounds and rendered ink bounds
  // plus exposed background corner so whole-slide SSIM cannot mask local defects.
  const actualImg=decodePng(fs.readFileSync(actual));
  const alignedReference=info.outputPath(name+'-reference-in-viewport.png');
  const overlay=await scene.evaluateHandle(async(el,src)=>{
    const img=document.createElement('img');
    img.src=src;
    await img.decode();
    Object.assign(img.style,{position:'absolute',inset:'0',width:'100%',height:'100%',zIndex:'9999',pointerEvents:'none'});
    el.append(img);
    return img;
  },'data:image/png;base64,'+reference.toString('base64'));
  try{await scene.screenshot({path:alignedReference,scale:'device'});}
  finally{await overlay.evaluate(img=>img.remove());await overlay.dispose();}
  const expectedImg=decodePng(fs.readFileSync(alignedReference));
  const scaleX=actualImg.width/Math.max(1,layoutAudit.width);
  const scaleY=actualImg.height/Math.max(1,layoutAudit.height);
  const keyTargets=['Title','Overlap','Grouped diagram','Attached image','Native table','Basic 1','Basic 61'];
  const regionSpecs:RegionAuditSpec[]=[];
  for(const label of keyTargets){
    const hit=layoutAudit.hits.find(h=>h.label===label);
    expect(hit,'Missing PPTX hit bbox for '+label).toBeDefined();
    if(!hit)throw new Error('Missing PPTX hit bbox for '+label);
    const layer=layoutAudit.rendered.find(l=>l.shapeId===hit.shapeId);
    const x0=Math.min(hit.geom.x,layer?layer.ink.x:hit.geom.x);
    const y0=Math.min(hit.geom.y,layer?layer.ink.y:hit.geom.y);
    const x1=Math.max(hit.geom.x+hit.geom.width,layer?layer.ink.x+layer.ink.width:hit.geom.x+hit.geom.width);
    const y1=Math.max(hit.geom.y+hit.geom.height,layer?layer.ink.y+layer.ink.height:hit.geom.y+hit.geom.height);
    regionSpecs.push({
      id:hit.shapeId,
      label,
      rectPx:{x:x0*scaleX-2*scaleX,y:y0*scaleY-2*scaleY,width:(x1-x0)*scaleX+4*scaleX,height:(y1-y0)*scaleY+4*scaleY},
      minSsim:0.85,
      maxMae:10,
    });
  }
  // The fixture's lower rows contain 61 SVG shapes. Measure them with the
  // existing shape thresholds and audit the exposed layout and master
  // separately so a background score measures only background pixels.
  const sceneRegions=[
    {id:'layout-background',label:'Exposed layout background',rect:[.84,.81,.13,.055],minSsim:.95,maxMae:4},
    {id:'master-header',label:'Exposed master header',rect:[.65,.012,.30,.016],minSsim:.95,maxMae:4},
    {id:'basic-geometry',label:'Basic geometry rows',rect:[.003,.878,.994,.096],minSsim:.85,maxMae:10},
  ];
  for(const {id,label,rect:[x,y,width,height],minSsim,maxMae} of sceneRegions){
    if(id!=='basic-geometry'){
      const overlapsShape=layoutAudit.hits.some(({geom})=>
        geom.x/layoutAudit.width<x+width&&(geom.x+geom.width)/layoutAudit.width>x&&
        geom.y/layoutAudit.height<y+height&&(geom.y+geom.height)/layoutAudit.height>y);
      expect(overlapsShape,label+' must be exposed').toBe(false);
    }
    regionSpecs.push({id,label,minSsim,maxMae,rectPx:{
      x:x*actualImg.width,y:y*actualImg.height,width:width*actualImg.width,height:height*actualImg.height,
    }});
  }
  const regionAudit=auditRegions(actualImg,expectedImg,regionSpecs);
  expect(regionAudit.failedRegions,'Per-element/region PPTX bbox visual consistency').toEqual([]);
  return {...result,regionCount:regionAudit.regions.length,zMonotonic:layoutAudit.zMonotonic,regions:regionAudit.regions.map(r=>({label:r.label,bboxPx:r.rectPx,ssim:Number(r.metrics.ssim.toFixed(4)),mae:Number(r.metrics.mae.toFixed(2))}))};
}

const caseGroups=[
  {name:'pptx',kinds:['pptx'] as const,runLargeSourceChecks:false},
  {name:'office-pdf',kinds:['docx','xlsx','pdf'] as const,runLargeSourceChecks:false},
  {name:'text-tabular',kinds:['markdown','code','csv'] as const,runLargeSourceChecks:true},
] as const;

for(const vp of targets){
  for(const group of caseGroups){
  const groupCases=cases.filter(c=>(group.kinds as readonly string[]).includes(c.kind));
  test('Real-file rendering, editing, SSIM consistency, and persistence ['+group.name+'] at '+vp.width+'x'+vp.height,async({page},info)=>{
    test.skip(info.project.name!==vp.project||!runtime||!fixtureDir);
    test.setTimeout(600000);
    const srv=await createTestServer({docRuntimeDir:runtime!,installDocRuntime:profile,sandboxMode:'off',allowUnsandboxedDocWorkers:true,docWorkerBudget:6});
    const evidence:unknown[]=[];
    const failures:string[]=[];
    try{
      const client=new TestApiClient(srv.baseUrl);
      const reg=await client.request<{user:{id:string}}>('POST','/api/auth/register',{username:'pr3a-real',displayName:'PR3A Real',password:'password123'});
      expect(reg.status).toBe(201);
      const userId=reg.data.user.id,chatId='pr3a-real-chat';
      seedAuthenticatedMockProfile(srv.ctx,userId);
      const dir=fs.mkdtempSync(path.join(srv.dataRoot,'browser-workspace-'));
      srv.ctx.db.createChat({id:chatId,userId,projectId:null,title:'PR3A Real Files',workspaceDir:dir,modelId:'',effortValue:'',projectContextVersion:0});
      const svc=srv.ctx.artifactService;
      if(vp.width===1280&&group.runLargeSourceChecks){
        // Range streaming and the edit/verification adapter must agree on CR,
        // CRLF, quoted CR, and a quoted empty final row (without final newline).
        const csv=Buffer.from('\uFEFFa,b\r"c\rd",e\r\nf,g\n""');
        const regression=(await svc.createArtifact({userId,scopeKind:'chat',chatId,relPath:'line-endings.csv',content:csv,actorKind:'user',actorId:userId})).artifact;
        expect(await svc.readRange(userId,regression.id,{gridDimensions:true})).toMatchObject({totalRows:4,totalCols:2});
        expect(await svc.readRange(userId,regression.id,{startRow:0,endRow:3,startCol:0,endCol:1})).toMatchObject({rows:[['a','b'],['c\rd','e'],['f','g'],['']]});
        const {parseCsvRows}=await import('../server/src/artifacts/adapters/csv-adapter.js');
        expect(parseCsvRows(csv.toString('utf8'),',')).toEqual([['a','b'],['c\rd','e'],['f','g'],['']]);
        const longCsv=Buffer.from('first,match\r'+('x,y\r'.repeat(20000))+'last,"'+('Z'.repeat(65535))+'Needle"\r');
        const large=(await svc.createArtifact({userId,scopeKind:'chat',chatId,relPath:'long-search.csv',content:longCsv,actorKind:'user',actorId:userId})).artifact;
        expect(await svc.readRange(userId,large.id,{gridSearch:'needle',afterRow:0,afterCol:0})).toMatchObject({match:{row:20001,col:1}});
        expect(await svc.readRange(userId,large.id,{gridSearch:'MATCH',afterRow:20001,afterCol:1})).toMatchObject({match:{row:0,col:1}});
        expect(await svc.readRange(userId,large.id,{gridSearch:'absent'})).toMatchObject({match:null});
        const hugeCsv=Buffer.from('small,"'+('漢'.repeat(180000))+'"\n');
        const huge=(await svc.createArtifact({userId,scopeKind:'chat',chatId,relPath:'oversize-cell.csv',content:hugeCsv,actorKind:'user',actorId:userId})).artifact;
        expect(await svc.readRange(userId,huge.id,{startRow:0,endRow:0,startCol:0,endCol:1})).toMatchObject({rows:[],truncated:true});
        expect(await svc.readRange(userId,huge.id,{startRow:0,endRow:0,startCol:0,endCol:0})).toMatchObject({rows:[['small']],truncated:false});
        expect(await svc.readRange(userId,huge.id,{gridDimensions:true})).toMatchObject({totalRows:1,totalCols:2});
        const fullCell=await client.request<string>('GET','/api/files/'+huge.id+'/range?gridCell=true&startRow=0&endRow=0&startCol=1&endCol=1');
        expect(fullCell.status).toBe(200);
        expect(fullCell.data==='漢'.repeat(180000)).toBe(true);
        expect(fullCell.headers.get('X-Artifact-Sha256')).toBe(huge.sha256);
        const source=(await svc.createArtifact({userId,scopeKind:'chat',chatId,relPath:'large.ts',content:Buffer.from('// Original\n'),actorKind:'user',actorId:userId})).artifact;
        const content='// '+ 'x'.repeat(11*1024*1024)+'\n';
        const sourceEditUrl=srv.baseUrl+'/api/files/'+source.id+'/edit-source?expectedRevision=1&idempotencyKey=large-source';
        const sourceHeaders={'Content-Type':'text/plain; charset=utf-8',Cookie:client.cookieHeader,'x-csrf-token':decodeURIComponent(client.csrfToken)};
        const saved=await fetch(sourceEditUrl,{method:'POST',headers:sourceHeaders,body:content});
        expect(saved.status).toBe(200);
        const savedBlob=svc.getRevisionContentBlob(userId,source.id,2);
        expect(fs.readFileSync(savedBlob.blobPath,'utf8')===content).toBe(true);
        evidence.push({kind:'large-source-save',bytes:Buffer.byteLength(content),revision:2});
        const selection=await svc.readRange(userId,source.id,{startLine:1,endLine:1,targetHashes:true});
        expect(selection).toMatchObject({startLine:1,endLine:1,occurrenceIndex:0,duplicateCount:1});
        expect(selection.expectedSnippetHash).toMatch(/^[0-9a-f]{64}$/);
        evidence.push({kind:'large-source-selection',bytes:Buffer.byteLength(content),revision:2});
      }
      await page.setViewportSize({width:vp.width,height:vp.height});
      const useProductBuild=group.name==='pptx';
      if(!useProductBuild){
        await page.route(url=>url.origin==='http://127.0.0.1:4174'&&url.pathname.startsWith('/api/'),async route=>{
          const request=route.request(),url=new URL(request.url());
          // Transport actual authenticated requests to the isolated Fastify server.
          // No API payload or response is mocked; test authentication is scoped to this server.
          const response=await route.fetch({url:srv.baseUrl+url.pathname+url.search,headers:{
            ...request.headers(),cookie:client.cookieHeader,
            ...(client.csrfToken?{'x-csrf-token':decodeURIComponent(client.csrfToken)}:{})
          },timeout:90000});
          await route.fulfill({response});
        });
      }
      const artifacts:Record<string,Awaited<ReturnType<typeof svc.createArtifact>>['artifact']>={};
      for(const item of groupCases){
        artifacts[item.kind]=(await svc.createArtifact({userId,scopeKind:'chat',chatId,relPath:item.filename,content:fs.readFileSync(path.join(fixtureDir!,item.filename)),actorKind:'user',actorId:userId})).artifact;
      }
      expect(svc.getCapabilities(userId,artifacts[groupCases[0].kind].id).runtimeProfile).toBe(profile==='full'?'full_runtime':'compact_doc_runtime');
      if(useProductBuild){
        // B03: Verify PPTX editing SSIM/MAE and post-delete 0-ghosting directly on the real production build (web/dist served by srv.baseUrl).
        const now=Date.now();
        srv.ctx.db.createMessage({
          id:'pr3a-real-pptx-msg',
          chatId,
          userId,
          clientMessageId:null,
          role:'assistant',
          contentText:'Real-file PPTX artifact attached for production-build visual integrity verification.',
          thoughtsText:'',
          toolCalls:[],
          attachments:[],
          artifactIds:groupCases.map(c=>artifacts[c.kind].id),
          status:'completed',
          runId:null,
          errorMessage:null,
          createdAt:now,
          updatedAt:now,
        });
        await page.goto(srv.baseUrl);
        await page.getByLabel('ユーザー名').fill('pr3a-real');
        await page.getByLabel('パスワード').fill('password123');
        await page.getByRole('button',{name:'ログイン'}).click();
        await page.locator('.header-bar').waitFor({state:'visible',timeout:15000});
        if(vp.project==='iphone-webkit'){
          const menuBtn=page.locator('.header-left button').first();
          if(await menuBtn.isVisible())await menuBtn.click();
        }
        await page.locator('.sidebar .chat-item',{hasText:'PR3A Real Files'}).first().click();
      }else{
        await page.addInitScript(records=>{
          const kind=new URLSearchParams(location.search).get('kind')??'';
          (window as Window&{__pr3aFixtureArtifact?:unknown}).__pr3aFixtureArtifact=records[kind];
        },artifacts);
      }
      for(const item of groupCases){
        try{await test.step(item.kind,async()=>{
          const artifact=artifacts[item.kind];
          if(useProductBuild){
            const pill=page.locator('.artifact-pill',{hasText:item.filename}).first();
            await pill.waitFor({state:'visible',timeout:15000});
            await pill.click();
          }else{
            await page.goto(base+'?kind='+item.kind);
          }
          await expect(page.getByRole('dialog',{name:item.filename})).toBeVisible({timeout:30000});
          const record:Record<string,unknown>={kind:item.kind,artifactId:artifact.id,beforeRevision:artifact.revision};
          if(item.kind==='pdf'){
            await expect(page.locator('canvas').first()).toBeVisible({timeout:30000});
            await page.getByRole('button',{name:'ナビゲーション',exact:true}).click();
            await page.getByRole('button',{name:'検索',exact:true}).click();
            await page.getByRole('searchbox',{name:'PDF全文検索'}).fill('Wide second page');
            await page.getByRole('button',{name:'検索実行'}).click();
            await page.getByRole('button',{name:/ページ 2 Wide second page/}).click();
            await expect(page.locator('.pdf-page-indicator')).toContainText('2 / 2');
            await page.getByRole('button',{name:'本文',exact:true}).click();
            await expect(page.getByRole('textbox',{name:'ページ本文'})).toHaveValue('Wide second page');
            await page.locator('.pdf-navigation-panel').getByRole('button',{name:'閉じる',exact:true}).click();
            await expect(page.locator('.pdf-page-indicator')).toContainText('2 / 2');
            const secondPageVisible=()=>page.locator('.pdf-page-slot[data-page-number="2"]').evaluate(el=>{
              const a=el.getBoundingClientRect(),b=el.closest('.pdf-canvas-scroll')!.getBoundingClientRect();
              return Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>Math.min(a.height,b.height)*0.4;
            });
            await expect.poll(secondPageVisible).toBe(true);
            // Scroll without a pointer or wheel input (as with native
            // scrollbar/accessibility navigation). A settled jump must not
            // pin the page indicator indefinitely.
            const pdfScroll=page.locator('.pdf-canvas-scroll');
            // Page two can already fit at the top at auto scale. Create real
            // scroll travel before exercising scrollbar navigation.
            for(let step=0;step<6&&await pdfScroll.evaluate(el=>el.scrollTop<=2);step++){
              await page.getByRole('button',{name:'拡大',exact:true}).click();
              await page.locator('.pdf-nav-group').getByRole('button',{name:'前',exact:true}).click();
              await page.locator('.pdf-nav-group').getByRole('button',{name:'次',exact:true}).click();
            }
            await expect.poll(()=>pdfScroll.evaluate(el=>el.scrollTop)).toBeGreaterThan(2);
            await page.locator('.pdf-canvas-scroll').evaluate(el=>{el.scrollTop=0});
            await expect(page.locator('.pdf-page-indicator')).toContainText('1 / 2');
            await page.locator('.pdf-nav-group').getByRole('button',{name:'次',exact:true}).click();
            await expect(page.locator('.pdf-page-indicator')).toContainText('2 / 2');
            await page.getByRole('button',{name:'拡大',exact:true}).click();
            const scale=await page.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale');
            await page.getByRole('button',{name:'依頼',exact:true}).click();
            await expect(page.locator('.pdf-page-indicator')).toContainText('2 / 2');
            await expect.poll(secondPageVisible).toBe(true);
            await page.getByRole('button',{name:'ページを対象にする'}).click();
            await expect(page.locator('.workspace-selection')).toContainText('ページ 2');
            record.page=2;record.zoom=scale;
          }else{
            if(item.kind==='markdown'){
              await page.getByRole('button',{name:'目次',exact:true}).click();
              await page.getByRole('navigation',{name:'文書目次'}).getByRole('button',{name:'Notes',exact:true}).click();
              await page.getByRole('textbox',{name:'検索',exact:true}).fill('Original text');
              await page.getByRole('button',{name:'次の一致',exact:true}).click();
              await expect.poll(()=>page.evaluate(()=>window.getSelection()?.toString())).toBe('Original text');
              await page.getByRole('textbox',{name:'検索',exact:true}).fill('');
            }
            await page.getByRole('button',{name:'編集',exact:true}).click({timeout:30000});
            if(item.kind==='markdown'||item.kind==='code'){
              const editor=page.getByRole('textbox',{name:'ソース'});
              await expect(editor).toBeEditable({timeout:30000});
              await editor.focus();await page.getByRole('button',{name:'全選択',exact:true}).click();await page.keyboard.insertText(item.updated);
              await expect.poll(()=>page.locator('.cm-line').allTextContents()).toEqual(item.updated.split('\n'));
            }else if(item.kind==='xlsx'||item.kind==='csv'){
              if(item.kind==='csv'){
                const grid=page.getByRole('grid',{name:'表データ'});
                await page.getByRole('gridcell',{name:'B2',exact:true}).click({timeout:30000});
                await grid.press('ArrowRight');await grid.press('ArrowDown');
                await expect(page.locator('.workspace-cell-address')).toHaveText('B2');
                await expect(page.getByRole('gridcell',{name:'C2',exact:true})).toHaveCount(0);
                await page.getByRole('textbox',{name:'表全体を検索'}).fill('Apple');
                await page.getByRole('button',{name:'次の一致',exact:true}).click();
                await expect(page.locator('.workspace-cell-address')).toHaveText('A2');
                await page.getByRole('textbox',{name:'表全体を検索'}).fill('');
              }
              if(item.kind==='xlsx'){
                const jump=page.getByRole('textbox',{name:'セル範囲へ移動'});
                const navigationMenu=page.getByRole('button',{name:'その他の表の移動操作'});
                await expect(jump.or(navigationMenu).first()).toBeVisible();
                if(!await jump.isVisible())await navigationMenu.click();
                const search=page.getByRole('textbox',{name:'シート全体を検索'});
                await search.fill('Beyond old grid window');
                await page.getByRole('button',{name:'次の一致',exact:true}).click();
                await expect(page.locator('.workspace-cell-address')).toHaveText('U51');
                await search.fill('');
                await expect(page.getByRole('gridcell',{name:'U51',exact:true})).toHaveText('Beyond old grid window',{timeout:30000});
                await jump.fill('A1');await jump.press('Enter');
                await expect(page.locator('.workspace-cell-address')).toHaveText('A1');
              }
              await page.getByRole('gridcell',{name:'A1',exact:true}).click({timeout:30000});
              await page.getByRole('textbox',{name:'数式・セル値'}).fill(item.updated);
              if(item.kind==='xlsx'){
                await expect(page.getByRole('gridcell',{name:'B1',exact:true})).toHaveText('84');
                await expect(page.getByRole('gridcell',{name:'C1',exact:true})).toHaveText('61',{timeout:30000});
                await page.getByRole('button',{name:'太字',exact:true}).click();
                await expect(page.getByRole('button',{name:'太字',exact:true})).toHaveAttribute('aria-pressed','true');
                const italic=page.getByRole('button',{name:'斜体',exact:true});
                await openCommand(page,italic);
                await italic.click();
                const alignment=page.getByRole('combobox',{name:'セルの配置',exact:true});
                await expect(alignment).toBeVisible();
                await alignment.selectOption('right');
              }
            }else if(item.kind==='docx'){
              await openCommand(page,page.getByRole('button',{name:'見出し一覧',exact:true}));
              await page.getByRole('button',{name:'見出し一覧',exact:true}).click();
              await page.getByRole('navigation',{name:'文書の見出し'}).getByRole('button',{name:'Editing notes'}).click();
              await expect(page.locator('[data-word-block="4"]')).toHaveClass(/selected/);
              await page.getByRole('textbox',{name:'表 3 1行 1列'}).fill('Edited existing table');
              const word=page.getByRole('textbox',{name:'段落 1',exact:true});
              await word.fill(item.updated,{timeout:30000});
              await page.getByRole('button',{name:'段落全選択',exact:true}).click();
              await page.getByRole('button',{name:'太字',exact:true}).click();
              await expect(word.locator('strong')).toHaveText(item.updated);
              const heading=page.getByRole('combobox',{name:'見出しレベル',exact:true});
              await openCommand(page,heading);
              await heading.selectOption('3');
              await page.getByRole('combobox',{name:'リスト形式',exact:true}).selectOption('decimal');
              const mixed=page.getByRole('textbox',{name:'段落 2',exact:true});
              await mixed.click();
              await page.getByRole('button',{name:'段落全選択',exact:true}).click();
              await page.getByRole('button',{name:'下線',exact:true}).click();
              await expect(mixed.locator('strong')).toHaveText('Keep ');
              await expect(mixed.locator('em')).toHaveText('formatting');
              await expect(page.getByText('書式・埋め込み要素を保持')).toBeVisible();
              if(vp.width===1280||vp.width===375){
                const addParagraph=page.getByRole('button',{name:'段落を追加',exact:true}),addTable=page.getByRole('button',{name:'表を追加',exact:true});
                await openCommand(page,addParagraph);await addParagraph.click();
                await page.getByRole('textbox',{name:'追加段落',exact:true}).fill('First appended');
                await openCommand(page,addTable);await addTable.click();
                await page.getByRole('button',{name:'行を追加',exact:true}).click();
                await page.getByRole('button',{name:'列を追加',exact:true}).click();
                await page.getByRole('textbox',{name:'追加表 2 3行 3列',exact:true}).fill('Third row and column');
                await openCommand(page,addParagraph);await addParagraph.click();
                await page.getByRole('textbox',{name:'追加段落 3',exact:true}).fill('Last appended');
                // Revising the first draft must not reorder it after later insertions.
                await page.getByRole('textbox',{name:'追加段落',exact:true}).fill('First appended revised');
              }
            }else{
              const invalid=await client.request('POST','/api/files/'+artifact.id+'/render-draft-slide',{expectedRevision:1,pageIndex:0,operation:{op:'replace_source',content:'invalid'}});
              expect(invalid.status).toBe(400);
              const stale=await client.request('POST','/api/files/'+artifact.id+'/render-draft-slide',{expectedRevision:999,pageIndex:0,operation:{op:'pptx.add_shape',slidePart:'ppt/slides/slide1.xml',kind:'rectangle',text:'Never saved',boundsPt:[10,10,100,50]}});
              expect(stale.status).toBe(409);
              // A large slide index is a valid request shape: revision conflict
              // is checked before resolving slide identity, not an arbitrary UI cap.
              const highIndex=await client.request('POST','/api/files/'+artifact.id+'/render-draft-slide',{expectedRevision:999,pageIndex:501,operation:{op:'pptx.reorder_slide',index:501,toIndex:502}});
              expect(highIndex.status).toBe(409);
              const largerTable=await client.request('POST','/api/files/'+artifact.id+'/render-draft-slide',{expectedRevision:999,pageIndex:0,operation:{op:'pptx.add_table',slidePart:'ppt/slides/slide1.xml',boundsPt:[10,10,100,50],rows:Array.from({length:21},()=>Array(11).fill(''))}});
              expect(largerTable.status).toBe(409);
              expect(srv.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(1);
              const before=await svc.renderPng(userId,artifact.id,{pageIndex:0});
              record.beforeVisual=await capturePptx(page,info,before.png,'pptx-before');
              // Record Overlap bbox before moving so we can verify 0-ghosting in its vacated strip
              const moveStageBox=await page.locator('[data-slide-canvas="true"]').boundingBox();
              const overlapBtnPre=page.getByRole('button',{name:'Overlap',exact:true});
              const overlapBoxPre=await overlapBtnPre.boundingBox();
              await overlapBtnPre.click();
              await overlapBtnPre.press('Shift+ArrowRight');
              await overlapBtnPre.press('Shift+ArrowRight');
              await page.getByRole('button',{name:'Title',exact:true}).click();
              const textInput=page.getByRole('textbox',{name:'図形テキスト',exact:true});
              await page.getByRole('button',{name:'Title',exact:true}).press('F2');
              const canvasText=page.getByRole('textbox',{name:'キャンバス内の図形テキスト'});
              await canvasText.fill(item.updated);
              await canvasText.press('Escape');
              expect((await textInput.boundingBox())!.width).toBeGreaterThanOrEqual(90);
              const handle=page.getByRole('button',{name:'選択要素をリサイズ',exact:true});
              await expect(handle).toBeVisible();
              await handle.press('ArrowRight');
              await openCommand(page,page.getByRole('button',{name:'太字',exact:true}));
              await page.getByRole('button',{name:'太字',exact:true}).click();
              // Await actual worker output for the unsaved text; no document mutation yet.
              await expect(page.locator('[data-slide-canvas]')).toHaveAttribute('data-preview-ready','true',{timeout:90000});
              expect(srv.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(1);
              await expect.poll(()=>page.locator('[data-slide-canvas] img').evaluateAll(imgs=>imgs.length===6&&imgs.every(img=>(img as HTMLImageElement).complete&&(img as HTMLImageElement).naturalWidth>0))).toBe(true);
              const style=await page.addStyleTag({content:'.workspace-shape-hit,.workspace-resize-handle{visibility:hidden!important}'});
              try{await page.locator('[data-slide-canvas]').screenshot({path:info.outputPath('pptx-draft-canvas.png'),scale:'device'});}finally{await style.evaluate(el=>el.remove())}
              if(moveStageBox&&overlapBoxPre){
                record.movedOverlapVacated={stage:moveStageBox,orig:overlapBoxPre};
              }
            }
            await expect(page.getByRole('button',{name:'保存',exact:true})).toBeEnabled();
            await page.getByRole('button',{name:'拡大',exact:true}).click();
            const zoom=await page.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale');
            await page.screenshot({path:info.outputPath('real-'+item.kind+'-editing.png')});
            await page.getByRole('button',{name:'保存',exact:true}).click();
            await expect(page.locator('.workspace-status')).toContainText('バージョン 2',{timeout:90000});
            await expect(page.locator('.workspace-status')).toContainText('保存済み');
            const next=srv.ctx.db.getArtifact(userId,artifact.id)!;
            expect(next.revision).toBe(2);
            expect(next.sha256).not.toBe(artifact.sha256);
            expect(await page.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale')).toBe(zoom);
            await expect(page.getByRole('button',{name:'編集',exact:true})).toHaveAttribute('aria-pressed','true');
            record.afterRevision=next.revision;record.zoom=zoom;
            if(item.kind==='markdown'||item.kind==='code'){
              const pinned=svc.getRevisionContentBlob(userId,artifact.id,2);
              expect(fs.readFileSync(pinned.blobPath,'utf8')).toBe(item.updated);
              await expect.poll(()=>page.locator('.cm-line').allTextContents()).toEqual(item.updated.split('\n'));
            }else if(item.kind==='xlsx'){
              expect(await svc.readRange(userId,artifact.id,{sheetId:'1',rangeA1:'A1:B1'})).toMatchObject({cells:[{address:'A1',value:'42',bold:true,italic:true,horizontal:'right'},{address:'B1',formula:'A1*2'}]});
            }else if(item.kind==='csv'){
              expect(await svc.readRange(userId,artifact.id,{startRow:0,endRow:1,startCol:0,endCol:1})).toMatchObject({rows:[['Updated item','Quantity'],['Apple','7']]});
            }else if(item.kind==='docx'){
              const result=await svc.readRange(userId,artifact.id,{start:0,count:3});
              expect(result).toMatchObject({blocks:[{text:item.updated,marks:{bold:true},headingLevel:3,listType:'decimal'},{text:'Keep formatting',uiRuns:[{text:'Keep ',bold:true,underline:true},{text:'formatting',italic:true,underline:true}]},{text:'Edited existing table'}]});
              if(vp.width===1280||vp.width===375){
                const added=await svc.readRange(userId,artifact.id,{start:0,count:40}) as {blocks:Array<{type:string;text:string}>};
                expect(added.blocks.filter(block=>block.type!=='sectPr').slice(-3)).toMatchObject([{type:'p',text:'First appended revised'},{type:'tbl',text:expect.stringContaining('Third row and column')},{type:'p',text:'Last appended'}]);
              }
            }else{
              const r=await svc.readRange(userId,artifact.id,{part:'ppt/slides/slide1.xml'});
              expect(r).toMatchObject({shapes:expect.arrayContaining([{text:item.updated,name:'Title'},{name:'Overlap'}, {name:'Basic 61'},{name:'Grouped diagram'},{name:'Attached image'},{name:'Native table'}].map(shape=>expect.objectContaining(shape)))});
              const after=await svc.renderPng(userId,artifact.id,{pageIndex:0});
              // Restore fit for the comparison, without altering the saved file.
              await page.getByRole('button',{name:'画面に合わせる'}).click();
              record.afterVisual=await capturePptx(page,info,after.png,'pptx-after');
              const draftVisual=comparePng(info.outputPath('pptx-draft-canvas.png'),info.outputPath('pptx-after-reference.png'));
              expect(draftVisual.ssim,'Unsaved sprite preview vs final saved slide').toBeGreaterThanOrEqual(.95);
              expect(draftVisual.mae).toBeLessThanOrEqual(5);
              record.draftVisual=draftVisual;
              // Verify vacated bbox strip from moved Overlap shape has 0 ghosting against saved LibreOffice render
              const movedInfo=record.movedOverlapVacated as {stage:{x:number;y:number;width:number;height:number};orig:{x:number;y:number;width:number;height:number}}|undefined;
              if(movedInfo){
                const actualAfter=decodePng(fs.readFileSync(info.outputPath('pptx-after-canvas.png')));
                const expectedAfter=decodePng(fs.readFileSync(info.outputPath('pptx-after-reference.png')));
                const sx=actualAfter.width/Math.max(1,movedInfo.stage.width);
                const sy=actualAfter.height/Math.max(1,movedInfo.stage.height);
                const movedVacatedMetrics=computeRegionMetrics(actualAfter,expectedAfter,{
                  x:(movedInfo.orig.x-movedInfo.stage.x)*sx,
                  y:(movedInfo.orig.y-movedInfo.stage.y)*sy,
                  width:Math.max(6,20*sx*(movedInfo.stage.width/720)),
                  height:movedInfo.orig.height*sy,
                });
                expect(movedVacatedMetrics.mae,'Vacated strip after moving Overlap must have 0 ghosting').toBeLessThanOrEqual(4);
                record.movedVacatedMetrics=movedVacatedMetrics;
              }
            }
            await page.getByRole('button',{name:'依頼',exact:true}).click({timeout:30000});
            if(item.kind==='markdown'||item.kind==='code'){
              const editor=page.getByRole('textbox',{name:'ソース'});
              await expect.poll(()=>page.locator('.cm-line').allTextContents()).toEqual(item.updated.split('\n'));
              await page.getByRole('button',{name:'全選択',exact:true}).click();
              await page.getByRole('button',{name:'選択行を対象にする'}).click();
            }else if(item.kind==='xlsx'||item.kind==='csv'){
              await page.getByRole('gridcell',{name:'A1',exact:true}).click({timeout:30000});
              await page.getByRole('button',{name:'セルを対象にする'}).click();
            }else if(item.kind==='docx'){
              await page.getByText(item.updated,{exact:true}).click({timeout:30000});
              await page.getByRole('button',{name:'選択段落を対象にする'}).click();
            }else{
              await page.getByRole('button',{name:'Title',exact:true}).click({timeout:60000});
              await page.getByRole('button',{name:'要素を対象にする'}).click();
            }
          }
          await page.getByRole('textbox',{name:'変更内容'}).fill('Change this selected target');
          await page.getByRole('button',{name:'依頼を追加'}).click();
          await expect(page.locator('.workspace-request-item')).toContainText('Change this selected target');
          const requests=srv.ctx.editRequestService.listRequests(userId,chatId,{artifactId:artifact.id});
          expect(requests).toHaveLength(1);
          expect((await srv.ctx.editRequestService.resolveRequestTarget(requests[0])).status).toBe('resolved');
          if(item.kind==='pptx'){
            const request=requests[0];
            expect(request.regionImageBlobSha256).toBeNull();
            expect((await client.request('POST',`/api/chats/${chatId}/edit-requests/send-batch`,{
              requestIds:[request.id],clientMessageId:crypto.randomUUID(),
            })).status).toBe(200);
            const target=await srv.ctx.editRequestService.getForAgent(userId,chatId,request.id);
            expect(target).toMatchObject({status:'sent',targetRevision:request.baseRevision,
              reResolution:{status:'resolved',resolvedCoords:{pageIndex:expect.any(Number),shapeId:request.selector.shapeId}}});
            expect(target.regionImagePngBase64).toEqual(expect.any(String));
            const region=decodePng(Buffer.from(target.regionImagePngBase64!,'base64'));
            expect(region.width).toBeGreaterThan(1);
            expect(region.height).toBeGreaterThan(1);
          }
          record.pin=requests[0].selector;
          await page.screenshot({path:info.outputPath('real-'+item.kind+'-pin.png')});
          evidence.push(record);
          await page.evaluate(()=>{document.documentElement.dataset.theme='dark'});
          const viewportFits=await page.getByRole('dialog',{name:item.filename}).evaluate(dialog=>{
            const rect=dialog.getBoundingClientRect();
            return rect.left>=-1&&rect.right<=window.innerWidth+1;
          });
          expect(viewportFits).toBe(true);
          const clipped=await page.locator('.workspace-header,.workspace-commandbar').evaluateAll(bars=>bars.flatMap(bar=>
            Array.from(bar.querySelectorAll('button')).filter(button=>button.clientWidth>0&&button.scrollWidth>button.clientWidth+2)
              .map(button=>button.textContent?.trim()??'')));
          expect(clipped).toEqual([]);
          await page.screenshot({path:info.outputPath('real-'+item.kind+'-dark.png')});
          await page.evaluate(()=>{document.documentElement.dataset.theme='light'});

          if(item.kind==='pdf'){
            if(vp.width===1280){
              const pinMeta=await svc.readRange(userId,artifact.id,{targetMetadata:true,pageIndex:1,rectPt:'[2,3,0,0]'});
              const source=pinMeta.target as {pageCount:number;pageContentHash:string;regionDigest:string};
              const selector={kind:'pdf_pin',baseRevision:artifact.revision,pageIndex:1,xPt:2,yPt:3,
                expectedPageCount:source.pageCount,expectedPageContentHash:source.pageContentHash,expectedRegionDigest:source.regionDigest};
              const resolution=await svc.resolveTargetOnArtifact(userId,artifact.id,selector);
              expect(resolution).toMatchObject({status:'resolved',resolvedCoords:{xPt:2,yPt:3,rectPt:[2,3,0,0]}});
              const png=await withPdfFixtureDiagnostics(()=>svc.renderTargetRegion(userId,artifact.id,artifact.revision!,selector,resolution));
              expect(png).not.toBeNull();
              const crop=decodePng(png!);
              expect(crop.width).toBeGreaterThan(1);expect(crop.height).toBeGreaterThan(1);
              expect(crop.width).toBeLessThan(200);expect(crop.height).toBeLessThan(200);
              evidence.push({kind:'pdf-pin-crop',width:crop.width,height:crop.height});
            }
            await page.getByRole('combobox',{name:'PDF の選択方法'}).selectOption('region');
            const region=page.getByRole('button',{name:'ページ 2の範囲',exact:true});
            await region.focus();await region.press('Enter');await region.press('ArrowRight');await region.press('ArrowDown');await region.press('Enter');
            await expect(page.locator('.workspace-selection')).toContainText('領域',{timeout:60000});
            await page.getByRole('textbox',{name:'変更内容'}).fill('Review PDF region');
            await page.getByRole('button',{name:'依頼を追加'}).click();
            await expect(page.locator('.workspace-request-item')).toHaveCount(2);
            const regionRequest=srv.ctx.editRequestService.listRequests(userId,chatId,{artifactId:artifact.id}).find(request=>request.selector.kind==='pdf_region');
            expect(regionRequest?.selector).toMatchObject({expectedPageContentHash:expect.stringMatching(/^[0-9a-f]{64}$/),expectedRegionDigest:expect.stringMatching(/^[0-9a-f]{64}$/)});
            expect((await srv.ctx.editRequestService.resolveRequestTarget(regionRequest!)).status).toBe('resolved');
            evidence.push({kind:'pdf-region',selector:regionRequest!.selector});
            await page.screenshot({path:info.outputPath('real-pdf-region.png')});
            await page.getByRole('combobox',{name:'PDF の選択方法'}).selectOption('page');
            await page.getByRole('button',{name:'ナビゲーション',exact:true}).click();
            await page.getByRole('button',{name:'本文',exact:true}).click();
            const textBox=page.getByRole('textbox',{name:'ページ本文'});
            await expect(textBox).toHaveValue('Wide second page');
            await expect(page.getByRole('button',{name:'選択本文を対象にする'})).toHaveCount(0);
            await page.locator('.pdf-navigation-panel').getByRole('button',{name:'閉じる',exact:true}).click();
            await page.getByRole('combobox',{name:'PDF の選択方法'}).selectOption('pin');
            const pinTarget=page.getByRole('button',{name:'ページ 2のピン位置',exact:true});
            await pinTarget.focus();await pinTarget.press('Enter');
            await expect(page.locator('.workspace-selection')).toContainText('ピン');
            await page.getByRole('textbox',{name:'変更内容'}).fill('Review pinned PDF location');
            await page.getByRole('button',{name:'依頼を追加'}).click();
            await expect(page.locator('.workspace-request-item')).toHaveCount(3);
            const pinRequest=srv.ctx.editRequestService.listRequests(userId,chatId,{artifactId:artifact.id}).find(request=>request.selector.kind==='pdf_pin');
            expect(pinRequest?.selector).toMatchObject({kind:'pdf_pin',pageIndex:1});
            expect((await srv.ctx.editRequestService.resolveRequestTarget(pinRequest!)).status).toBe('resolved');
            evidence.push({kind:'pdf-pin',selector:pinRequest!.selector});
            await page.screenshot({path:info.outputPath('real-pdf-pin.png')});
          }

          if(item.kind==='csv'&&(vp.width===1280||vp.width===375)){
            // A second, independent native cell target; edit one draft and
            // remove the other. Do not pretend a saved draft has been sent.
            await page.getByRole('gridcell',{name:'B1',exact:true}).click();
            await page.getByRole('button',{name:'セルを対象にする'}).click();
            await page.getByRole('textbox',{name:'変更内容'}).fill('Change column label');
            await page.getByRole('button',{name:'依頼を追加'}).click();
            const items=page.locator('.workspace-request-item');
            await expect(items).toHaveCount(2);
            await items.filter({hasText:'Change column label'}).getByRole('button',{name:'上へ',exact:true}).click();
            await expect(items.first()).toContainText('Change column label');
            const first=items.filter({hasText:'Change this selected target'});
            await first.getByRole('button',{name:'指示を修正'}).click();
            await first.getByRole('textbox',{name:'依頼の修正'}).fill('Revised cell instruction');
            // The instruction is now an editable value, not stable DOM text.
            await items.filter({has:page.getByRole('textbox',{name:'依頼の修正'})}).getByRole('button',{name:'修正を保存'}).click();
            await expect(items.filter({hasText:'Revised cell instruction'})).toBeVisible();
            await items.filter({hasText:'Change column label'}).getByRole('button',{name:'削除',exact:true}).click();
            await expect(items).toHaveCount(1);
            expect(srv.ctx.editRequestService.listRequests(userId,chatId,{artifactId:artifact.id})).toMatchObject([{instruction:'Revised cell instruction',status:'draft'}]);
            evidence.push({kind:'multiple-target-drafts',count:2,edited:true,reordered:true,deleted:true});
            await page.getByRole('button',{name:'編集',exact:true}).click();
            await page.getByRole('gridcell',{name:'A1',exact:true}).click();
            const structureAction=page.getByRole('combobox',{name:'表の編集操作',exact:true});
            await openCommand(page,structureAction);
            await structureAction.selectOption('insert_row');
            await page.getByRole('button',{name:'適用',exact:true}).click();
            await page.getByRole('textbox',{name:'数式・セル値'}).fill('New row');
            await page.getByRole('gridcell',{name:'A2',exact:true}).click();
            await expect(page.getByRole('textbox',{name:'数式・セル値'})).toHaveValue('Updated item');
            await page.getByRole('textbox',{name:'数式・セル値'}).fill('Edited after insertion');
            await page.getByRole('button',{name:'保存',exact:true}).click();
            await expect(page.locator('.workspace-status')).toContainText('バージョン 3');
            expect(await svc.readRange(userId,artifact.id,{startRow:0,endRow:2,startCol:0,endCol:1})).toMatchObject({
              rows:[['New row',''],['Edited after insertion','Quantity'],['Apple','7']],
            });
            evidence.push({kind:'grid-edit-after-structure',revision:3});
          }
          if(item.kind==='markdown'&&(vp.width===1280||vp.width===375)){
            await page.getByRole('button',{name:'その他の操作',exact:true}).click();
            await page.getByRole('button',{name:'エクスポート',exact:true}).click();
            await page.getByRole('button',{name:'HTML',exact:true}).click();
            const exported=page.getByRole('link',{name:/\.html をダウンロード$/});
            await expect(exported).toBeVisible();
            const href=await exported.getAttribute('href');
            expect(href).toContain('download=1');
            const response=await client.request('GET',href!);
            expect(response.status).toBe(200);
            evidence.push({kind:'workspace-export',targetFormat:'html'});
          }
          if(item.kind==='xlsx'&&(vp.width===1280||vp.width===375)){
            await page.getByRole('button',{name:'編集',exact:true}).click();
            const structureAction=page.getByRole('combobox',{name:'表の編集操作',exact:true});
            await openCommand(page,structureAction);
            await structureAction.selectOption('xlsx.add_sheet');
            await page.getByRole('textbox',{name:'シート名',exact:true}).fill('New sheet');
            await page.getByRole('button',{name:'適用',exact:true}).click();
            const activeSheet=()=>vp.width===375
              ? expect(page.getByRole('combobox',{name:'シート',exact:true}).locator('option:checked')).toHaveText('New sheet')
              : expect(page.getByRole('button',{name:'New sheet',exact:true})).toHaveAttribute('aria-pressed','true');
            await activeSheet();
            const gridCell=(addr:string)=>page.getByRole('gridcell',{name:addr,exact:true});
            const formulaBar=page.getByRole('textbox',{name:'数式・セル値'});
            const editCell=async(addr:string,value:string)=>{
              await gridCell(addr).click();
              await expect(formulaBar).toBeEditable();
              await formulaBar.fill(value);
            };
            const selectSheet=async(name:string)=>{
              if(vp.width===375)await page.getByRole('combobox',{name:'シート',exact:true}).selectOption({label:name});
              else await page.getByRole('button',{name,exact:true}).click();
            };
            await editCell('A1','5');
            await editCell('B1','=Sheet1!$A$1+A1');
            await selectSheet('Sheet1');
            await editCell('D1',"='New sheet'!B1");
            await gridCell('A1').click();
            for(const action of ['insert_row','insert_col']){
              await openCommand(page,structureAction);
              await structureAction.selectOption(action);
              await page.getByRole('button',{name:'適用',exact:true}).click();
            }
            await editCell('B2','11');
            await expect(gridCell('C2')).toHaveText('22',{timeout:30000});
            await expect(gridCell('E2')).toHaveText('16');
            await gridCell('C2').click();
            await expect(formulaBar).toHaveValue('=B2*2');
            await selectSheet('New sheet');
            await gridCell('B1').click();
            await expect(formulaBar).toHaveValue('=Sheet1!$B$2+A1',{timeout:30000});
            await expect(gridCell('B1')).toHaveText('16');
            await expect(gridCell('B1')).toHaveAttribute('data-formula-preview','true');
            await page.screenshot({path:info.outputPath('real-xlsx-draft-sheet.png')});
            await page.getByRole('button',{name:'保存',exact:true}).click();
            await expect(page.locator('.workspace-status')).toContainText('バージョン 3');
            await activeSheet();
            const workbook=await svc.getStructure(userId,artifact.id) as {sheets:{id:string;name:string}[]};
            const saved=workbook.sheets.find(sheet=>sheet.name==='New sheet');
            expect(saved).toBeDefined();
            expect(await svc.readRange(userId,artifact.id,{sheetId:saved!.id,rangeA1:'A1'})).toMatchObject({
              cells:[{address:'A1',value:'5'}],
            });
            evidence.push({kind:'xlsx-edit-draft-sheet',revision:3});
          }
          if(item.kind==='code'&&(vp.width===1280||vp.width===375)){
            // Actual server revision change delivered through the harness's
            // same prop update as the workspace would receive from App.
            // The PR3B launch-path/WebSocket integration remains a separate gate.
            await page.getByRole('button',{name:'編集',exact:true}).click();
            const editor=page.getByRole('textbox',{name:'ソース'});
            await page.getByRole('button',{name:'全選択',exact:true}).click();
            const local='export const localDraft = 123;';
            await page.keyboard.insertText(local);
            await expect.poll(()=>page.locator('.cm-line').allTextContents()).toEqual([local]);
            const zoomBefore=await page.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale');
            const remoteText='export const remoteUpdate = 456;\n';
            const remote=await svc.editArtifact({userId,artifactId:artifact.id,expectedRevision:2,operations:[{op:'replace_source',content:remoteText}],actorKind:'ai',actorId:'pr3a-test-agent'});
            expect(remote.artifact.revision).toBe(3);
            await page.evaluate(next=>(window as Window&{__pr3aApplyArtifactUpdate?:(a:ArtifactRecord)=>void}).__pr3aApplyArtifactUpdate?.(next),remote.artifact as unknown as ArtifactRecord);
            await expect(page.locator('.workspace-status')).toContainText('バージョン 3');
            await expect(page.locator('.workspace-conflict-banner')).toBeVisible();
            await expect.poll(()=>page.locator('.cm-line').allTextContents()).toEqual([local]);
            expect(await page.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale')).toBe(zoomBefore);
            await expect(page.getByRole('button',{name:'編集',exact:true})).toHaveAttribute('aria-pressed','true');
            await page.getByRole('button',{name:'保存',exact:true}).click();
            const conflict=page.getByRole('alertdialog',{name:'編集の競合'});
            await expect(conflict).toBeVisible();
            expect(fs.readFileSync(svc.getRevisionContentBlob(userId,artifact.id,3).blobPath,'utf8')).toBe(remoteText);
            await conflict.getByRole('button',{name:'変更を保持'}).click();
            await expect.poll(()=>page.locator('.cm-line').allTextContents()).toEqual([local]);
            await page.getByRole('button',{name:'保存',exact:true}).click();
            page.once('dialog',dialog=>void dialog.accept());
            await conflict.getByRole('button',{name:'最新を読み直す'}).click();
            await expect.poll(()=>page.locator('.cm-line').allTextContents()).toEqual(remoteText.split('\n'));
            expect(srv.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(3);
            evidence.push({kind:'live-revision-conflict',revision:3,draftPreserved:true,zoomPreserved:true,remotePreserved:true});
            await page.getByRole('button',{name:'その他の操作',exact:true}).click();
            await page.getByRole('button',{name:'バージョン履歴',exact:true}).click();
            const latestHistory=page.locator('.workspace-check').filter({has:page.getByText('バージョン 3（現在）',{exact:true})});
            await latestHistory.getByRole('button',{name:'差分',exact:true}).click();
            await expect(latestHistory.locator('pre')).toContainText('remoteUpdate');
            const original=page.locator('.workspace-check').filter({has:page.getByText('バージョン 1',{exact:true})});
            await original.getByRole('button',{name:'プレビュー',exact:true}).click();
            const baseSource=fs.readFileSync(svc.getRevisionContentBlob(userId,artifact.id,1).blobPath,'utf8');
            await expect(original.locator('pre')).toHaveText(baseSource);
            await page.screenshot({path:info.outputPath('real-code-history.png')});
            page.once('dialog',dialog=>void dialog.accept());
            await original.getByRole('button',{name:'復元',exact:true}).click();
            await expect(page.locator('.workspace-status')).toContainText('バージョン 4');
            expect(fs.readFileSync(svc.getRevisionContentBlob(userId,artifact.id,4).blobPath,'utf8')).toBe(baseSource);
            evidence.push({kind:'history-preview-restore',sourceRevision:1,restoredRevision:4});
          }
          if(item.kind==='pptx'){
            await page.getByRole('button',{name:'編集',exact:true}).click();
            const select=page.getByRole('combobox',{name:'スライド編集操作'});
            let revision=2;
            const stageStructural=async(op:string,configure:()=>Promise<void>)=>{
              await openCommand(page,select);
              await expect(select).toBeEnabled({timeout:90000});
              await select.selectOption(op);await configure();
              await page.getByRole('button',{name:'適用',exact:true}).click();

            };
            const saveStructural=async(op:string,configure:()=>Promise<void>,renderIndex:number,editDraft?:()=>Promise<void>)=>{
              await stageStructural(op,configure);
              await editDraft?.();
              await expect(page.locator('[data-slide-canvas]')).toHaveAttribute('data-preview-ready','true',{timeout:90000});
              const scene=await readySlide(page);
              await expect(scene.locator('[data-layer-kind="background"]')).toBeVisible();
              await expect(scene.locator('[data-layer-kind="draft-shape"]')).toHaveCount(0);
              expect(srv.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(revision);
              const previewPath=info.outputPath(op.replace('.','-')+'-draft-'+revision+'.png');
              const chrome=await page.addStyleTag({content:'.workspace-shape-hit,.workspace-resize-handle{visibility:hidden!important}'});
              try{await scene.screenshot({path:previewPath,scale:'device'});}finally{await chrome.evaluate(el=>el.remove())}
              await page.getByRole('button',{name:'保存',exact:true}).click();revision++;
              await expect(page.locator('.workspace-status')).toContainText('バージョン '+revision,{timeout:90000});
              await expect(page.locator('.workspace-status')).toContainText('保存済み');
              await readySlide(page);
              const rendered=await svc.renderPng(userId,artifact.id,{pageIndex:renderIndex});
              const expectedPath=info.outputPath(op.replace('.','-')+'-saved-'+revision+'.png');
              fs.writeFileSync(expectedPath,rendered.png);
              const visual=comparePng(previewPath,expectedPath);
              expect(visual.ssim).toBeGreaterThanOrEqual(.95);expect(visual.mae).toBeLessThanOrEqual(5);
              evidence.push({kind:'pptx-structural',op,revision,visual});
            };
            await saveStructural('pptx.add_shape',async()=>{
              await page.getByRole('textbox',{name:'追加図形テキスト'}).fill('Added by editor');
            },0,async()=>{
              const newShape=page.locator('.workspace-shape-hit[data-shape-id^="pptx-structure:"]');
              await expect(newShape).toHaveClass(/selected/);
              await newShape.press('ArrowRight');
              await page.getByRole('textbox',{name:'図形テキスト'}).fill('Edited before saving');
            });
            expect(await svc.readRange(userId,artifact.id,{part:'ppt/slides/slide1.xml'})).toMatchObject({shapes:expect.arrayContaining([expect.objectContaining({text:'Edited before saving'})])});
            // The extended native structure operations are covered on both
            // Chromium and WebKit; the basic addition runs at all five sizes.
            if(vp.width===1280||vp.width===375){
              // Verify removing a shape leaves 0 residual ghost in its vacated bbox against the saved slide
              const overlapBtn=page.getByRole('button',{name:'Overlap',exact:true});
              const sceneBox=await page.locator('[data-slide-canvas="true"]').boundingBox();
              const overlapBox=await overlapBtn.boundingBox();
              await overlapBtn.click();
              page.once('dialog',d=>void d.accept());
              await saveStructural('pptx.remove_shape',async()=>{},0);
              if(sceneBox&&overlapBox){
                const afterRemovePath=info.outputPath('pptx-after-remove-shape.png');
                const style=await page.addStyleTag({content:'.workspace-shape-hit,.workspace-resize-handle{visibility:hidden!important}'});
                try{await page.locator('[data-slide-canvas="true"]').screenshot({path:afterRemovePath,scale:'device'});}finally{await style.evaluate(el=>el.remove())}
                const savedAfterRemove=await svc.renderPng(userId,artifact.id,{pageIndex:0});
                const actualRm=decodePng(fs.readFileSync(afterRemovePath));
                const expectedRm=decodePng(savedAfterRemove.png);
                const sx=actualRm.width/Math.max(1,sceneBox.width),sy=actualRm.height/Math.max(1,sceneBox.height);
                const vacatedMetrics=computeRegionMetrics(actualRm,expectedRm,{
                  x:(overlapBox.x-sceneBox.x)*sx,y:(overlapBox.y-sceneBox.y)*sy,
                  width:overlapBox.width*sx,height:overlapBox.height*sy,
                });
                expect(vacatedMetrics.mae,'Vacated bbox after removing Overlap must have 0 ghosting').toBeLessThanOrEqual(4);
                evidence.push({kind:'pptx-remove-ghost-check',vacatedMetrics});
              }
              await stageStructural('pptx.add_table',async()=>{await page.getByRole('textbox',{name:'追加表 1行 1列'}).fill('Table cell')});
              await saveStructural('pptx.add_image',async()=>{await page.getByLabel('スライド画像ファイル').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGO8VKHLQA3ARBVTRg0aNWjUoFGDRg0aNYgiAACvzQGn6yar6wAAAABJRU5ErkJggg==','base64')})},0);
              await saveStructural('pptx.add_slide',async()=>{},0,async()=>{
                await expect(page.getByRole('button',{name:'スライド 2',exact:true})).toHaveAttribute('aria-pressed','true');
                const canvas=page.locator('[data-slide-canvas]');
                const draftSlide=await canvas.getAttribute('data-slide-id');
                expect(draftSlide).toMatch(/^pptx-structure:/);
                await stageStructural('pptx.add_shape',async()=>{
                  await page.getByRole('textbox',{name:'追加図形テキスト'}).fill('On the draft slide');
                });
                await page.getByRole('textbox',{name:'図形テキスト'}).fill('Edited on the draft slide');
                await stageStructural('pptx.reorder_slide',async()=>{
                  await page.getByRole('spinbutton',{name:'移動先スライド'}).fill('1');
                });
                await expect(canvas).toHaveAttribute('data-slide-id',draftSlide!);
                await expect(page.getByRole('button',{name:'スライド 1',exact:true})).toHaveAttribute('aria-pressed','true');
                await expect(page.getByRole('textbox',{name:'図形テキスト'})).toHaveValue('Edited on the draft slide');
              });
              const structure=await svc.getStructure(userId,artifact.id);
              const slideList=structure.slides as Array<{part:string}>;
              expect(slideList).toHaveLength(2);
              await expect(page.getByRole('button',{name:'スライド 1',exact:true})).toHaveAttribute('aria-pressed','true');
              expect(await svc.readRange(userId,artifact.id,{part:slideList[0].part})).toMatchObject({
                shapes:expect.arrayContaining([expect.objectContaining({text:'Edited on the draft slide'})]),
              });
              page.once('dialog',d=>void d.accept());
              await saveStructural('pptx.remove_slide',async()=>{},0);
              expect((await svc.getStructure(userId,artifact.id)).slides).toHaveLength(1);
              await page.getByRole('button',{name:'Native table',exact:true}).click();
              const table=page.getByRole('group',{name:'Native table のセル'});
              await table.getByRole('textbox',{name:'2行 2列'}).fill('38');
              await expect(page.locator('[data-slide-canvas]')).toHaveAttribute('data-preview-ready','true',{timeout:90000});
              await page.screenshot({path:info.outputPath('pptx-existing-table-edit.png')});
              await page.getByRole('button',{name:'保存',exact:true}).click();revision++;
              await expect(page.locator('.workspace-status')).toContainText('バージョン '+revision,{timeout:90000});
              expect(await svc.readRange(userId,artifact.id,{part:'ppt/slides/slide1.xml'})).toMatchObject({
                shapes:expect.arrayContaining([expect.objectContaining({name:'Native table',tableRows:[
                  [{text:'Metric',editable:true},{text:'Value',editable:true}],
                  [{text:'Count',editable:true},{text:'38',editable:true}],
                ]})]),
              });
            }
          }
        })}catch(error){
          const failure=item.kind+': '+(error instanceof Error?error.message:String(error));
          failures.push(failure);
          console.error(failure);
          await page.screenshot({path:info.outputPath('failed-'+item.kind+'.png')}).catch(()=>{});
        }
      }
      expect(failures,'Independent actual-file failures').toEqual([]);
    }finally{
      fs.writeFileSync(info.outputPath('real-file-evidence.json'),JSON.stringify({profile,group:group.name,viewport:vp,results:evidence,failures},null,2));
      await page.unrouteAll({behavior:'wait'});
      await srv.cleanup();
    }
  });
  }
}

test('Base ChatUI opens DOCX, XLSX and PDF and creates targets without the document runtime',async({page},info)=>{
  test.skip(info.project.name!=='pc-chromium'||!fixtureDir);
  const server=await createTestServer({installDocRuntime:'off',sandboxMode:'off',allowUnsandboxedDocWorkers:false});
  try{
    const client=new TestApiClient(server.baseUrl);
    const signup=await client.request<{user:{id:string}}>('POST','/api/auth/register',{username:'pr3a-base',displayName:'Base ChatUI',password:'password123'});
    const userId=signup.data.user.id,chatId='pr3a-base-chat';
    const workspaceDir=fs.mkdtempSync(path.join(server.dataRoot,'base-office-'));
    server.ctx.db.createChat({id:chatId,userId,projectId:null,title:'Office files',workspaceDir,modelId:'',effortValue:'',projectContextVersion:0});
    await page.route(url=>url.origin==='http://127.0.0.1:4174'&&url.pathname.startsWith('/api/'),async route=>{
      const url=new URL(route.request().url());
      await route.fulfill({response:await route.fetch({url:server.baseUrl+url.pathname+url.search,headers:{
        ...route.request().headers(),cookie:client.cookieHeader,'x-csrf-token':decodeURIComponent(client.csrfToken),
      }})});
    });
    const artifacts:Record<string,ArtifactRecord>={};
    for(const kind of ['docx','xlsx','pdf']){
      const filename='sample.'+kind;
      artifacts[kind]=(await server.ctx.artifactService.createArtifact({
        userId,scopeKind:'chat',chatId,relPath:filename,content:fs.readFileSync(path.join(fixtureDir!,filename)),actorKind:'user',actorId:userId,
      })).artifact;
    }
    await page.addInitScript(artifacts=>{
      const kind=new URLSearchParams(location.search).get('kind')??'';
      (window as Window&{__pr3aFixtureArtifact?:unknown}).__pr3aFixtureArtifact=artifacts[kind];
    },artifacts);
    for(const kind of ['docx','xlsx','pdf']){
      await page.goto(base+'?kind='+kind);
      await expect(page.getByRole('dialog',{name:'sample.'+kind})).toBeVisible();
      await expect(page.getByRole('button',{name:'編集',exact:true})).toHaveCount(0);
      if(kind==='docx'){
        await page.getByRole('button',{name:'読取表示',exact:true}).click();
        await expect(page.locator('.docx-preview')).toContainText('Keep table');
      }
      if(kind==='xlsx'){
        await expect(page.getByRole('gridcell',{name:'A1',exact:true})).toHaveText('7');
        await expect(page.getByRole('gridcell',{name:'B1',exact:true})).toHaveText('未評価');
      }
      await page.getByRole('button',{name:'依頼',exact:true}).click();
      if(kind==='docx'){
        await page.getByText('Introduction',{exact:true}).click();
        await page.getByRole('button',{name:'選択段落を対象にする'}).click();
      }else if(kind==='xlsx'){
        await page.getByRole('gridcell',{name:'A1',exact:true}).click();
        await page.getByRole('button',{name:'セルを対象にする'}).click();
      }else{
        await page.getByRole('button',{name:'ナビゲーション',exact:true}).click();
        await page.getByRole('button',{name:'本文',exact:true}).click();
        const textBox=page.getByRole('textbox',{name:'ページ本文'});
        await expect(textBox).toHaveValue('First page');
        await page.locator('.pdf-navigation-panel').getByRole('button',{name:'閉じる',exact:true}).click();
        await page.getByRole('button',{name:'ページを対象にする'}).click();
        await expect(page.locator('.workspace-selection')).toContainText('ページ 1');
      }
      await page.getByRole('textbox',{name:'変更内容'}).fill('Review the selection');
      await page.getByRole('button',{name:'依頼を追加'}).click();
      await expect(page.locator('.workspace-request-item')).toContainText('Review the selection');
      const [request]=server.ctx.editRequestService.listRequests(userId,chatId,{artifactId:artifacts[kind].id});
      expect((await server.ctx.editRequestService.resolveRequestTarget(request)).status).toBe('resolved');
    }
  }finally{await server.cleanup()}
});

test('Compact Doc Runtime executes Office/PDF workers while rejecting Full-only headless web render at runtime',async({},info)=>{
  test.skip(info.project.name!=='pc-chromium'||!runtime||!fixtureDir);
  const server=await createTestServer({docRuntimeDir:runtime!,installDocRuntime:'compact',sandboxMode:'off',allowUnsandboxedDocWorkers:true,docWorkerBudget:2});
  try{
    const client=new TestApiClient(server.baseUrl);
    const signup=await client.request<{user:{id:string}}>('POST','/api/auth/register',{username:'pr3a-compact',displayName:'Compact Runtime',password:'password123'});
    expect(signup.status).toBe(201);
    const userId=signup.data.user.id,chatId='pr3a-compact-chat';
    const workspaceDir=fs.mkdtempSync(path.join(server.dataRoot,'compact-delta-'));
    server.ctx.db.createChat({id:chatId,userId,projectId:null,title:'Compact Delta',workspaceDir,modelId:'',effortValue:'',projectContextVersion:0});
    const svc=server.ctx.artifactService;
    const docx=(await svc.createArtifact({userId,scopeKind:'chat',chatId,relPath:'sample.docx',content:fs.readFileSync(path.join(fixtureDir!,'sample.docx')),actorKind:'user',actorId:userId})).artifact;
    const html=(await svc.createArtifact({userId,scopeKind:'chat',chatId,relPath:'page.html',content:Buffer.from('<!doctype html><html><body><h1>Compact</h1></body></html>','utf8'),actorKind:'user',actorId:userId})).artifact;
    // 1) Capability advertisement distinguishes Compact-permitted Office worker vs Full-only headless web render
    const docxCaps=svc.getCapabilities(userId,docx.id);
    expect(docxCaps.directEditUiSupported).toBe(true);
    expect(docxCaps.operations.find(o=>o.operation==='render_png')?.availability).toBe('supported');
    const htmlCaps=svc.getCapabilities(userId,html.id);
    expect(htmlCaps.directEditUiSupported).toBe(true);
    expect(htmlCaps.operations.find(o=>o.operation==='render_png')?.availability).toBe('disabled_by_resource_tier');
    // 2) Real runtime execution: Compact DOCX render_png succeeds via LibreOffice/pdftoppm worker and produces valid PNG bytes
    const renderedDocx=await svc.renderPng(userId,docx.id,{pageIndex:0});
    expect(renderedDocx.png.length).toBeGreaterThan(100);
    expect(renderedDocx.png.subarray(0,4).equals(Buffer.from([0x89,0x50,0x4e,0x47]))).toBe(true);
    // 3) Real runtime rejection: Full-only HTML render_png is rejected with 422 disabled_by_resource_tier
    const htmlRenderRes=await client.request<{error?:string;details?:{availability?:string}}>('GET',`/api/files/${html.id}/render`);
    expect(htmlRenderRes.status).toBe(422);
    expect(htmlRenderRes.data.error).toBe('UNSUPPORTED_OPERATION');
    expect(htmlRenderRes.data.details?.availability).toBe('disabled_by_resource_tier');
  }finally{await server.cleanup()}
});

