import {expect, test} from '@playwright/test';
import {createTestServer, registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {sidebarAction} from './helpers/sidebarActions.js';

test('project home menus use the v87 anchored rows and retain edit/new/delete actors', async ({page})=>{
  const server = await createTestServer({installDocRuntime:'off'});
  try {
    const username = 'project_home_menu';
    const {client,userId} = await registerAndSeedAgy(server, username);
    const name='Menu project';
    const created=await client.request<{project:{id:string}}>('POST','/api/projects',{name});
    expect(created.status).toBe(201);
    const projectId=created.data.project.id;
    await page.goto(server.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    async function openHome(){
      const toggle=page.getByRole('button',{name:'メニューを開く',exact:true});
      if(await toggle.isVisible()&&!(await page.locator('.sidebar.open').isVisible()))await toggle.click();
      const row=page.locator('.project-row').filter({hasText:name});
      await (await sidebarAction(page,row,name,'project-home')).click();
    }
    await openHome();
    const home=page.locator('[data-project-hub]');
    const more=home.getByRole('button',{name:'プロジェクトの操作',exact:true});
    await expect(more).toHaveCSS('width','44px');
    await expect(more).toHaveCSS('height','44px');
    await more.click();
    const menu=home.getByRole('dialog',{name:'プロジェクトの操作'});
    const panel=menu.locator('.project-actions-popover');
    await expect(panel).toBeVisible();
    await expect(menu.getByRole('button',{name:'新規チャット',exact:true})).toBeVisible();
    await expect(panel.locator('.chat-group-list > .chat-row')).toHaveCount(3);
    await expect(menu.getByRole('button',{name:'プロジェクトを編集する'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();

    await more.click();
    await menu.getByRole('button',{name:'プロジェクトを編集する'}).click();
    const settings=page.getByRole('dialog',{name:'プロジェクト設定',exact:true});
    await expect(settings).toBeVisible();
    await settings.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(settings).toHaveCount(0);
    await more.click();
    await menu.getByRole('button',{name:'新規チャット',exact:true}).click();
    await expect(home).toHaveCount(0);
    await page.getByRole('textbox',{name:'メッセージ',exact:true}).fill('Project menu actor');
    const creating=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/chats');
    await page.getByRole('button',{name:'送信',exact:true}).click();
    const result=await creating;
    expect(result.status()).toBe(201);
    expect(result.request().postDataJSON()).toMatchObject({projectId});
    const chatId=(await result.json()).chat.id;
    await expect(page.locator('.assistant-markdown').filter({hasText:'Project menu actor'})).toBeVisible();
    await openHome();
    await more.click();
    page.once('dialog', dialog=>dialog.dismiss());
    await menu.getByRole('button',{name:'プロジェクトを削除する'}).click();
    await expect(menu).toHaveCount(0);
    expect((await client.request('GET','/api/projects/'+projectId)).status).toBe(200);
    await more.click();
    page.once('dialog', dialog=>dialog.accept());
    await menu.getByRole('button',{name:'プロジェクトを削除する'}).click();
    await expect(home).toHaveCount(0);
    expect((await client.request('GET','/api/projects/'+projectId)).status).toBe(404);
    expect(server.ctx.db.listChats(userId).find(c=>c.id===chatId)?.projectId).toBeNull();
  } finally {await server.cleanup();}
});
