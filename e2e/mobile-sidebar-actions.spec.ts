import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

// Real WebKit tap / key activation; PointerEvents drive held fingers and cancellation
// independently of Playwright's tap primitive, which cannot keep a WebKit finger down.
test('mobile sidebar: holds, pan/cancel, multitouch, edit mode, confirmed owner-scoped delete', async ({ page, hasTouch }, info) => {
  test.skip(!hasTouch, 'Mobile layout; desktop inline controls are covered in qa-sidebar-priority.');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_row_actions');
    const createProject = await client.request<{project:{id:string}}>('POST','/api/projects',{name:'試験資料'});
    const projectId = createProject.data.project.id;
    const createChat = await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'操作対象', projectId});
    const chatId = createChat.data.chat.id;
    const second = await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'現在の会話'});
    for (const record of [createChat, second]) app.ctx.db.createMessage({
      id: `row-action-${record.data.chat.id}`, chatId: record.data.chat.id, userId,
      role: 'assistant', contentText: '表示済みの会話', status: 'completed',
    });
    for (let i=0; i<12; i++) await client.request('POST','/api/projects',{name:`別件${i}`});
    await page.goto(`${app.baseUrl}/?chatId=${second.data.chat.id}`);
    await page.getByLabel('ユーザー名').fill('qa_row_actions');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const menu = page.getByRole('button',{name:'メニューを開く',exact:true});
    const sidebar = page.locator('#main-sidebar');
    const chat = sidebar.locator('.chat-item-main').filter({hasText:'操作対象'});
    const project = sidebar.locator('.project-row-main').filter({hasText:'試験資料'});
    const sheet = page.getByRole('dialog',{name:'「操作対象」の操作',exact:true});
    const pSheet = page.getByRole('dialog',{name:'「試験資料」の操作',exact:true});
    await menu.tap();
    await expect(sidebar.locator('.chat-item-actions')).toHaveCount(0);
    await expect(sidebar.getByTitle('プロジェクト設定・資料編集')).toHaveCount(0);
    const writes: string[] = [];
    page.on('request', r => { if (/^(PATCH|DELETE)$/.test(r.method())) writes.push(r.url()); });
    const pointer = (row:Locator, type:string, extra: Record<string,unknown>={}) =>
      row.dispatchEvent(type, {pointerType:'touch',pointerId:41,isPrimary:true,button:0,clientX:55,clientY:70,...extra});
    for (const cancel of ['pointermove','pointercancel','scroll','second-finger','pointerup'] as const) {
      await pointer(chat,'pointerdown');
      if (cancel==='scroll') {
        const delta = await sidebar.locator('.sidebar-scroll').evaluate(el => { const initial=el.scrollTop; el.scrollTop+=45; return el.scrollTop-initial; });
        expect(delta).toBeGreaterThan(0);
      } else if (cancel==='second-finger') await pointer(chat,'pointerdown',{pointerId:42,isPrimary:false});
      else await pointer(chat,cancel,{clientY:125});
      // Wait past hold time; a negative assertion without this wait races the timer.
      await page.waitForTimeout(620);
      await expect(sheet).toHaveCount(0);
      if (cancel!=='pointerup') {
        await chat.dispatchEvent('contextmenu',{button:0});
        await chat.dispatchEvent('click',{detail:1});
        await expect(sheet).toHaveCount(0);
        await expect(sidebar).toHaveClass(/open/);
      }
    }
    await chat.scrollIntoViewIfNeeded();
    await pointer(chat,'pointerdown');
    await expect(sheet).toBeVisible();
    const popup = sheet.locator('.mobile-row-menu');
    await expect(popup.getByRole('button',{name:'キャンセル'})).toBeVisible();
    // A context action belongs next to its row, not at the screen bottom.
    await expect.poll(async () => {
      const row = await chat.boundingBox(), menu = await popup.boundingBox();
      if (!row || !menu) return false;
      const viewport = page.viewportSize()!;
      const belowFits = row.y + row.height + 7 + menu.height <= viewport.height-10;
      if (belowFits) return Math.abs(menu.y - row.y - row.height - 7) < 1;
      return Math.abs(row.y - menu.y - menu.height - 7) < 1
        || Math.abs(menu.y - row.y - row.height - 7) < 1;
    }).toBe(true);
    const list = popup;
    expect(await list.evaluate(el => {
      const c = getComputedStyle(el).backgroundColor;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3];
    })).toBe(255);
    await pointer(chat,'pointerup');
    // Neither the retargeted release nor a compatibility click can confirm deletion.
    await sheet.getByRole('button',{name:'削除',exact:true}).dispatchEvent('click',{detail:1});
    await expect(sheet).toBeVisible();
    await expect(sheet).toBeFocused();
    expect(writes).toEqual([]);
    await page.screenshot({path:info.outputPath('history-action-popover.png'),animations:'disabled'});
    await sheet.getByRole('button',{name:'キャンセル'}).tap();
    await expect(chat).toBeFocused();
    await chat.tap();
    await expect(sidebar).not.toHaveClass(/open/);
    await menu.tap();
    await expect(chat).toHaveAttribute('aria-current','page');
    await sidebar.getByRole('button',{name:'編集',exact:true}).tap();
    await chat.tap();
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button',{name:'名前を変更'}).tap();
    const editor=sidebar.getByRole('textbox',{name:'新しいチャット名'});
    await expect(editor).toBeFocused();
    await editor.press('Escape');
    await sidebar.getByRole('button',{name:'完了',exact:true}).tap();
    await project.press('Shift+F10');
    await expect(pSheet.getByRole('button',{name:'プロジェクト設定'})).toBeVisible();
    await expect(pSheet.getByRole('button',{name:'キャンセル'})).toBeFocused();
    await page.screenshot({path:info.outputPath('project-action-popover.png'),animations:'disabled'});
    page.once('dialog', async d=>{expect(d.message()).toContain('所属チャット自体は通常のチャット'); await d.dismiss();});
    await pSheet.getByRole('button',{name:'削除',exact:true}).tap();
    await expect(pSheet).toBeVisible();
    expect(writes).toEqual([]);
    await pSheet.getByRole('button',{name:'キャンセル'}).press('Escape');
    await expect(project).toBeFocused();
    await project.press('Shift+F10');
    page.once('dialog',d=>d.accept());
    await pSheet.getByRole('button',{name:'削除',exact:true}).tap();
    await expect(project).toHaveCount(0);
    await expect(pSheet).toHaveCount(0);
    expect(app.ctx.db.getChat(userId,chatId)?.projectId).toBeNull();
    expect(writes).toHaveLength(1);
    await chat.press('Shift+F10');
    page.once('dialog',d=>d.dismiss());
    await sheet.getByRole('button',{name:'削除',exact:true}).tap();
    await expect(sheet).toBeVisible();
    expect(writes).toHaveLength(1);
    page.once('dialog',d=>d.accept());
    await sheet.getByRole('button',{name:'削除',exact:true}).tap();
    await expect(chat).toHaveCount(0);
    expect(writes).toHaveLength(2);
    expect(app.ctx.db.getChat(userId,second.data.chat.id)?.title).toBe('現在の会話');
  } finally { await app.cleanup(); }
});
