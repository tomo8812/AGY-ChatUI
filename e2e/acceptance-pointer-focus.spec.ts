import {expect,test,type Locator,type Page} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

// WebKit Playwright supports real taps but not a touch-down/hold stream. Drive
// the product's hold timer with PointerEvents; tap/click/keyboard paths below
// still use the browser's actual input APIs.
async function holdTouch(target:Locator) {
  const r=await target.boundingBox();
  if(!r) throw Error('missing long-press target');
  const options={pointerType:'touch',isPrimary:true,pointerId:41,button:0,buttons:1,
    clientX:r.x+r.width/2,clientY:r.y+r.height/2,bubbles:true};
  await target.dispatchEvent('pointerdown',options);
  return () => target.dispatchEvent('pointerup',{...options,buttons:0});
}
async function focusedControl(panel:Locator) {
  return panel.evaluate(el => {
    const active=document.activeElement;
    return Boolean(active && el.contains(active) && active.matches('button,input,textarea,select,a[href],[role="option"],[role="menuitem"]'));
  });
}
async function openSidebar(page:Page) {
  const button=page.getByRole('button',{name:'メニューを開く',exact:true});
  if(await button.isVisible() && !(await page.locator('.sidebar.open').isVisible()))await button.click();
}
async function styles(button:Locator) {
  return button.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el,'::before').backgroundColor]);
}

test('long-press chat and message menus do not select an action; settings stays neutral',async({page},testInfo)=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='pointer_focus_actor';
    const {client,userId}=await registerAndSeedAgy(app,username);
    const {data:{chat}}=await client.request<{chat:{id:string}}> ('POST','/api/chats',{title:'長押し対象'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'focus-message',chatId:chat.id,userId,clientMessageId:null,role:'assistant',
      contentText:'長押しする本文です。',thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],
      status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const mobile=testInfo.project.name==='iphone-webkit';
    const effort=page.locator('.effort-trigger-btn');
    await expect(effort).toBeVisible();
    // A stationary/synthesized mouse event must not open an SDK tooltip.
    await effort.dispatchEvent('pointermove',{pointerType:'mouse',isPrimary:true,movementX:0,movementY:0,bubbles:true});
    await page.waitForTimeout(300);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    if(!mobile){
      await effort.hover();
      await expect(page.getByRole('tooltip')).toHaveCount(1);
      await page.mouse.move(0,0);
      await expect(page.getByRole('tooltip')).toHaveCount(0);
    }
    const message=page.locator('.assistant-body').filter({hasText:'長押しする本文です。'});
    await expect(message).toBeVisible();
    let release:()=>Promise<unknown>;
    if(mobile) release=await holdTouch(message);
    else {
      await message.hover();await page.mouse.down();
      release=()=>page.mouse.up();
    }
    const menu=page.getByRole('menu',{name:'メッセージ操作'});
    await expect(menu).toBeVisible();
    await release();
    expect(await focusedControl(menu)).toBe(false);
    expect(await page.evaluate(()=>document.getSelection()?.toString()??'')).toBe('');
    const action=menu.getByRole('menuitem',{name:'コピーする'});
    expect(await action.evaluate(el=>el.matches(':focus-visible'))).toBe(false);
    if(!mobile){
      // Hybrid: keep the real mouse over the button but change modality with
      // a touch PointerEvent. The browser's :hover may remain on the action;
      // its computed selection background must not.
      const box=await action.boundingBox();
      await page.mouse.move(box!.x+box!.width/2,box!.y+box!.height/2);
      await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.pointerHover)).toBe('true');
      await expect.poll(async()=>(await styles(action)).some(c=>c!=='rgba(0, 0, 0, 0)')).toBe(true);
      const before=await styles(action);
      await page.locator('body').dispatchEvent('pointerdown',{pointerType:'touch',isPrimary:true,pointerId:51,bubbles:true});
      await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.pointerHover)).toBe('false');
      await expect.poll(()=>styles(action)).not.toEqual(before);
      await expect.poll(async()=>(await styles(action)).every(c=>c==='rgba(0, 0, 0, 0)')).toBe(true);
      // Further real mouse movement restores desktop hover, no keyboard/data selection.
      await page.mouse.move(box!.x+box!.width/2+3,box!.y+box!.height/2);
      await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.pointerHover)).toBe('true');
    } else {
      await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.pointerHover)).toBe('false');
      await expect.poll(async()=>(await styles(action)).every(c=>c==='rgba(0, 0, 0, 0)')).toBe(true);
    }
    await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);
    await openSidebar(page);
    const row=page.locator('.chat-item').filter({hasText:'長押し対象'});
    await expect(row).toBeVisible();
    if(mobile){
      const done=await holdTouch(row.locator('.chat-item-main'));
      const history=page.getByRole('dialog',{name:'「長押し対象」の操作'});
      await expect(history).toBeVisible();await done();
      expect(await focusedControl(history)).toBe(false);
      await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.pointerHover)).toBe('false');
      await page.keyboard.press('Escape');await expect(history).toHaveCount(0);
    }else{
      await row.hover();
      await row.getByRole('button',{name:'「長押し対象」の操作'}).click();
      const history=page.getByRole('dialog',{name:'「長押し対象」の操作'});
      await expect(history).toBeVisible();expect(await focusedControl(history)).toBe(false);
      await page.keyboard.press('Escape');await expect(history).toHaveCount(0);
    }
    const setting=page.getByRole('button',{name:'設定を開く'});
    if(mobile)await setting.tap();else await setting.click();
    const settings=page.getByRole('dialog',{name:'設定',exact:true});
    await expect(settings).toBeVisible();expect(await focusedControl(settings)).toBe(false);
    if(mobile){
      await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.pointerHover)).toBe('false');
      // Real tap to open settings must not leave an unselected menu row visually highlighted.
      const rows=settings.locator('.settings-nav button:not([aria-current])');
      for(const item of await rows.all()){
        expect(await item.evaluate(el=>el.matches(':focus-visible'))).toBe(false);
        await expect.poll(async()=>(await styles(item)).every(c=>c==='rgba(0, 0, 0, 0)')).toBe(true);
      }
    }
    const about=settings.locator('[data-category="about"]');
    if(mobile)await about.tap();else await about.click();
    await expect(settings.getByRole('heading',{name:'情報',exact:true})).toBeVisible();
    expect(await focusedControl(settings)).toBe(false);
    if(mobile){
      await settings.getByRole('button',{name:'設定に戻る'}).tap();
      expect(await focusedControl(settings)).toBe(false);
    }
    await page.keyboard.press('Tab');
    await expect.poll(()=>focusedControl(settings)).toBe(true);
    await settings.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(settings).toHaveCount(0);await expect(setting).not.toBeFocused();
  }finally{await app.cleanup()}
});


test('ordinary answer popover waits for explicit keyboard navigation and does not restore trigger focus',async({page},testInfo)=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='popover_pointer_actor';
    const {client,userId}=await registerAndSeedAgy(app,username);
    const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Popup'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'ordinary-popup',chatId:chat.id,userId,clientMessageId:null,role:'assistant',
      contentText:'<col><popover><slot name="trigger"><popover-trigger>補足を開く</popover-trigger></slot><slot name="content"><popover-content><button>補足操作</button></popover-content></slot></popover><carousel><flashcard front="初め" back="答え1"/><flashcard front="次" back="答え2"/></carousel></col>',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const trigger=page.getByRole('button',{name:'補足を開く',exact:true});
    if(testInfo.project.name==='iphone-webkit')await trigger.tap();else await trigger.click();
    const popup=page.locator('[data-d-component="popover-content"]').filter({hasText:'補足操作'}).last();
    const button=popup.getByRole('button',{name:'補足操作'});
    await expect(button).toBeVisible();
    expect(await focusedControl(popup)).toBe(false);
    // Explicit Tab from a focused trigger, not an automatic first item.
    await trigger.focus();await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Escape');await expect(popup).toHaveCount(0);
    await expect(trigger).not.toBeFocused();

    // A real SDK button rendered inside the answer scope exercises both the
    // CSS module's @scope and the document-level pointer modality selector.
    const next=page.getByRole('button',{name:'次のカード'});
    await expect(next).toBeVisible();
    if(testInfo.project.name==='pc-chromium'){
      await page.mouse.move(0,0);
      const normal=await styles(next);
      await next.hover();
      await expect.poll(()=>styles(next)).not.toEqual(normal);
      await page.locator('body').dispatchEvent('pointerdown',{pointerType:'touch',isPrimary:true,pointerId:52,bubbles:true});
      await expect.poll(()=>styles(next)).toEqual(normal);
      await next.click();
    }else await next.tap();
    await expect(page.locator('.oi-deck-count')).toHaveText('2 / 2');
  }finally{await app.cleanup()}
});


test('initially open answer popover is passive until its own trigger receives explicit Tab',async({page})=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='passive_tab_actor';
    const {client,userId}=await registerAndSeedAgy(app,username);
    const {data:{chat}}=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Passive popup'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'passive-popup',chatId:chat.id,userId,clientMessageId:null,role:'assistant',
      contentText:'<col><popover open="true"><slot name="trigger"><popover-trigger>受信した補足</popover-trigger></slot><slot name="content"><popover-content><button>受信補足操作</button></popover-content></slot></popover><button>通常次</button></col>',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const popup=page.locator('[data-d-component="popover-content"]').filter({hasText:'受信補足操作'}).last();
    const ownTrigger=page.getByRole('button',{name:'受信した補足',exact:true});
    const ownAction=popup.getByRole('button',{name:'受信補足操作'});
    await expect(ownAction).toBeVisible();
    expect(await focusedControl(popup)).toBe(false);
    // This is a deliberate keyboard action on this popup, not incoming
    // model content stealing focus from the unrelated composer.
    await ownTrigger.focus();await page.keyboard.press('Tab');
    await expect(ownAction).toBeFocused();
    await page.keyboard.press('Escape');await expect(popup).toHaveCount(0);
    await expect(ownTrigger).not.toBeFocused();
    await expect(page.getByRole('button',{name:'通常次'})).toBeVisible();
  }finally{await app.cleanup()}
});
