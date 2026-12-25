import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticDocx,buildSyntheticPdf,buildSyntheticPng} from './fixtures/syntheticAssets.js';
import {downloadArtifact,installTestFileShare} from './helpers/downloadArtifact.js';
import JSZip from 'jszip';

test('all viewer formats share original files without navigating away on Apple touch browsers',async({page},testInfo)=>{
  test.setTimeout(120_000);
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='apple_file_save_actor',{client,userId}=await registerAndSeedAgy(app,username);
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Original downloads'});
    const chatId=chat.data.chat.id,now=Date.now();
    const zip=new JSZip();zip.file('sample.txt','archive bytes');
    const archive=await zip.generateAsync({type:'nodebuffer'});
    const files=[
      ['paper.pdf',buildSyntheticPdf([{width:600,height:800}])],
      ['paper.docx',buildSyntheticDocx()],
      ['slides.pptx',archive],['sheet.xlsx',archive],['attachment.zip',archive],
      ['source.txt',Buffer.from('Keep the original bytes.')],
      ['page.html',Buffer.from('<html><body>Document</body></html>')],
      ['picture.png',buildSyntheticPng(64,48)],
    ] as const;
    const ids:string[]=[];
    for(const [name,bytes] of files){
      const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content:bytes,actorKind:'ai'});
      ids.push(artifact.id);
    }
    app.ctx.db.createMessage({id:'apple-file-save-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:files.map(([name])=>`[${name}](${name})`).join('\n\n'),thoughtsText:'',toolCalls:[],attachments:[],artifactIds:ids,status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    if(testInfo.project.name==='iphone-webkit')await page.addInitScript(()=>Object.defineProperty(navigator,'standalone',{configurable:true,value:true}));
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);await page.getByLabel('パスワード').fill('password123');await page.getByRole('button',{name:'ログイン',exact:true}).click();
    for(const [name,bytes] of files){
      await page.locator('.assistant-markdown .workspace-file-link').filter({hasText:name}).click();
      const viewer=page.getByRole('dialog',{name,exact:true});await expect(viewer).toBeVisible();
      const link=viewer.locator('.workspace-header').getByRole('link',{name:'ダウンロード',exact:true});
      await expect(link).toHaveAttribute('download',name);
      expect(await downloadArtifact(page,link,name)).toEqual(bytes);
      await expect(viewer).toBeVisible();
      if(name==='source.txt'&&testInfo.project.name==='iphone-webkit'){
        const url=page.url();await installTestFileShare(page);
        const panel=page.locator('dialog.agy-file-save');
        for(const failure of ['NotAllowedError','AbortError']){
          await page.evaluate(f=>{(window as any).__agyShareFailure=f;},failure);
          await link.click();await expect(panel).toBeVisible();
          await expect(panel.locator('img')).toBeHidden();
          await panel.getByRole('button',{name:'共有・保存',exact:true}).click();
          if(failure==='AbortError')await expect(panel).toHaveCount(0);
          else{await expect(panel.getByRole('status')).toContainText('共有できませんでした');await panel.getByRole('button',{name:'閉じる',exact:true}).click();}
          await expect(viewer).toBeVisible();await expect(page).toHaveURL(url);
        }
        await page.evaluate(()=>{(window as any).__agyShareSupported=false;});
        await link.click();await expect(panel.getByRole('status')).toContainText('共有・保存できません');
        await expect(panel.getByRole('button',{name:'共有・保存',exact:true})).toBeHidden();
        await panel.getByRole('button',{name:'閉じる',exact:true}).click();
        await page.route('**/api/files/'+ids[5]+'/content?**',route=>{
          const url=new URL(route.request().url());return url.searchParams.has('download')?route.fulfill({status:401,contentType:'application/json',body:'{"error":"UNAUTHORIZED"}'}):route.continue();
        });
        await link.click();await expect(panel.getByRole('status')).toContainText('取得できませんでした');
        await panel.getByRole('button',{name:'閉じる',exact:true}).click();
        await expect(page).toHaveURL(url);
      }
      await viewer.getByRole('button',{name:'閉じる',exact:true}).click();await expect(viewer).toHaveCount(0);
    }
  }finally{await app.cleanup();}
});
