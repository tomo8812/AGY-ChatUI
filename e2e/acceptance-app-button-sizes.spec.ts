import {expect,test,type Locator} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticPng} from './fixtures/syntheticAssets.js';
import {closeSettings} from './helpers/settingsNavigation.js';

async function square(control:Locator,size:number){
  await expect(control).toBeVisible();
  await expect(control).toHaveCSS('width',size+'px');
  await expect(control).toHaveCSS('height',size+'px');
}
async function height(control:Locator,size:number){
  await expect(control).toBeVisible();
  await expect.poll(async()=>Math.round((await control.boundingBox())?.height??0)).toBeGreaterThanOrEqual(size);
}
test('ordinary app buttons share a 44px target; dense actions use the same compact target across chat and code',async({page})=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='app_control_sizes';
    const {client,userId}=await registerAndSeedAgy(app,username);
    const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Control size'});
    const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId:chat.id,scopeKind:'chat',relPath:'sizes.png',content:buildSyntheticPng(128,80),actorKind:'ai'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'app-control-sizes',chatId:chat.id,userId,clientMessageId:null,role:'assistant',
      contentText:'Code sample\n\n```js\nconst n=1;\n```\n\n[画像](sizes.png)',thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chat.id);
    const login=page.getByRole('button',{name:'ログイン',exact:true});
    await height(login,44);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await login.click();
    const mobile=(page.viewportSize()?.width??1280)<700,compact=mobile?44:36;
    const composer=page.locator('.chat-view .composer-box');
    await composer.getByRole('textbox',{name:'メッセージ',exact:true}).fill('Draft');
    await square(composer.getByRole('button',{name:'追加',exact:true}),44);
    await square(composer.getByRole('button',{name:'送信',exact:true}),44);
    await height(composer.locator('.effort-trigger-btn'),44);
    await composer.getByRole('button',{name:'追加',exact:true}).click();
    const menu=page.locator('#composer-add-menu');
    await expect(menu.getByRole('menuitem').first()).toBeVisible();
    for(const action of await menu.getByRole('menuitem').all())await height(action,44);
    await menu.getByRole('menuitem').first().press('Escape');
    await expect(menu).toBeHidden();
    await square(page.getByRole('button',{name:'回答をコピー'}),compact);
    const code=page.locator('.code-card-actions .code-tool');
    await expect(code).toHaveCount(2);
    for(const action of await code.all())await square(action,compact);
    await height(page.locator('.artifact-pill').filter({hasText:'sizes.png'}),44);
    await page.getByRole('button',{name:'画像',exact:true}).click();
    const viewer=page.getByRole('dialog',{name:'sizes.png',exact:true});
    await expect(viewer).toBeVisible();
    await height(viewer.getByRole('button',{name:'位置指定',exact:true}),44);
    await square(viewer.getByRole('button',{name:'下書きへ',exact:true}),44);
    await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(viewer).toHaveCount(0);
    const quota=page.getByTitle('アカウント別の利用枠を確認');
    await height(quota,44);
    await quota.click();
    const quotaDialog=page.getByRole('dialog',{name:'利用枠とアカウント状態'});
    await square(quotaDialog.getByRole('button',{name:'閉じる',exact:true}),44);
    await square(quotaDialog.getByRole('button',{name:'利用枠を更新'}),44);
    await quotaDialog.getByRole('button',{name:'閉じる',exact:true}).click();
    if(mobile)await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    const sidebar=page.locator('#main-sidebar');
    await square(sidebar.getByRole('button',{name:'履歴を検索'}),44);
    await square(sidebar.getByRole('button',{name:'プロジェクトを作成'}),compact);
    await height(sidebar.getByRole('button',{name:'共有指示・資料をまとめる'}),44);
    await square(sidebar.getByRole('button',{name:'設定を開く'}),44);
    await sidebar.getByRole('button',{name:'プロジェクトを作成'}).click();
    const project=page.getByRole('dialog',{name:'新しいプロジェクト'});
    await height(project.getByRole('button',{name:'プロジェクトを作成',exact:true}),44);
    await project.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(project).toHaveCount(0);
    if(mobile&&!await sidebar.getByRole('button',{name:'設定を開く'}).isVisible())
      await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    await sidebar.getByRole('button',{name:'設定を開く'}).click();
    const settings=page.getByRole('dialog',{name:'設定',exact:true});
    await settings.getByRole('button',{name:'スキル',exact:true}).click();
    await height(settings.getByRole('button',{name:'新規スキルを作成'}),44);
    if(mobile)await settings.getByRole('button',{name:'設定に戻る'}).click();
    await settings.getByRole('button',{name:'MCP',exact:true}).click();
    await height(settings.getByRole('button',{name:'JSON 取込',exact:true}),44);
    await closeSettings(settings);
  }finally{await page.close();await app.cleanup();}
});
