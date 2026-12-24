import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function swipe(target: Locator, from: [number, number], to: [number, number], options: {cancel?: boolean; pinch?: boolean} = {}) {
  return target.evaluate((element, {from, to, options}) => {
    const touch = (identifier: number, x: number, y: number) => ({identifier, target: element, clientX: x, clientY: y});
    const emit = (type: string, touches: ReturnType<typeof touch>[], changedTouches: ReturnType<typeof touch>[]) => {
      const event = new Event(type, {bubbles: true, cancelable: true});
      Object.defineProperties(event, {touches: {value: touches}, changedTouches: {value: changedTouches}});
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const start = touch(1, ...from), middle = touch(1,(from[0]+to[0])/2,(from[1]+to[1])/2), end = touch(1,...to);
    emit('touchstart',[start],[start]);
    if (options.pinch) emit('touchstart',[start,touch(2,start.clientX+30,start.clientY)],[touch(2,start.clientX+30,start.clientY)]);
    emit('touchmove',[middle],[middle]);
    if (options.cancel) emit('touchcancel',[],[middle]);
    return emit('touchend',[],[end]);
  }, {from,to,options});
}

test('mobile history swipe opens and closes without stealing other gestures', async ({ page }, testInfo) => {
  const server = await createTestServer({ installDocRuntime:'off' });
  try {
    const username='sidebar_swipe';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Swipe history'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id,now=Date.now();
    server.ctx.db.createMessage({
      id:'swipe-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:'Swipe transcript\n\n<col><define name="$n" value="3"/><slider :value="$n" min="0" max="10" step="1" label="Level"/></col>',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now,
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const scroll=page.locator('.messages-scroll'), drawer=page.locator('.sidebar');
    await expect(page.getByText('Swipe transcript',{exact:true})).toBeVisible();
    if(testInfo.project.name==='pc-chromium'){
      expect(await swipe(scroll,[40,160],[160,160])).toBe(false);
      await expect(drawer).not.toHaveClass(/\bopen\b/);
      return;
    }
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    const draft=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await draft.fill('Pending swipe draft');
    expect(await swipe(scroll,[42,160],[160,160])).toBe(false); // keyboard/input focus
    await draft.evaluate(el=>el.blur());
    expect(await swipe(scroll,[8,160],[150,160])).toBe(false); // OS edge
    expect(await swipe(scroll,[42,160],[80,300])).toBe(false); // vertical pan
    expect(await swipe(scroll,[42,160],[160,160],{cancel:true})).toBe(false);
    expect(await swipe(scroll,[42,160],[160,160],{pinch:true})).toBe(false);
    const slider=page.locator('[data-native-openui] [role=slider]');
    await expect(slider).toBeVisible();
    expect(await swipe(slider,[42,160],[160,160])).toBe(false);
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    expect(await swipe(scroll,[42,160],[160,160])).toBe(true);
    await expect(drawer).toHaveClass(/\bopen\b/);
    const row=drawer.getByRole('button',{name:'Swipe history',exact:true});
    await expect(row).toBeVisible();
    await row.press('Shift+F10');
    const popup=page.getByRole('dialog',{name:'「Swipe history」の操作'});
    await expect(popup).toBeVisible();
    expect(await swipe(row,[180,160],[50,160])).toBe(false);
    await expect(drawer).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    expect(await swipe(row,[180,160],[150,300])).toBe(false);
    await expect(drawer).toHaveClass(/\bopen\b/);
    expect(await swipe(row,[180,160],[50,160])).toBe(true);
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await expect(page).toHaveURL(new RegExp('chatId='+chatId));
    await expect(draft).toHaveValue('Pending swipe draft');
    await page.getByRole('button',{name:'メニューを開く'}).click();
    await row.click();
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await expect(page).toHaveURL(new RegExp('chatId='+chatId));
    await expect(draft).toHaveValue('Pending swipe draft');
  } finally { await server.cleanup(); }
});
