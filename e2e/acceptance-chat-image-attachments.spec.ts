import {expect,test,type Locator} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness';
import {buildSyntheticPng} from './fixtures/syntheticAssets';
import type {AttachmentRef} from '../web/src/types';

test('sent images use a separate aspect-preserving thumbnail or square grid above the message; staged images precede input',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const username='image_attachments',{client,userId}=await registerAndSeedAgy(server,username);
    await client.request('PATCH','/api/preferences',{theme:'dark'});
    const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Image attachments'});
    for(const count of [1,2,3,9]){
      const attachments:AttachmentRef[]=[];
      for(let i=0;i<count;i++){
        const {artifact}=await server.ctx.artifactService.createArtifact({userId,chatId:chat.id,scopeKind:'chat',relPath:`image-${count}-${i}.png`,content:buildSyntheticPng(i%2?180:100,i%2?100:180),actorKind:'user'});
        attachments.push({artifactId:artifact.id,filename:artifact.filename,mimeType:artifact.mimeType,sizeBytes:artifact.sizeBytes,relPath:artifact.relPath,previewKind:artifact.previewKind});
      }
      const now=Date.now()+count;
      server.ctx.db.createMessage({id:'image-group-'+count,chatId:chat.id,userId,clientMessageId:null,role:'user',
        contentText:'画像 '+count+' 枚',thoughtsText:'',toolCalls:[],attachments,artifactIds:[],
        status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    }
    await page.goto(server.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await expect(page.locator('.user-message-images')).toHaveCount(4);
    for(const count of [1,2,3,9]){
      const row=page.locator('.msg-row.user').filter({has:page.getByText('画像 '+count+' 枚',{exact:true})});
      const grid=row.getByRole('group',{name:'添付画像'});
      await expect(grid.getByRole('button')).toHaveCount(count);
      await grid.scrollIntoViewIfNeeded();
      await expect.poll(()=>grid.locator('img').evaluateAll(imgs=>imgs.every(img=>(img as HTMLImageElement).naturalWidth>0))).toBe(true);
      const dimensions=await row.evaluate(el=>{
        const g=el.querySelector<HTMLElement>('.user-message-images')!,b=el.querySelector<HTMLElement>('.user-bubble')!;
        const gr=g.getBoundingClientRect(),br=b.getBoundingClientRect(),rr=el.getBoundingClientRect();
        const items=Array.from(g.querySelectorAll('button'),v=>{const r=v.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}});
        return {above:gr.bottom<=br.top,aligned:Math.abs(gr.right-br.right)<=1,within:gr.left>=rr.left-1&&gr.right<=rr.right+1,items};
      });
      expect(dimensions).toMatchObject({above:true,aligned:true,within:true});
      if(count===1)expect(dimensions.items[0].h/dimensions.items[0].w).toBeCloseTo(1.8,1);
      else for(const item of dimensions.items)expect(Math.abs(item.w-item.h)).toBeLessThanOrEqual(1);
      if(count===9){
        expect(new Set(dimensions.items.map(i=>Math.round(i.x))).size).toBe(3);
        expect(new Set(dimensions.items.map(i=>Math.round(i.y))).size).toBe(3);
      }
    }
    await page.getByRole('button',{name:'image-9-0.png',exact:true}).click();
    const viewer=page.getByRole('dialog',{name:'image-9-0.png',exact:true});
    await expect(viewer.locator('.workspace-image-preview')).toBeVisible();
    await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(viewer).toHaveCount(0);
    await page.locator('.composer-box input[type=file]').setInputFiles([
      {name:'staged-a.png',mimeType:'image/png',buffer:buildSyntheticPng(100,180)},
      {name:'staged-b.png',mimeType:'image/png',buffer:buildSyntheticPng(180,100)},
    ]);
    const staged=page.getByRole('group',{name:'送信前の添付ファイル'});
    await expect(staged.locator('.staged-image-item')).toHaveCount(2);
    const top=await staged.boundingBox(),field=await page.getByRole('textbox',{name:'メッセージ',exact:true}).boundingBox();
    expect(top!.y+top!.height).toBeLessThanOrEqual(field!.y+1);
    await staged.getByRole('button',{name:'staged-a.png を添付から除外'}).click();
    await expect(staged.locator('.staged-image-item')).toHaveCount(1);
    const composer=page.locator('.composer-box');
    await composer.getByRole('textbox',{name:'メッセージ',exact:true}).fill('添付の送信');
    await composer.getByRole('button',{name:'送信',exact:true}).click();
    const sent=page.locator('.msg-row.user').filter({has:page.getByText('添付の送信',{exact:true})});
    await expect(sent.getByRole('button',{name:'staged-b.png'})).toBeVisible();
    await expect(sent.getByRole('button',{name:'staged-a.png'})).toHaveCount(0);
  }finally{await server.cleanup()}
});
