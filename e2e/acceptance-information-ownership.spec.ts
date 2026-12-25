import {expect,test,type Locator,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {mockArtifactBytes} from '../server/tests/mock-artifact-fixtures.js';
import JSZip from 'jszip';
import {buildSyntheticPng} from './fixtures/syntheticAssets.js';
import {assertCurrentViewerRevision} from './helpers/viewerMetadata.js';

async function login(page:Page,origin:string,chatId:string,username:string,theme:'light'|'dark'){
  await page.goto(origin+'/?chatId='+chatId);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button',{name:'ログイン',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
}
async function showSidebar(page:Page){
  const sidebar=page.locator('#main-sidebar');
  // The login page already uses the light theme, before the authenticated shell mounts.
  await expect(sidebar).toBeAttached();
  const closed=await sidebar.evaluate(el=>({mobile:el.hasAttribute('inert'),desktop:el.hasAttribute('hidden')}));
  if(closed.mobile)await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
  else if(closed.desktop)await page.getByRole('button',{name:'サイドバーを開く',exact:true}).click();
  await expect(sidebar.getByRole('button',{name:'履歴を検索',exact:true})).toBeVisible();
  return sidebar;
}
async function details(viewer:Locator){
  await viewer.getByRole('button',{name:'その他の操作',exact:true}).click();
  await viewer.getByRole('button',{name:'ファイル詳細',exact:true}).click();
  const dl=viewer.locator('.workspace-inspector dl');
  await expect(dl).toBeVisible();
  return dl;
}
async function value(dl:Locator,label:string,value:string){
  await expect(dl.getByText(label,{exact:true}).locator('xpath=following-sibling::dd[1]')).toHaveText(value);
}
async function closeDetails(viewer:Locator){
  await viewer.getByRole('button',{name:'パネルを閉じる',exact:true}).click();
  await expect(viewer.locator('.workspace-inspector')).toHaveCount(0);
}
async function download(page:Page,link:Locator,name:string,bytes:Buffer){
  const [file]=await Promise.all([page.waitForEvent('download'),link.click()]);
  expect(file.suggestedFilename()).toBe(name);
  expect(await readFile((await file.path())!)).toEqual(bytes);
}
async function openViewer(page:Page,name:string){
  await page.locator('.workspace-file-link').filter({hasText:name}).click();
  const viewer=page.getByRole('dialog',{name,exact:true});
  await expect(viewer).toBeVisible();
  await expect(page.locator('dialog:has(> .artifact-workspace-modal)')).not.toHaveAttribute('data-viewer-motion','settling');
  return viewer;
}
async function closeViewer(viewer:Locator){
  await viewer.locator('.workspace-header').getByRole('button',{name:'閉じる',exact:true}).click();
  await expect(viewer).toHaveCount(0);
}

for(const theme of ['light','dark'] as const){
  for(const type of ['binary','audio'] as const){
    test(`${type} file has one metadata owner and exact downloads (${theme})`,async({page},testInfo)=>{
      const app=await createTestServer({installDocRuntime:'off'});
      try{
        const username='artifact_information_owner',{client,userId}=await registerAndSeedAgy(app,username);
        await client.request('PATCH','/api/preferences',{theme});
        const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'File information owner'});
        const chatId=chat.data.chat.id,name=type==='binary'?'opaque-information.dat':'audio-information.wav';
        const bytes=type==='binary'?Buffer.from([0,31,255,7,3,49,252]):mockArtifactBytes('wav');
        const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content:bytes,actorKind:'user'});
        expect(artifact.previewKind).toBe(type);
        const now=Date.now();
        app.ctx.db.createMessage({id:'file-owner-message',chatId,userId,clientMessageId:null,role:'assistant',
          contentText:`[${name}](${name})`,thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],
          status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
        await login(page,app.baseUrl,chatId,username,theme);
        const viewer=await openViewer(page,name);
        const body=viewer.locator(type==='binary'?'.workspace-binary-card':'.workspace-audio-card');
        await expect(body).toBeVisible();
        const audio=viewer.locator('audio');
        if(type==='audio'){await expect.poll(()=>audio.evaluate(el=>(el as HTMLAudioElement).readyState),{timeout:15_000}).toBeGreaterThanOrEqual(1);}
        await viewer.screenshot({path:testInfo.outputPath('file-main.png')});
        await expect(body).not.toContainText(name);
        await expect(body.locator('dl')).toHaveCount(0);
        await expect(body.getByRole('link',{name:'ダウンロード',exact:true})).toHaveCount(0);
        if(type==='binary')await expect(body.getByText(/プレビューや直接編集に対応していません/)).toBeVisible();
        else{
          await expect(audio).toHaveAttribute('aria-label',name);
          expect(await audio.evaluate(el=>(el as HTMLAudioElement).controls)).toBe(true);
          await viewer.locator('.chat-choice [role="button"]').click();
          await page.getByRole('option',{name:'1.5x',exact:true}).click();
          await expect.poll(()=>audio.evaluate(el=>(el as HTMLAudioElement).playbackRate)).toBe(1.5);
          const duration=await audio.evaluate(el=>(el as HTMLAudioElement).duration);
          expect(duration).toBeGreaterThan(0);
          await audio.evaluate((el,t)=>{(el as HTMLAudioElement).currentTime=t;},duration/2);
          await expect.poll(()=>audio.evaluate(el=>(el as HTMLAudioElement).currentTime)).toBeCloseTo(duration/2,1);
        }
        await expect(viewer.getByRole('link',{name:'ダウンロード',exact:true})).toHaveCount(1);
        const dl=await details(viewer);
        await value(dl,'名前',name);
        await value(dl,'種類',artifact.mimeType||'application/octet-stream');
        await value(dl,'サイズ',artifact.sizeBytes.toLocaleString()+' B');
        if(type==='binary')await value(dl,'SHA-256',artifact.sha256!);
        else await expect(dl.getByText('SHA-256',{exact:true})).toHaveCount(0);
        await expect(dl.getByText('バージョン',{exact:true})).toHaveCount(0);
        await viewer.screenshot({path:testInfo.outputPath('file-details.png')});
        await closeDetails(viewer);
        await assertCurrentViewerRevision(viewer,1);
        await download(page,viewer.locator('.workspace-header').getByRole('link',{name:'ダウンロード',exact:true}),name,bytes);
        if(type==='audio'){
          await audio.dispatchEvent('error');
          await expect(viewer.getByText('音声を再生できませんでした。')).toBeVisible();
          const fallback=viewer.locator('.shared-preview-unavailable').getByRole('link',{name:'ダウンロード',exact:true});
          await expect(fallback).toBeVisible();
          await download(page,fallback,name,bytes);
        }
        await closeViewer(viewer);
      }finally{await app.cleanup();}
    });
  }

  test(`folder context belongs to its header, independent navigation survives (${theme})`,async({page},testInfo)=>{
    const app=await createTestServer({installDocRuntime:'off'});
    try{
      const username='folder_information_owner',{client,userId}=await registerAndSeedAgy(app,username);
      await client.request('PATCH','/api/preferences',{theme});
      const projectName='唯一のプロジェクト',chatName='フォルダ内の会話';
      const created=await client.request<{project:{id:string}}>('POST','/api/projects',{name:projectName});
      const projectId=created.data.project.id;
      const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:chatName,projectId});
      const chatId=chat.data.chat.id;
      const other=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'別の会話'});
      const now=Date.now();
      for(const [id,body] of [[chatId,'Folder conversation'],[other.data.chat.id,'Other conversation']]){
        app.ctx.db.createMessage({id:'folder-owner-'+id,chatId:id,userId,clientMessageId:null,role:'assistant',
          contentText:body,thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],
          status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
      }
      const listed=await client.request<{chats:Array<{id:string;projectId:string|null}>}>('GET','/api/chats');
      expect(listed.data.chats.find(c=>c.id===chatId)?.projectId).toBe(projectId);
      await login(page,app.baseUrl,other.data.chat.id,username,theme);
      const sidebar=await showSidebar(page);
      await sidebar.locator('.project-row').filter({hasText:projectName}).locator('.project-row-main').click();
      const inside=sidebar.getByRole('group',{name:projectName+'のチャット'}).locator('.chat-item').filter({hasText:chatName});
      const recent=sidebar.locator('.sidebar-recent-chats .chat-item').filter({hasText:chatName});
      await expect(inside).toBeVisible();
      await expect(recent.locator('.chat-item-proj')).toContainText(projectName);
      await sidebar.screenshot({path:testInfo.outputPath('project-rows.png')});
      await expect(inside.locator('.chat-item-proj')).toHaveCount(0);
      await expect(inside.locator('.chat-item-main')).toHaveAccessibleName(chatName);
      if(testInfo.project.name==='iphone-webkit'){
        await inside.locator('.chat-item-main').press('Shift+F10');
        await page.getByRole('dialog',{name:`「${chatName}」の操作`,exact:true}).getByRole('button',{name:'ピン止め',exact:true}).click();
      }else{
        await inside.hover();await inside.getByRole('button',{name:'ピン止め',exact:true}).click();
      }
      const pinned=sidebar.locator('.sidebar-pinned-chats .chat-item').filter({hasText:chatName});
      await expect(pinned.locator('.chat-item-proj')).toContainText(projectName);
      await expect(inside.locator('.chat-item-proj')).toHaveCount(0);
      await inside.locator('.chat-item-main').click();
      await expect(page).toHaveURL(new RegExp('chatId='+chatId));
      await showSidebar(page);
      await expect(inside.locator('.chat-item-main')).toHaveAttribute('aria-current','page');
      await sidebar.getByRole('button',{name:'履歴を検索',exact:true}).click();
      const search=page.getByRole('dialog',{name:'チャット履歴を検索',exact:true});
      await search.getByRole('searchbox').fill(chatName);
      const result=search.locator('[data-history-result]').filter({hasText:chatName});
      await expect(result).toBeVisible();
      await search.getByRole('searchbox').press('ArrowDown');
      await expect(result).toBeFocused();
      await result.press('Enter');
      await expect(search).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp('chatId='+chatId));
      await showSidebar(page);
      await expect(pinned.locator('.chat-item-proj')).toContainText(projectName);
      await expect(inside.locator('.chat-item-proj')).toHaveCount(0);
    }finally{await app.cleanup();}
  });
}

test('cancelled transcript status stays unique with or without history disclosure',async({page})=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='cancel_information_owner',{client,userId}=await registerAndSeedAgy(app,username);
    await client.request('PATCH','/api/preferences',{theme:'dark'});
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Cancelled information owner'});
    const chatId=chat.data.chat.id,now=Date.now();
    for(const [i,thoughtsText,contentText] of [[1,'Previous work log','Partial response with history'],[2,'','Partial response without history']] as const){
      app.ctx.db.createMessage({id:'cancelled-owner-'+i,chatId,userId,clientMessageId:null,role:'assistant',
        contentText,thoughtsText,toolCalls:[],attachments:[],artifactIds:[],status:'cancelled',runId:null,errorMessage:null,createdAt:now+i,updatedAt:now+i});
    }
    await login(page,app.baseUrl,chatId,username,'dark');
    const assertTranscript=async()=>{
      const withHistory=page.locator('.msg-row.assistant').filter({has:page.getByText('Partial response with history',{exact:true})});
      const noHistory=page.locator('.msg-row.assistant').filter({has:page.getByText('Partial response without history',{exact:true})});
      const summary=withHistory.locator('.activity-summary');
      await expect(summary).toHaveText('作業の履歴');
      await expect(withHistory.getByRole('status').filter({hasText:'（生成がキャンセルされました）'})).toHaveCount(1);
      await expect(noHistory.getByRole('status').filter({hasText:'（生成がキャンセルされました）'})).toHaveCount(1);
      await expect(noHistory.locator('.activity-summary')).toHaveCount(0);
      await summary.click();
      await expect(withHistory.getByText('Previous work log',{exact:true})).toBeVisible();
      await expect(withHistory.getByText('Partial response with history',{exact:true})).toBeVisible();
      await summary.click();
      await expect(withHistory.getByText('Previous work log',{exact:true})).toBeHidden();
    };
    await assertTranscript();
    await page.reload();
    await assertTranscript();
  }finally{await app.cleanup();}
});

test('PPTX thumbnail placeholder and rendered tile each contain one page number',async({page},testInfo)=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='thumbnail_information_owner',{client,userId}=await registerAndSeedAgy(app,username);
    await client.request('PATCH','/api/preferences',{theme:'dark'});
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Slide information owner'});
    const chatId=chat.data.chat.id,name='thumbnail-information.pptx';
    const zip=await JSZip.loadAsync(mockArtifactBytes('pptx'));
    zip.file('ppt/slides/slide2.xml',await zip.file('ppt/slides/slide1.xml')!.async('string'));
    zip.file('ppt/slides/_rels/slide2.xml.rels',await zip.file('ppt/slides/_rels/slide1.xml.rels')!.async('string'));
    const append=async(path:string,match:RegExp,replacement:(x:string)=>string)=>{
      const xml=await zip.file(path)!.async('string');expect(xml.match(match)).toBeTruthy();
      zip.file(path,xml.replace(match,replacement));
    };
    await append('ppt/presentation.xml',/<p:sldIdLst>.*?<\/p:sldIdLst>/,x=>x.replace('</p:sldIdLst>','<p:sldId id="257" r:id="rId99"/></p:sldIdLst>'));
    await append('ppt/_rels/presentation.xml.rels',/<Relationship[^>]+Target="slides\/slide1.xml"[^>]*\/>/,x=>x+x.replace('Id="rId7"','Id="rId99"').replace('slide1.xml','slide2.xml'));
    await append('[Content_Types].xml',/<Override[^>]+PartName="\/ppt\/slides\/slide1.xml"[^>]*\/>/,x=>x+x.replace('slide1.xml','slide2.xml'));
    const bytes=await zip.generateAsync({type:'nodebuffer'});
    const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content:bytes,actorKind:'user'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'slide-owner-message',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:`[${name}](${name})`,thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],
      status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    // Real server parses the PPTX structure and identity. Drive just the
    // render service success/failure with matching revision/hash fixture
    // responses so this covers the normal non-converted renderer even
    // without a document daemon installed on the test machine.
    await page.route('**/api/files/'+artifact.id+'/capabilities',async route=>{
      const response=await route.fetch(),json=await response.json();
      const renderer=json.operations.find((o:{operation:string})=>o.operation==='render_png');
      expect(renderer).toBeTruthy();renderer.availability='supported';
      await route.fulfill({response,json});
    });
    let release!:()=>void;
    const hold=new Promise<void>(resolve=>{release=resolve;});
    const png=buildSyntheticPng(320,180);
    await page.route('**/api/files/'+artifact.id+'/render?**',async route=>{
      await hold;
      const pageIndex=new URL(route.request().url()).searchParams.get('pageIndex');
      if(pageIndex==='0')await route.fulfill({status:422,json:{error:'RENDER_FAILED'}});
      else await route.fulfill({status:200,contentType:'image/png',headers:{'X-Artifact-Revision':String(artifact.revision),'X-Artifact-Sha256':artifact.sha256!},body:png});
    });
    try{
      await login(page,app.baseUrl,chatId,username,'dark');
      const viewer=await openViewer(page,name),nav=viewer.getByRole('navigation',{name:'スライド一覧',exact:true});
      const tile=(n:number)=>nav.getByRole('button',{name:'スライド '+n,exact:true});
      await expect(tile(1)).toBeVisible();
      await expect(tile(2)).toBeVisible();
      await viewer.screenshot({path:testInfo.outputPath('pptx-pending.png')});
      await expect(tile(1)).toHaveText('1');
      await expect(tile(2)).toHaveText('2');
      await expect(tile(1)).toHaveAttribute('aria-pressed','true');
      release();
      await expect(tile(2).locator('img')).toBeVisible();
      await expect(tile(2)).toHaveText('2');
      await expect(tile(1).locator('img')).toHaveCount(0);
      await expect(tile(1)).toHaveText('1');
      await tile(2).click();
      await expect(tile(2)).toHaveAttribute('aria-pressed','true');
      await expect(tile(1)).toHaveAttribute('aria-pressed','false');
      await expect(viewer.getByRole('img',{name:'スライド背景'})).toBeVisible();
      await viewer.screenshot({path:testInfo.outputPath('pptx-ready.png')});
      await tile(1).click();
      await expect(tile(1)).toHaveAttribute('aria-pressed','true');
      await closeViewer(viewer);
    }finally{release();}
  }finally{await app.cleanup();}
});
