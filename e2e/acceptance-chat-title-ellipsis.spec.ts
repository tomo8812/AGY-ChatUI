import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { sidebarAction } from './helpers/sidebarActions.js';

test('long chat titles stay one line in history, search and project lists without changing saved text', async ({page}) => {
  const server=await createTestServer({installDocRuntime:'off'});
  try {
    const username='title_ellipsis';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const projectName='Title project';
    const project=await client.request<{project:{id:string}}>('POST','/api/projects',{name:projectName});
    expect(project.status).toBe(201);
    const title='長いチャットタイトルの動作確認'.repeat(7)+'末尾検索語';
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title,projectId:project.data.project.id});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id, now=Date.now();
    server.ctx.db.createMessage({
      id:'title-ellipsis-msg',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'一般的な表示確認。',thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],
      status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now,
    });
    server.ctx.db.updateChat(userId,chatId,{lastMessageAt:now});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    const drawer=page.locator('.sidebar');
    const showHistory=async()=>{
      const toggle=page.getByRole('button',{name:'メニューを開く',exact:true});
      if(await toggle.isVisible()&&!(await drawer.evaluate(el=>el.classList.contains('open'))))await toggle.click();
      await expect(drawer.getByRole('button',{name:'履歴を検索'})).toBeVisible();
    };
    async function oneLine(node: Locator) {
      await expect(node).toBeVisible();
      await expect(node).toHaveCSS('white-space','nowrap');
      await expect(node).toHaveCSS('text-overflow','ellipsis');
      await expect(node).toHaveText(title);
      await expect(node).toHaveAttribute('title',title);
      const dimensions=await node.evaluate(el=>({h:el.getBoundingClientRect().height,line:parseFloat(getComputedStyle(el).lineHeight),width:el.clientWidth,scroll:el.scrollWidth}));
      expect(dimensions.h).toBeLessThanOrEqual(dimensions.line+2);
      expect(dimensions.width).toBeLessThan(dimensions.scroll);
    }
    await showHistory();
    const row=drawer.locator('.chat-item').filter({has:page.getByText(title,{exact:true})}).first();
    await oneLine(row.locator(':is(.chat-item-title,.mobile-row-title)'));
    await (await sidebarAction(page,row,title,'rename')).click();
    const editor=drawer.locator('.chat-rename-input input');
    await expect(editor).toHaveValue(title);
    await editor.press('Escape');
    expect(server.ctx.db.getChat(userId,chatId)?.title).toBe(title);
    await drawer.getByRole('button',{name:'履歴を検索'}).click();
    const search=page.getByRole('dialog',{name:'チャット履歴を検索'});
    await search.getByRole('searchbox').fill('末尾検索語');
    await oneLine(search.locator('.history-search-result-title'));
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
    await showHistory();
    const projectRow=drawer.locator('.project-row').filter({hasText:projectName});
    await (await sidebarAction(page,projectRow,projectName,'project-home')).click();
    const home=page.locator('[data-project-hub]');
    await oneLine(home.locator('.mobile-row-title'));
    expect(server.ctx.db.getChat(userId,chatId)?.title).toBe(title);
  } finally {await server.cleanup();}
});
