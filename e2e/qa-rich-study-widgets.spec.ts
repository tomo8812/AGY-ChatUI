import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const example = [
  '<ui state={{preset:3,ready:false}}>',
  '<ui:timer id="brewing" label="抽出タイマー" durationSeconds={$state.preset} completedBind="ready" />',
  '<ui:caption id="tea-ready" visibleWhen={$state.ready} content="茶葉を取り出す" />',
  '<ui:button label="10秒に変更" onClick={[{type:"set_state",key:"preset",valueExpr:"10"}]} />',
  '<ui:carousel itemMinWidthPx={220}>',
  '<ui:flashcard id="term" front="猫" back="Cat" hint="ペット" />',
  '<ui:flashcard id="dog" front="犬" back="Dog" />',
  '<ui:flashcard id="bird" front="鳥" back="Bird" />',
  '</ui:carousel>',
  '</ui>',
].join('\n');

test('intelligent answer countdown and flashcards work without dispatching ACP work', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_study_widgets', 'user:qa-study-widgets');
    const created = await client.request<{chat:{id:string}}>('POST', '/api/chats', { title:'語彙学習' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId, id:'qa-study-answer', role:'assistant', contentText:example, status:'completed' });

    await page.goto(new URL('/?chatId='+chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill('qa_study_widgets');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name:'ログイン', exact:true }).click();
    await page.clock.install();
    const group = page.getByRole('group', { name:'抽出タイマー', exact:true });
    const time = group.getByRole('timer');
    const ready = page.getByText('茶葉を取り出す', { exact:true });
    const start = group.getByRole('button', { name:'開始', exact:true });
    await expect(time).toHaveText('00:03');
    await expect(ready).toBeHidden();
    const reset = group.getByRole('button', { name:'リセット', exact:true });
    await expect(reset).toHaveAttribute('aria-disabled', 'true');
    await expect.poll(async () => {
      const [left, right] = await Promise.all([start.boundingBox(), reset.boundingBox()]);
      return Boolean(left && right && right.x > left.x && Math.abs(right.y - left.y) < 1);
    }).toBe(true);
    const posts: string[] = [];
    const external: string[] = [];
    const origin = new URL(app.baseUrl).origin;
    page.on('request', req => {
      const url = new URL(req.url());
      if (req.method() === 'POST') posts.push(url.pathname);
      if (/^https?:$/.test(url.protocol) && url.origin !== origin) external.push(url.origin);
    });
    page.on('websocket', socket => {
      const url = new URL(socket.url().replace(/^ws/, 'http'));
      if (url.origin !== origin) external.push(url.origin);
    });

    // install() alone still lets wall time elapse between the browser and
    // the runner. Freeze before starting; only explicit steps advance time.
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 5_000));
    await expect(time).toHaveText('00:03');
    if (hasTouch) await start.tap(); else await start.press('Enter');
    await expect(group.getByRole('status')).toHaveText('計測中');
    await page.clock.fastForward(1_250);
    await expect(time).toHaveText('00:02');
    await expect(ready).toBeHidden();
    await group.getByRole('button', { name:'一時停止', exact:true }).click();
    await page.clock.fastForward(5_000);
    await expect(time).toHaveText('00:02');
    await group.getByRole('button', { name:'再開', exact:true }).click();
    await page.clock.fastForward(3_000);
    await expect(time).toHaveText('00:00');
    await expect(group.getByRole('status')).toHaveText('タイマー終了');
    await expect(ready).toBeVisible();
    await reset.click();
    await expect(time).toHaveText('00:03');
    await expect(ready).toBeHidden();

    // Change duration while the flag is set; the preset must clear it too.
    await start.click();
    await page.clock.fastForward(3_500);
    await expect(ready).toBeVisible();
    await page.getByRole('button', { name:'10秒に変更', exact:true }).click();
    await expect(time).toHaveText('00:10');
    await expect(ready).toBeHidden();

    const card = page.locator('[data-rich-node-id="term"]');
    const show = card.getByRole('button', { name:'答えを見る 猫', exact:true });
    await expect(show).toHaveAccessibleDescription('ペット');
    await expect(card.getByText('Cat', { exact:true })).toBeHidden();
    if (hasTouch) await show.tap(); else await show.press('Space');
    const hide = card.getByRole('button', { name:'答えを隠す 猫', exact:true });
    await expect(hide).toHaveAttribute('aria-expanded', 'true');
    await expect(card.getByText('Cat', { exact:true })).toBeVisible();
    await page.screenshot({ path:info.outputPath('study-widgets.png'), animations:'disabled' });
    await hide.click();
    await expect(card.getByText('Cat', { exact:true })).toBeHidden();
    expect(posts).toEqual([]);
    expect(external).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId).map(message=>message.role)).toEqual(['assistant']);
  } finally {
    await app.cleanup();
  }
});
