// AGY product acceptance: use its real HTTP server, user-owned artifact and
// protected revision bytes. Native OS share UI is simulated, not claimed.
import {expect, test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
test('iPhone WebKit: image save preserves original and the open conversation',async ({page},info)=>{
  test.skip(info.project.name!=='iphone-webkit','Apple file action; desktop keeps download.');
  const app=await createTestServer({installDocRuntime:'off'});
  try {
    const username='image_save_owner';
    const {client,userId}=await registerAndSeedAgy(app,username,'local-image-save');
    const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'画像を保存'});
    const filename='save-sample.png';
    // Browser-generated neutral test pixels only, no real photos.
    const image=Buffer.from(await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=256;c.height=144;
      const g=c.getContext('2d')!;g.fillStyle='#dce8df';g.fillRect(0,0,c.width,c.height);
      g.fillStyle='#547e71';g.beginPath();g.moveTo(0,144);g.lineTo(105,45);g.lineTo(187,144);g.fill();
      g.fillStyle='#2c514b';g.beginPath();g.moveTo(81,144);g.lineTo(188,53);g.lineTo(256,124);g.lineTo(256,144);g.fill();
      g.fillStyle='#edc690';g.beginPath();g.arc(183,31,13,0,Math.PI*2);g.fill();
      return c.toDataURL('image/png').split(',')[1];
    }),'base64');
    const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId:chat.id,scopeKind:'chat',relPath:filename,content:image,actorKind:'ai'});
    const now=Date.now();app.ctx.db.createMessage({id:'image-save-demo',chatId:chat.id,userId,clientMessageId:null,role:'assistant',
      contentText:'保存の動作を確認するための画像です。\n\n['+filename+']('+filename+')',thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false});
      Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{ throw new Error('unexpected'); }});
    });
    await page.goto(app.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill(username);await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const fileLink=page.locator('.workspace-file-link').filter({hasText:filename}).first();
    if(!await fileLink.isVisible()) {
      await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
      await page.locator('.sidebar .chat-item').filter({hasText:'画像を保存'}).first().click();
    }
    await fileLink.click();const workspace=page.getByRole('dialog',{name:filename,exact:true});
    await expect(workspace).toBeVisible();
    const save=workspace.getByRole('link',{name:'ダウンロード',exact:true}).first();
    const chatURL=page.url(),href=await save.getAttribute('href');
    expect(new URL(href!,chatURL).searchParams.get('rev')).toBe(String(artifact.revision));expect(await save.getAttribute('data-agy-download-mime')).toBe('image/png');
    const fetched=page.waitForResponse(resp=>resp.url()===new URL(href!,chatURL).href);
    await save.click();const response=await fetched;
    expect(response.status()).toBe(200);expect(response.headers()['content-type']).toBe('application/octet-stream');
    expect(await response.body()).toEqual(image);
    const panel=page.getByRole('dialog',{name:'画像を保存',exact:true});
    await expect(panel).toBeVisible();await expect(panel.getByText('画像を長押しして保存できます。')).toBeVisible();
    await expect(panel.getByRole('button',{name:'共有・保存'})).toHaveCount(0);
    await expect.poll(()=>panel.locator('img').evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(256);
    await info.attach('AGY-WebKit-画像を閉じずに保存',{body:await page.screenshot({path:info.outputPath('01-inline.png')}),contentType:'image/png'});
    await panel.getByRole('button',{name:'閉じる'}).click();await expect(panel).toHaveCount(0);await expect(workspace).toBeVisible();expect(page.url()).toBe(chatURL);
    await save.click();await expect(panel).toBeVisible();await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);await expect(workspace).toBeVisible();expect(page.url()).toBe(chatURL);
    await page.evaluate(()=>{
      Object.defineProperty(navigator,'canShare',{value:()=>true,configurable:true});
      Object.defineProperty(navigator,'share',{configurable:true,value:async({files}:ShareData)=>{
        const file=files![0];
        document.documentElement.dataset.testImageShare=file.name+':'+file.type+':'+file.size;
        throw new DOMException('cancel','AbortError');
      }});
    });
    await save.click();await expect(panel.getByRole('button',{name:'共有・保存'})).toBeVisible();
    expect(await page.locator('html').getAttribute('data-test-image-share')).toBeNull();
    await info.attach('AGY-WebKit-画像共有の明示操作',{body:await page.screenshot({path:info.outputPath('02-share.png')}),contentType:'image/png'});
    await panel.getByRole('button',{name:'共有・保存'}).click();await expect(panel).toHaveCount(0);
    expect(await page.locator('html').getAttribute('data-test-image-share')).toBe(filename+':image/png:'+image.byteLength);
    expect(page.url()).toBe(chatURL);await expect(workspace).toBeVisible();
    await workspace.getByRole('button',{name:'閉じる',exact:true}).click();await expect(fileLink).toBeVisible();
    await info.attach('AGY-WebKit-同じ会話に戻る',{body:await page.screenshot({path:info.outputPath('03-return.png')}),contentType:'image/png'});
  } finally {await app.cleanup();}
});
