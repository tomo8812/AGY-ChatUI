import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticPng} from './fixtures/syntheticAssets.js';

test('Markdown local images align with their paragraph and file aliases open the same artifact without a virtual button frame',async({page})=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try {
    const username='markdown_image_actor';
    const {client,userId}=await registerAndSeedAgy(app,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Markdown image'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id;
    const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:'sample.png',content:buildSyntheticPng(128,80),actorKind:'ai'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'markdown-image-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:'画像の見本\n\n![見本](sample.png)\n\n前 [資料を見る](sample.png) と [別の名前](sample.png) 後',thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const image=page.locator('.assistant-markdown .md-inline-img');
    await expect(image).toHaveCount(1);
    await expect.poll(()=>image.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(128);
    const geo=await image.evaluate(el=>{const image=el as HTMLImageElement, rect=el.getBoundingClientRect(), parent=el.parentElement!.getBoundingClientRect();const style=getComputedStyle(image);return {left:rect.left-parent.left,width:rect.width,height:rect.height,parentWidth:parent.width,border:style.borderWidth,maxHeight:style.maxHeight,marginLeft:style.marginLeft};});
    expect(Math.abs(geo.left)).toBeLessThan(1);
    expect(geo.parentWidth-geo.width).toBeGreaterThan(30);
    expect(geo.width).toBeLessThan(134);
    expect(geo.height).toBeLessThan(86);
    expect(geo.border).toBe('1px');
    expect(geo.maxHeight).toBe('420px');
    expect(geo.marginLeft).toBe('0px');
    const aliases=page.locator('.assistant-markdown .workspace-file-link');
    await expect(aliases).toHaveCount(2);
    for(const alias of await aliases.all()){
      expect(await alias.evaluate(el=>{const css=getComputedStyle(el);return {height:el.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(el.parentElement!).lineHeight),before:getComputedStyle(el,'::before').content,after:getComputedStyle(el,'::after').content,border:css.borderWidth};})).toEqual(expect.objectContaining({before:'none',after:'none',border:'0px'}));
      expect(await alias.evaluate(el=>el.getBoundingClientRect().height-parseFloat(getComputedStyle(el.parentElement!).lineHeight))).toBeLessThan(2);
    }
    await aliases.first().click();
    const viewer=page.getByRole('dialog',{name:'sample.png',exact:true});
    await expect(viewer).toBeVisible();
    await page.locator('dialog:has(> .artifact-workspace-modal)').press('Escape');
    await expect(viewer).not.toBeVisible();
    await aliases.last().click();
    await expect(viewer).toBeVisible();
  } finally {await app.cleanup();}
});
