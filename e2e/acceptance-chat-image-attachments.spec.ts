import {expect,test,type Locator} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness';
import {buildSyntheticPng,buildSyntheticPdf,buildSyntheticDocx} from './fixtures/syntheticAssets';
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
    await expect(page.locator('.attachment-grid--sent')).toHaveCount(4);
    for(const count of [1,2,3,9]){
      const row=page.locator('.msg-row.user').filter({has:page.getByText('画像 '+count+' 枚',{exact:true})});
      const grid=row.getByRole('group',{name:'添付ファイル'});
      await expect(grid.getByRole('button')).toHaveCount(count);
      await grid.scrollIntoViewIfNeeded();
      await expect.poll(()=>grid.locator('img').evaluateAll(imgs=>imgs.every(img=>(img as HTMLImageElement).naturalWidth>0))).toBe(true);
      const dimensions=await row.evaluate(el=>{
        const g=el.querySelector<HTMLElement>('.attachment-grid--sent')!,b=el.querySelector<HTMLElement>('.user-bubble')!;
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
    await expect(staged.locator('.attachment-tile')).toHaveCount(2);
    const top=await staged.boundingBox(),field=await page.getByRole('textbox',{name:'メッセージ',exact:true}).boundingBox();
    expect(top!.y+top!.height).toBeLessThanOrEqual(field!.y+1);
    await staged.getByRole('button',{name:'staged-a.png を添付から除外'}).click();
    await expect(staged.locator('.attachment-tile')).toHaveCount(1);
    const composer=page.locator('.composer-box');
    await composer.getByRole('textbox',{name:'メッセージ',exact:true}).fill('添付の送信');
    await composer.getByRole('button',{name:'送信',exact:true}).click();
    const sent=page.locator('.msg-row.user').filter({has:page.getByText('添付の送信',{exact:true})});
    await expect(sent.getByRole('button',{name:'staged-b.png'})).toBeVisible();
    await expect(sent.getByRole('button',{name:'staged-a.png'})).toHaveCount(0);
  }finally{await page.close();await server.cleanup()}
});

test('mixed image and file attachments share square tiles, preserve order and the real open/remove/send routes',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const username='mixed_attachment_actor',{client,userId}=await registerAndSeedAgy(server,username);
    const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Mixed attachments'});
    const fixtures=[
      {name:'photo-a.png',mime:'image/png',bytes:buildSyntheticPng(140,90)},
      {name:'report.pdf',mime:'application/pdf',bytes:buildSyntheticPdf([{width:600,height:800}])},
      {name:'very-long-document-file-name-kept-accessible.docx',mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',bytes:buildSyntheticDocx()},
      {name:'photo-b.png',mime:'image/png',bytes:buildSyntheticPng(100,150)},
      {name:'notes.txt',mime:'text/plain',bytes:Buffer.from('Mixed attachment notes')},
    ];
    const attachments:AttachmentRef[]=[];
    for(const file of fixtures){
      const {artifact}=await server.ctx.artifactService.createArtifact({userId,chatId:chat.id,scopeKind:'chat',relPath:file.name,content:file.bytes,actorKind:'user'});
      attachments.push({artifactId:artifact.id,filename:artifact.filename,mimeType:artifact.mimeType,sizeBytes:artifact.sizeBytes,relPath:artifact.relPath,previewKind:artifact.previewKind});
    }
    const now=Date.now();
    server.ctx.db.createMessage({id:'mixed-attachments',chatId:chat.id,userId,clientMessageId:null,role:'user',
      contentText:'混在ファイル',thoughtsText:'',toolCalls:[],attachments,artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    const requested:string[]=[];
    page.on('request',request=>requested.push(new URL(request.url()).pathname));
    await page.goto(server.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const original=page.locator('.msg-row.user').filter({has:page.getByText('混在ファイル',{exact:true})});
    const grid=original.getByRole('group',{name:'添付ファイル'});
    const tiles=grid.locator('.attachment-tile');
    await expect(tiles).toHaveCount(fixtures.length);
    await expect(grid).toHaveAttribute('data-columns','3');
    const dimensions=async(items:Locator)=>items.evaluateAll(els=>els.map(el=>{
      const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,name:el.getAttribute('aria-label')};
    }));
    const sent=await dimensions(tiles);
    expect(sent.map(item=>item.name)).toEqual(fixtures.map(file=>file.name));
    for(const item of sent){expect(Math.abs(item.w-item.h)).toBeLessThanOrEqual(1);expect(Math.abs(item.w-sent[0].w)).toBeLessThanOrEqual(1);}
    expect(new Set(sent.map(i=>Math.round(i.x))).size).toBe(3);
    expect(new Set(sent.map(i=>Math.round(i.y))).size).toBe(2);
    await expect(grid.locator('img')).toHaveCount(2);
    await expect(grid.locator('[data-attachment-kind="file"] img')).toHaveCount(0);
    for(const file of attachments.filter(a=>a.previewKind!=='image')){
      const tile=grid.getByRole('button',{name:file.filename,exact:true});
      await expect(tile.locator('.attachment-file-name')).toHaveText(file.filename);
      expect(requested.includes('/api/files/'+file.artifactId+'/content')).toBe(false);
    }
    const bounds=await original.evaluate(el=>({grid:el.querySelector('.attachment-grid')!.getBoundingClientRect().bottom,bubble:el.querySelector('.user-bubble')!.getBoundingClientRect().top}));
    expect(bounds.grid).toBeLessThanOrEqual(bounds.bubble);
    await grid.getByRole('button',{name:'notes.txt',exact:true}).click();
    const viewer=page.getByRole('dialog',{name:'notes.txt',exact:true});
    await expect(viewer.locator('.workspace-source-text')).toHaveText('Mixed attachment notes');
    await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(viewer).toHaveCount(0);
    // Upload mixed types through the real file picker, not the staged state.
    await page.locator('.composer-box input[type=file]').setInputFiles(fixtures.map(f=>({name:'stage-'+f.name,mimeType:f.mime,buffer:f.bytes})));
    const staged=page.getByRole('group',{name:'送信前の添付ファイル'}),stagedTiles=staged.locator('.attachment-tile');
    await expect(stagedTiles).toHaveCount(fixtures.length);
    const stage=await dimensions(stagedTiles);
    expect(stage.map(item=>item.name)).toEqual(fixtures.map(f=>'stage-'+f.name));
    for(const item of stage){expect(Math.abs(item.w-item.h)).toBeLessThanOrEqual(1);expect(Math.abs(item.w-stage[0].w)).toBeLessThanOrEqual(1);}
    expect(new Set(stage.map(i=>Math.round(i.x))).size).toBe(3);
    await expect(staged.locator('[data-attachment-kind="file"] img')).toHaveCount(0);
    const field=page.getByRole('textbox',{name:'メッセージ',exact:true});
    expect((await staged.boundingBox())!.y+(await staged.boundingBox())!.height).toBeLessThanOrEqual((await field.boundingBox())!.y+1);
    await staged.getByRole('button',{name:'stage-report.pdf を添付から除外'}).click();
    await expect(stagedTiles).toHaveCount(4);
    await field.fill('混在添付を送信');
    await page.getByRole('button',{name:'送信',exact:true}).click();
    const delivered=page.locator('.msg-row.user').filter({has:page.getByText('混在添付を送信',{exact:true})}).getByRole('group',{name:'添付ファイル'});
    await expect(delivered.locator('.attachment-tile')).toHaveCount(4);
    const final=await dimensions(delivered.locator('.attachment-tile'));
    expect(final.map(item=>item.name)).toEqual(fixtures.filter(f=>f.name!=='report.pdf').map(f=>'stage-'+f.name));
  }finally{await page.close();await server.cleanup();}
});

for(const theme of ['light','dark'] as const){
  test(`file tiles keep the existing 2x2 grid with a blue file icon and left-aligned truncated name (${theme})`,async({page},testInfo)=>{
    const server=await createTestServer({installDocRuntime:'off'});
    try{
      const username='file_tiles_reference',{client,userId}=await registerAndSeedAgy(server,username);
      await client.request('PATCH','/api/preferences',{theme});
      const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'File tiles'});
      const names=['AGY チャットの仕様確認資料 バージョン管理 第3版.docx','AGY Badge 可変サイズと表示の条件検証メモ.pdf','AGY 6.2 Sol 55部品の可変パラメーター資料 4.md','AGY 6.2 Sol 1ファイルの検証項目一覧と結果 2.txt'];
      const contents=[buildSyntheticDocx(),buildSyntheticPdf([{width:600,height:800}]),Buffer.from('Markdown'),Buffer.from('Text')];
      const attachments:AttachmentRef[]=[];
      for(let i=0;i<names.length;i++){
        const {artifact}=await server.ctx.artifactService.createArtifact({userId,chatId:chat.id,scopeKind:'chat',relPath:names[i],content:contents[i],actorKind:'user'});
        attachments.push({artifactId:artifact.id,filename:artifact.filename,mimeType:artifact.mimeType,sizeBytes:artifact.sizeBytes,relPath:artifact.relPath,previewKind:artifact.previewKind});
      }
      const now=Date.now();
      server.ctx.db.createMessage({id:'file-tile-reference',chatId:chat.id,userId,clientMessageId:null,role:'user',
        contentText:'添付資料',thoughtsText:'',toolCalls:[],attachments,artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
      await page.goto(server.baseUrl+'/?chatId='+chat.id);
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button',{name:'ログイン',exact:true}).click();
      const grid=page.getByRole('group',{name:'添付ファイル'});
      await expect(grid).toHaveAttribute('data-columns','2');
      const tiles=grid.locator('.attachment-tile');
      await expect(tiles).toHaveCount(4);
      await expect(tiles.locator('img')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
      const proof=await grid.evaluate(el=>{
        const g=el.getBoundingClientRect(),stack=el.parentElement!.getBoundingClientRect();
        const records=Array.from(el.querySelectorAll<HTMLElement>('.attachment-tile')).map(tile=>{
          const t=tile.getBoundingClientRect(),label=tile.querySelector<HTMLElement>('.attachment-file-label')!,icon=label.querySelector('svg')!,name=label.querySelector<HTMLElement>('.attachment-file-name')!;
          const i=icon.getBoundingClientRect(),n=name.getBoundingClientRect(),css=getComputedStyle(name),color=getComputedStyle(icon).color;
          return {x:t.x,y:t.y,w:t.width,h:t.height,iconLeft:i.left-t.left,iconTop:i.top-t.top,nameLeft:n.left-t.left,nameBottom:t.bottom-n.bottom,
            gap:n.top-i.bottom,lines:css.webkitLineClamp,textAlign:css.textAlign,name:tile.getAttribute('aria-label'),title:label.title,background:getComputedStyle(tile).backgroundColor,color};
        });
        return {width:g.width,expectedWidth:Math.min(stack.width*.72,360),right:Math.abs(g.right-stack.right),records};
      });
      expect(Math.abs(proof.width-proof.expectedWidth)).toBeLessThanOrEqual(1);
      expect(proof.right).toBeLessThanOrEqual(1);
      expect(proof.records.map(v=>v.name)).toEqual(names);
      expect(new Set(proof.records.map(v=>Math.round(v.x))).size).toBe(2);
      expect(new Set(proof.records.map(v=>Math.round(v.y))).size).toBe(2);
      for(const tile of proof.records){
        expect(Math.abs(tile.w-tile.h)).toBeLessThanOrEqual(1);
        expect(tile.w).toBeCloseTo(proof.records[0].w,0);
        expect(Math.abs(tile.iconLeft-12)).toBeLessThanOrEqual(1);
        expect(Math.abs(tile.iconTop-12)).toBeLessThanOrEqual(1);
        expect(Math.abs(tile.nameLeft-tile.iconLeft)).toBeLessThanOrEqual(1);
        expect(tile.nameBottom).toBeGreaterThanOrEqual(10);
        expect(tile.nameBottom).toBeLessThanOrEqual(14);
        expect(tile.gap).toBeGreaterThan(0);
        expect(tile.lines).toBe('3');
        expect(tile.textAlign).toBe('left');
        expect(tile.title).toBe(tile.name);
        expect(tile.background).toBe(theme==='dark'?'rgb(65, 65, 65)':'rgb(237, 237, 237)');
        expect(tile.color).toBe(theme==='dark'?'rgb(2, 133, 255)':'rgb(1, 105, 204)');
      }
      await grid.screenshot({path:testInfo.outputPath('file-tiles-'+theme+'.png')});
    }finally{await page.close();await server.cleanup();}
  });
}
