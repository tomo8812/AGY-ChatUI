import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('opening a window focuses its surface, not a control; explicit search and Tab still work', async ({page}) => {
  const app=await createTestServer({installDocRuntime:'off'});
  try {
    const username='window_focus_actor';
    await registerAndSeedAgy(app,username);
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const composer=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await composer.fill('保持する下書き');
    await page.evaluate(()=>{
      const seen:string[]=[];
      (window as any).__focusInWindows=seen;
      document.addEventListener('focusin',e=>{
        const el=e.target;
        if(el instanceof HTMLElement && el.closest('dialog[open]') && !el.matches('dialog,[data-dialog-surface]')) seen.push(el.tagName);
      });
    });
    const seen=()=>page.evaluate(()=>[...(window as any).__focusInWindows] as string[]);
    await page.locator('.effort-trigger-btn').click();
    const model=page.getByRole('dialog',{name:'思考レベル'});
    await expect(model.locator('[data-popup-view="slider"]')).toBeFocused();
    await expect(model.getByRole('slider')).toBeVisible();
    expect(await seen()).toEqual([]);
    const details=page.getByRole('dialog',{name:'詳細設定'});
    await model.locator('.reasoning-model').click();
    await expect(details.locator('[data-popup-view="settings"]')).toBeFocused();
    const modelList=details.getByRole('button',{name:/^モデル/});
    await modelList.click();
    const list=details.getByRole('listbox');
    await expect(list).toBeVisible();
    await expect(list.locator('[data-highlight]')).toHaveCount(0);
    const selected=list.getByRole('option',{selected:true});
    await expect(selected).toHaveCount(1);
    const before=await selected.getAttribute('data-option-id');
    expect(before).toBeTruthy();
    await page.keyboard.press('Enter');
    await expect(list).toBeVisible();
    await expect(selected).toHaveAttribute('data-option-id',before!);
    await page.keyboard.press('ArrowDown');
    await expect(list.locator('[data-highlight]')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await details.getByRole('button',{name:'詳細設定から戻る'}).click();
    await expect(model.locator('[data-popup-view="slider"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(model).toHaveCount(0);
    const menu=page.getByRole('button',{name:'メニューを開く',exact:true});
    if(await menu.isVisible())await menu.click();
    const searchButton=page.getByRole('button',{name:'履歴を検索',exact:true});
    await page.evaluate(()=>{(window as any).__focusInWindows.length=0;});
    await searchButton.click();
    const history=page.getByRole('dialog',{name:'チャット履歴を検索',exact:true});
    await expect(history.locator('[data-dialog-surface]')).toBeFocused();
    expect(await seen()).toEqual([]);
    await page.keyboard.press('Tab');
    await expect.poll(()=>history.evaluate(el=>el.contains(document.activeElement) && document.activeElement?.matches('button,input,[href]')===true)).toBe(true);
    await page.evaluate(()=>{
      (window as any).__searchRestores=0;
      document.addEventListener('focusin',event=>{if(event.target instanceof Element && event.target.matches('button[aria-label="履歴を検索"]'))(window as any).__searchRestores++;});
    });
    await page.keyboard.press('Escape');
    await expect(history).toHaveCount(0);
    await expect(searchButton).not.toBeFocused();
    expect(await page.evaluate(()=>(window as any).__searchRestores)).toBe(0);
    await page.keyboard.press('Control+k');
    await expect(history.getByRole('searchbox')).toBeFocused();
    await page.keyboard.type('specific');
    await expect(history.getByRole('searchbox')).toHaveValue('specific');
    await page.keyboard.press('Escape');
    await expect(composer).toHaveValue('保持する下書き');
  } finally { await app.cleanup(); }
});

test('a popover rendered by an incoming answer does not interrupt typing', async ({page}) => {
  const app=await createTestServer({installDocRuntime:'off'});
  try {
    const username='passive_answer';
    const {client,userId}=await registerAndSeedAgy(app,username);
    const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Draft'});
    const now=Date.now(), id='incoming-popover';
    app.ctx.db.createMessage({id,chatId:chat.id,userId,clientMessageId:null,role:'assistant',contentText:'準備',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'streaming',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const composer=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await composer.fill('書きかけ');
    await expect(composer).toBeFocused();
    const source='<col><popover open="true"><slot name="trigger"><popover-trigger>注記を見る</popover-trigger></slot><slot name="content"><popover-content>補足です</popover-content></slot></popover></col>';
    const message=app.ctx.db.updateMessage(userId,id,{contentText:source,status:'completed'});
    app.ctx.hub.emitDurable({userId,chatId:chat.id,type:'message.updated',payload:{message}});
    const popup=page.locator('[data-d-component="popover-content"]').filter({hasText:'補足です'}).last();
    await expect(popup).toBeVisible();
    await page.keyboard.type('!');
    await expect(composer).toHaveValue('書きかけ!');
    await page.keyboard.press('Escape');
    await expect(composer).toBeFocused();
    await composer.click();
    await expect(popup).toHaveCount(0);
    await expect(composer).toBeFocused();
    await page.keyboard.type('?');
    await expect(composer).toHaveValue('書きかけ!?');
  } finally {await app.cleanup();}
});
