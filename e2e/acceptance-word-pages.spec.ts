import {expect,test,type Locator,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import JSZip from 'jszip';
import {PNG} from 'pngjs';
import {beginViewerComposerPaintAudit,expectOpaqueViewerComposerDuringMotion} from './helpers/viewerComposerPaint.js';
import {createTestServer, registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticDocx,buildSyntheticPdf} from './fixtures/syntheticAssets.js';

/** Verify the actual composited browser pixels, plus their form's paint and
 * hit ownership. A solid computed CSS color alone cannot catch WebKit layers
 * that remain transparent after the parent or dock has animated. */
async function expectPaintedComposer(page:Page,viewer:Locator,path:string){
  const form=viewer.locator('.request-dock .composer-box');
  await expect(form).toBeVisible();
  await expect.poll(()=>form.evaluate(el=>{
    for(let owner:Element|null=el;owner;owner=owner.parentElement)
      if(Number(getComputedStyle(owner).opacity)<.999)return false;
    return true;
  })).toBe(true);
  const info=await form.evaluate(el=>{
    const r=el.getBoundingClientRect(),css=getComputedStyle(el),ctx=document.createElement('canvas').getContext('2d')!;
    ctx.fillStyle=css.backgroundColor;ctx.fillRect(0,0,1,1);
    const rgba=Array.from(ctx.getImageData(0,0,1,1).data);
    const points=[[r.left+r.width*.72,r.top+20],[r.left+r.width*.70,r.top+36],[r.left+r.width*.50,r.top+20]]
      .map(([x,y])=>({x:Math.round(x),y:Math.round(y),owns:el.contains(document.elementFromPoint(x,y))}));
    return {rgba,points,token:css.getPropertyValue('--composer-surface').trim(),dock:getComputedStyle(el.closest('.request-dock')!).backgroundColor};
  });
  expect(info.rgba[3]).toBe(255);
  expect(info.points.every(p=>p.owns)).toBe(true);
  expect(info.token).not.toContain('color-mix');
  expect(info.dock).toBe('rgba(0, 0, 0, 0)');
  const screenshot=PNG.sync.read(await page.screenshot({path,scale:'css'}));
  for(const {x,y} of info.points){
    const offset=(y*screenshot.width+x)*4;
    expect(Array.from(screenshot.data.subarray(offset,offset+3))).toEqual(info.rgba.slice(0,3));
  }
}

async function multiPageDocx(){
  const doc=await JSZip.loadAsync(buildSyntheticDocx()),part='word/document.xml';
  const xml=await doc.file(part)!.async('string');
  const additional=Array.from({length:3},(_,i)=>'<w:p><w:r><w:br w:type="page"/></w:r></w:p>'+
    Array.from({length:20},(_,j)=>'<w:p><w:r><w:t>Word document page '+i+' paragraph '+j+'</w:t></w:r></w:p>').join('')).join('');
  doc.file(part,xml.replace('<w:sectPr>',additional+'<w:sectPr>'));
  return doc.generateAsync({type:'nodebuffer'});
}

async function expectPagesOnly(viewer:Locator){
  await expect(viewer.getByRole('button',{name:/読取表示|本文を開く|^ページ表示$/})).toHaveCount(0);
  await expect(viewer.locator('.docx-preview,.workspace-word')).toHaveCount(0);
}

for(const theme of ['light','dark'] as const){
  test(`Word uses page rendering only, including conversion and preview failures (${theme})`,async({page},testInfo)=>{
    test.setTimeout(180_000);
    const app=await createTestServer({installDocRuntime:'off'});
    try{
      const {client,userId}=await registerAndSeedAgy(app,'word_page_actor');
      await client.request('PATCH','/api/preferences',{theme,hapticFeedback:true,notifyOnResponse:false});
      const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Word page viewer'});
      const chatId=chat.data.chat.id;
      const docx=await multiPageDocx();
      const pdf=buildSyntheticPdf([{width:600,height:800},{width:600,height:800}]);
      const cases=[
        {name:'local.docx',converted:false,conversionFails:false,originalFails:false},
        {name:'converted.docx',converted:true,conversionFails:false,originalFails:false},
        {name:'conversion-unavailable.docx',converted:true,conversionFails:true,originalFails:false},
        {name:'damaged-preview.docx',converted:false,conversionFails:false,originalFails:true},
        {name:'both-unavailable.docx',converted:true,conversionFails:true,originalFails:true},
      ];
      const ids:string[]=[];
      for(const fixture of cases){
        const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:fixture.name,content:docx,actorKind:'ai'});
        ids.push(artifact.id);
        // Keep the real server's artifact metadata, range/pin and download
        // endpoints. Only the document runtime availability and rendition
        // responses are modeled, so CI doesn't need an office installation.
        await page.route('**/api/files/'+artifact.id+'/capabilities',async route=>{
          const response=await route.fetch();
          const data=await response.json();
          data.operations=data.operations.filter((op:any)=>op.operation!=='export:pdf');
          if(fixture.converted)data.operations.push({operation:'export:pdf',availability:'supported',scope:'mcp_and_ui'});
          await route.fulfill({response,json:data});
        });
        await page.route('**/api/files/'+artifact.id+'/content?**',async route=>{
          const query=new URL(route.request().url()).searchParams;
          if(query.has('download'))return route.continue();
          if(query.get('converted')==='pdf'){
            if(fixture.conversionFails)return route.fulfill({status:422,contentType:'application/json',body:JSON.stringify({error:{code:'CONVERSION_UNAVAILABLE',message:'文書のページ表示に失敗しました。'}})});
            return route.fulfill({status:200,contentType:'application/pdf',body:pdf});
          }
          if(fixture.originalFails)return route.fulfill({status:200,contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',body:Buffer.from('not an OOXML archive')});
          return route.continue();
        });
      }
      const now=Date.now();
      app.ctx.db.createMessage({id:'word-page-only',chatId,userId,clientMessageId:null,role:'assistant',
        contentText:cases.map(f=>`[${f.name}](${f.name})`).join('\n\n'),
        thoughtsText:'',toolCalls:[],attachments:[],artifactIds:ids,status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
      const mobile=(page.viewportSize()?.width??1280)<700;
      if(mobile)await page.addInitScript(()=>{
        Object.defineProperty(navigator,'standalone',{configurable:true,value:true});
        const vv=window.visualViewport;if(!vv)return;
        const proto=Object.getPrototypeOf(vv);let crop:{height:number;offsetTop:number;scale:number}|null=null;
        for(const field of ['height','offsetTop','scale'] as const){
          const original=Object.getOwnPropertyDescriptor(proto,field)?.get?.bind(vv);
          Object.defineProperty(vv,field,{configurable:true,get:()=>crop?.[field]??original?.()});
        }
        (window as any).__wordCrop=(v:typeof crop)=>{crop=v;vv.dispatchEvent(new Event('resize'));vv.dispatchEvent(new Event('scroll'))};
      });
      await page.goto(app.baseUrl+'/?chatId='+chatId);
      await page.getByLabel('ユーザー名').fill('word_page_actor');
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button',{name:'ログイン',exact:true}).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
      const chatDraft=page.getByRole('textbox',{name:'メッセージ',exact:true});
      await chatDraft.fill('下書きは保持');
      for(const fixture of cases){
        const convertedResponse=fixture.converted?page.waitForResponse(response=>{
          const url=new URL(response.url());
          return url.pathname==='/api/files/'+ids[cases.indexOf(fixture)]+'/content'&&url.searchParams.get('converted')==='pdf';
        }):null;
        await beginViewerComposerPaintAudit(page);
        await page.locator('.workspace-file-link').filter({hasText:fixture.name}).click();
        const viewer=page.getByRole('dialog',{name:fixture.name,exact:true});
        await expect(viewer).toBeVisible();
        await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
        await expectOpaqueViewerComposerDuringMotion(page,'entrance');
        if(convertedResponse)expect((await convertedResponse).status()).toBe(fixture.conversionFails?422:200);
        if(fixture.originalFails){
          const error=viewer.locator('.shared-preview-unavailable');
          await expect(error).toBeVisible();
          await expect(error).toContainText('プレビューを表示できません');
          await expect(viewer.locator('.docx-wrapper>section,.pdf-page-slot canvas')).toHaveCount(0);
          const original=error.getByRole('link',{name:'ダウンロード',exact:true});
          await expect(original).toHaveAttribute('download',fixture.name);
          const [download]=await Promise.all([page.waitForEvent('download'),original.click()]);
          expect(download.suggestedFilename()).toBe(fixture.name);
          expect(await readFile((await download.path())!)).toEqual(docx);
        }else if(fixture.converted&&!fixture.conversionFails){
          await expect(viewer.locator('.pdf-page-slot canvas').first()).toBeVisible();
          const sheets=viewer.locator('.pdf-page-slot');
          await expect(sheets).toHaveCount(2);
          await sheets.last().scrollIntoViewIfNeeded();
          await expect(sheets.last().locator('canvas')).toBeInViewport();
          await expect(viewer.locator('.pdf-viewer-toolbar,.pdf-navigation-panel')).toHaveCount(0);
        }else{
          const sheets=viewer.locator('.docx-wrapper>section');
          await expect(sheets.first()).toBeVisible();
          await expect(sheets.first()).toContainText('DOCX viewer zoom fixture');
          const ratio=await sheets.first().evaluate(el=>{const r=el.getBoundingClientRect();return r.width/r.height});
          expect(ratio).toBeCloseTo(612/792,1);
          await expect(viewer.locator('.shared-preview-unavailable')).toHaveCount(0);
        }
        await expectPagesOnly(viewer);
        await expect(viewer.getByRole('textbox',{name:'依頼内容',exact:true})).toBeVisible();
        const composer=viewer.locator('.composer-box');
        const surface=await composer.evaluate(el=>{
          const style=getComputedStyle(el),r=el.getBoundingClientRect();
          const sample=document.createElement('canvas').getContext('2d')!;
          sample.fillStyle=style.backgroundColor;sample.fillRect(0,0,1,1);
          return {rgba:Array.from(sample.getImageData(0,0,1,1).data),outline:style.borderTopStyle,
            ownsHit:el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))};
        });
        expect(surface.rgba[3]).toBe(255);
        if(theme==='light')expect(surface.rgba[0]).toBeLessThan(255);
        expect(surface.ownsHit).toBe(true);
        await expectPaintedComposer(page,viewer,testInfo.outputPath(fixture.name+'-'+theme+'.png'));
        if(fixture.name==='local.docx'||fixture.name==='converted.docx'){
          const slots=viewer.locator(fixture.converted?'.pdf-page-slot':'.docx-wrapper>section');
          await expect.poll(()=>slots.count()).toBeGreaterThanOrEqual(2);
          const scroll=viewer.locator(fixture.converted?'.pdf-canvas-scroll':'.viewer-zoom-scroll');
          await scroll.evaluate(el=>el.scrollTop=Math.min(400,el.scrollHeight-el.clientHeight));
          await expectPaintedComposer(page,viewer,testInfo.outputPath(fixture.name+'-scroll-'+theme+'.png'));
          const input=viewer.getByRole('textbox',{name:'依頼内容',exact:true});
          await input.fill('確認');
          if(mobile){
            await page.evaluate(h=>(window as any).__wordCrop({height:h,offsetTop:0,scale:1}),page.viewportSize()!.height-300);
            await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.keyboardOwner)).toBe('model');
          }
          await expectPaintedComposer(page,viewer,testInfo.outputPath(fixture.name+'-keyboard-'+theme+'.png'));
          if(mobile)await page.evaluate(()=>(window as any).__wordCrop(null));
          await input.fill('');await input.blur();
          const content=slots.nth(1);
          await content.scrollIntoViewIfNeeded();
          if(mobile)await content.tap({position:{x:30,y:30}});else await content.click({position:{x:30,y:30}});
          await expect(viewer.locator('.request-dock')).toBeHidden();
          await beginViewerComposerPaintAudit(page);
          if(mobile)await content.tap({position:{x:30,y:30}});else await content.click({position:{x:30,y:30}});
          await expect.poll(()=>viewer.locator('.request-dock').evaluate(el=>el.getAnimations().length)).toBe(0);
          await expectOpaqueViewerComposerDuringMotion(page,'reveal');
          await expectPaintedComposer(page,viewer,testInfo.outputPath(fixture.name+'-restored-'+theme+'.png'));
          await scroll.evaluate(el=>el.scrollTop=0);
        }
        if(fixture.name==='local.docx'){
          // Explicit pin selection remains a separate editing/inspection tool,
          // not an alternate reading mode.
          await viewer.getByRole('button',{name:'位置指定',exact:true}).click();
          const paragraph=viewer.locator('[data-word-block="0"]');
          await expect(paragraph).toContainText('DOCX viewer zoom fixture');
          await paragraph.click();
          const confirm=viewer.getByRole('button',{name:'選択段落を対象にする',exact:true});
          await expect(confirm).toBeEnabled();
          await confirm.click();
          await expect(viewer.locator('.workspace-selection')).toContainText('段落 1');
          await expect(viewer.getByRole('button',{name:'解除',exact:true})).toBeVisible();
          await viewer.getByRole('button',{name:'指定を終了',exact:true}).click();
          await expect(viewer.locator('.docx-wrapper>section').first()).toBeVisible();
          await expectPagesOnly(viewer);
        }
        await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
        await expect(viewer).toHaveCount(0);
      }
      await expect(chatDraft).toHaveValue('下書きは保持');
    }finally{await page.close();await app.cleanup();}
  });
}
