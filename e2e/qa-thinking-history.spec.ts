import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function scenario(page: Page, args: { longHistory?: boolean; historyLines?: number; toolOnly?: boolean; verboseTools?: number; liveProgress?: boolean; richAnswer?: string } = {}) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const account = await registerAndSeedAgy(app, 'thinking_history');
    const { data } = await account.client.request<{chat:{id:string}}>('POST', '/api/chats', { title: '思考と作業の履歴' });
    const chatId = data.chat.id;
    if (args.longHistory) {
      app.ctx.db.createMessage({
        id: 'history-user', userId: account.userId, chatId, role: 'user',
        status: 'completed', createdAt: Date.now() - 50,
        contentText: Array.from({length: args.historyLines ?? 32}, (_, i) => '手順を確認してください ' + (i + 1)).join('\n'),
      });
      app.ctx.db.createMessage({
        id: 'history-assistant', userId: account.userId, chatId, role: 'assistant',
        status: 'completed', contentText: '手順の確認が終わりました。',
        thoughtsText: Array.from({length: 30}, (_, i) => '確認メモ ' + (i + 1)).join('\n\n'),
      });
    }
    if (args.verboseTools) {
      const toolCalls = Array.from({ length: args.verboseTools }, (_, i) => ({
        toolCallId: 'batch-' + i, status: 'completed', kind: 'read', title: '記録 ' + (i + 1),
        contentText: Array.from({ length: 30 }, (_, j) => '結果行 ' + (j + 1)).join('\n\n'),
      }));
      app.ctx.db.createMessage({
        id: 'nested-user', userId: account.userId, chatId, role: 'user',
        status: 'completed', createdAt: Date.now() - 30,
        contentText: Array.from({ length: 38 }, (_, i) => '報告 ' + (i + 1)).join('\n'),
      });
      app.ctx.db.createMessage({
        id: 'nested-assistant', userId: account.userId, chatId, role: 'assistant',
        status: 'completed', contentText: '確認終了。', toolCalls,
        activity: [...toolCalls.map(tool => ({ kind: 'tool' as const, toolCallId: tool.toolCallId })), { kind: 'content', offset: 0 }],
      });
    }
    if (args.toolOnly) {
      app.ctx.db.createMessage({
        id: 'tool-only-assistant', userId: account.userId, chatId, role: 'assistant',
        status: 'completed', contentText: '項目を読み取りました。',
        thoughtsText: '',
        toolCalls: [{ toolCallId: 'read-1', status: 'completed', kind: 'read', title: '設定を確認' }],
        activity: [{ kind: 'tool', toolCallId: 'read-1' }, { kind: 'content', offset: 0 }],
      });
    }
    if (args.richAnswer) {
      app.ctx.db.createMessage({
        id: 'rich-user', userId: account.userId, chatId, role: 'user',
        status: 'completed', createdAt: Date.now() - 50,
        contentText: Array.from({length: 38}, (_, i) => '明細を確認 ' + (i + 1)).join('\n'),
      });
      app.ctx.db.createMessage({
        id: 'rich-assistant', userId: account.userId, chatId, role: 'assistant',
        status: 'completed', contentText: args.richAnswer,
      });
    }
    if (args.liveProgress) {
      app.ctx.db.createMessage({
        id: 'live-progress', userId: account.userId, chatId, role: 'assistant',
        status: 'completed', contentText: '前の応答。',
      });
    }
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('thinking_history');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
    return Object.assign(app, { scenarioAccount: account, scenarioChatId: chatId });
  } catch (e) {
    await app.cleanup();
    throw e;
  }
}

test('native thoughts stay in the collapsible history during generation and after cancellation', async ({ page }) => {
  const app = await scenario(page);
  try {
    await page.getByRole('textbox', { name: 'メッセージ' }).fill('この手順を確認してください。[SLEEP_MS:7500]');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const panel = page.locator('.messages-scroll .message-activity');
    const summary = panel.locator(':scope > summary.activity-summary');
    const thought = /でリクエストを確認しています/;
    await expect(summary).toHaveText('考えています');
    await expect(panel).not.toHaveAttribute('open', '');
    await expect(page.getByText(thought)).toBeHidden();
    await summary.click();
    await expect(panel.locator('.activity-timeline').getByText(thought)).toBeVisible();
    await expect(page.getByText(thought)).toHaveCount(1);
    await summary.click();
    await expect(page.getByText(thought)).toBeHidden();
    await page.getByRole('button', { name: '生成を停止' }).click();
    await expect(page.getByText('（生成がキャンセルされました）')).toBeVisible();
    await expect(summary).toHaveText('停止しました');
    await expect(page.getByText(thought)).toBeHidden();
    await summary.click();
    await expect(panel.locator('.activity-timeline').getByText(thought)).toBeVisible();
  } finally { await app.cleanup(); }
});

test('opening a long work history near the tail keeps the clicked summary anchored', async ({ page }, info) => {
  const app = await scenario(page, { longHistory: true });
  try {
    const rail = page.locator('.messages-scroll');
    const panel = rail.locator('.message-activity');
    const summary = panel.locator(':scope > summary.activity-summary');
    await expect(summary).toBeInViewport();
    await expect.poll(() => rail.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(3);
    const sampleKey = 'data-qa-activity-frames';
    await summary.evaluate((el, key) => {
      el.addEventListener('click', () => {
        const tops = [el.getBoundingClientRect().top];
        const sample = () => {
          tops.push(el.getBoundingClientRect().top);
          if (tops.length < 9) requestAnimationFrame(sample);
          else el.setAttribute(key, JSON.stringify(tops));
        };
        requestAnimationFrame(sample);
      }, { capture: true, once: true });
    }, sampleKey);
    if (info.project.name === 'iphone-webkit') await summary.tap();
    else await summary.click();
    await expect(panel).toHaveAttribute('open', '');
    await expect(summary).toHaveAttribute(sampleKey, /^\[/);
    const [top, ...positions] = JSON.parse((await summary.getAttribute(sampleKey))!) as number[];
    expect(Math.max(...positions.map(y => Math.abs(y - top)))).toBeLessThan(3);
    await expect(panel.getByText('確認メモ 1', {exact:true})).toBeInViewport();
    await expect(page.getByRole('button', { name: '最新へ' })).toBeVisible();
    await summary.click();
    await expect(panel).not.toHaveAttribute('open', '');
    await expect(summary).toBeInViewport();
    if (info.project.name === 'pc-chromium') {
      await summary.focus();
      await page.keyboard.press('Enter');
      await expect(panel).toHaveAttribute('open', '');
      await expect(summary).toBeFocused();
      await expect(panel.getByText('確認メモ 1', { exact: true })).toBeInViewport();
    } else await summary.tap();
    await page.getByRole('button', { name: '最新へ' }).click();
    await expect.poll(() => rail.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(3);
  } finally { await app.cleanup(); }
});

test('completed work with a tool and no native thoughts does not invent thoughts', async ({ page }) => {
  const app = await scenario(page, { toolOnly: true });
  try {
    const panel = page.locator('.messages-scroll .message-activity');
    await panel.locator(':scope > summary.activity-summary').click();
    const timeline = panel.locator('.activity-timeline');
    await expect(timeline.getByRole('button', { name: '設定を確認', exact: true })).toBeVisible();
    await expect(timeline).toHaveText('設定を確認');
    await expect(page.getByText('項目を読み取りました。')).toBeVisible();
  } finally { await app.cleanup(); }
});

for (const count of [1, 18]) {
  test(`opening ${count === 1 ? 'a tool result' : 'the list of many tools'} keeps the clicked row in place`, async ({ page }) => {
    const app = await scenario(page, { verboseTools: count });
    try {
      const scroll = page.locator('.messages-scroll');
      const panel = scroll.locator('.message-activity');
      const summary = panel.locator(':scope > summary');
      const timeline = panel.locator('.activity-timeline');
      if (count === 1) await summary.click();
      const chosen = count === 1 ? timeline.getByRole('button', { name: '記録 1', exact: true }) : summary;
      await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
      await expect(chosen).toBeInViewport();
      const before = (await chosen.boundingBox())!.y;
      await chosen.click();
      const positions = await chosen.evaluate(async el => {
        const y: number[] = [];
        for (let i = 0; i < 6; i++) {
          await new Promise<void>(done => requestAnimationFrame(() => done()));
          y.push(el.getBoundingClientRect().top);
        }
        return y;
      });
      expect(Math.max(...positions.map(y => Math.abs(y - before)))).toBeLessThan(3);
      await expect(timeline.locator('.owui-tool-item')).toHaveCount(count);
      await expect(timeline.getByText(count === 1 ? '結果行 1' : '記録 1', {exact: true})).toBeVisible();
    } finally { await app.cleanup(); }
  });
}

test('the first answer chunk and completion do not move a reader inside live thoughts', async ({ page }) => {
  const app = await scenario(page, { liveProgress: true });
  const { userId } = app.scenarioAccount;
  const chatId = app.scenarioChatId;
  try {
    await expect(page.getByText('前の応答。')).toBeVisible();
    const thoughtText = Array.from({ length: 75 }, (_, i) => '進捗メモ ' + (i + 1)).join('\n\n');
    const show = (patch: Parameters<typeof app.ctx.db.updateMessage>[2]) => {
      const message = app.ctx.db.updateMessage(userId, 'live-progress', patch);
      expect(message).not.toBeNull();
      app.ctx.hub.emitDurable({ userId, chatId, type: 'message.updated', payload: { message } });
    };
    const thoughts = [{ kind: 'thoughts' as const, offset: 0 }];
    show({ status: 'streaming', thoughtsText: thoughtText, contentText: '', activity: thoughts });
    const panel = page.locator('.message-activity');
    const marker = panel.locator('.activity-timeline').getByText('進捗メモ 42', { exact: true });
    const scroll = page.locator('.messages-scroll');
    const jump = page.getByRole('button', { name: '最新へ' });
    await panel.locator(':scope > summary').click();
    await expect(marker).toBeVisible();
    // Expanding history anchors the summary. Start reading from the tail.
    await jump.click();
    await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
    await marker.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await expect(jump).toBeVisible();
    const before = (await marker.boundingBox())!.y;
    const activity = [...thoughts, { kind: 'content' as const, offset: 0 }];
    show({ status: 'streaming', thoughtsText: thoughtText, contentText: '調査完了。', activity });
    await expect(page.locator('.assistant-markdown')).toContainText('調査完了。');
    await expect(marker).toBeInViewport();
    expect(Math.abs((await marker.boundingBox())!.y - before)).toBeLessThan(3);
    show({ status: 'completed', thoughtsText: thoughtText, contentText: '調査完了。結果です。', activity });
    await expect(page.locator('.assistant-markdown')).toContainText('結果です。');
    await expect(marker).toBeInViewport();
    expect(Math.abs((await marker.boundingBox())!.y - before)).toBeLessThan(3);
    await jump.click();
    await expect(panel).toHaveAttribute('open', '');
    await expect(marker).not.toBeInViewport();
    await expect(page.locator('.assistant-markdown')).toBeInViewport();
  } finally { await app.cleanup(); }
});


test('an answer disclosure opens a long section without moving the user away from its control', async ({ page, isMobile }) => {
  const rows = Array.from({length:35}, (_,i) => `<ui:text>明細行 ${i+1}</ui:text>`).join('\n');
  const app = await scenario(page, { richAnswer: `<ui>\n<ui:collapsible title="明細を表示">\n${rows}\n</ui:collapsible>\n</ui>` });
  try {
    const summary = page.getByRole('button', {name:'明細を表示'});
    const rail = page.locator('.messages-scroll');
    await expect(summary).toBeInViewport();
    await expect.poll(() => rail.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
    const top = (await summary.boundingBox())!.y;
    if (isMobile) await summary.tap();
    else { await summary.focus(); await summary.press('Enter'); }
    await expect(summary).toHaveAttribute('aria-expanded','true');
    await expect(page.getByText('明細行 1', {exact:true})).toBeInViewport();
    // Sample after the frame and ResizeObserver that used to pull to the tail.
    const topAfter = await summary.evaluate(el => new Promise<number>(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => resolve(el.getBoundingClientRect().top)))));
    expect(Math.abs(topAfter-top)).toBeLessThan(5);
    await expect(summary).toBeInViewport();
    await summary.click();
    await expect(summary).toHaveAttribute('aria-expanded','false');
    await expect(summary).toBeInViewport();
  } finally { await app.cleanup(); }
});

test('rapid transcript layout changes do not count as scrolling away from the latest reply', async ({ page }) => {
  const app = await scenario(page, {
    richAnswer: '<ui>\n<ui:collapsible title="明細を表示"><ui:text>ここは明細です。</ui:text></ui:collapsible>\n</ui>',
  });
  try {
    const scroll = page.locator('.messages-scroll');
    await expect(page.getByRole('button', { name: '明細を表示' })).toBeInViewport();
    const distance = () => scroll.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect.poll(distance).toBeLessThan(3);
    await scroll.evaluate(el => {
      // An async inline render can shrink and then grow before WebKit's scroll event.
      // Force layout across both steps, without performing a user scroll.
      const rail = el.querySelector<HTMLElement>('.messages-rail')!;
      rail.style.marginBottom = '-80px';
      void el.scrollHeight;
      rail.style.marginBottom = '44px';
      void el.scrollHeight;
    });
    await expect.poll(distance).toBeLessThan(3);
    await expect(page.getByRole('button', { name: '最新へ' })).toHaveCount(0);
  } finally { await app.cleanup(); }
});

test('reading older messages wins over simultaneous growth at the tail', async ({ page, isMobile }) => {
  // The same 300px reading gesture needs enough synthetic history even when
  // the one-row resting composer leaves more room for messages on mobile.
  const app = await scenario(page, { longHistory: true, historyLines: 48 });
  try {
    const rail = page.locator('.messages-scroll');
    await expect(page.getByText('手順の確認が終わりました。', {exact:true})).toBeInViewport();
    await expect.poll(() => rail.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(300);
    const distance = () => rail.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect.poll(distance).toBeLessThan(3);
    if (isMobile) {
      // Playwright WebKit mobile has no swipe API. Drive the touch handlers
      // with small moves and apply the corresponding native scroll outcome.
      await rail.evaluate(el => {
        const signal = (type: string, touches: Array<{clientX:number; clientY:number}>) => {
          const event = new Event(type, { bubbles: true });
          Object.defineProperty(event, 'touches', { value: touches });
          el.dispatchEvent(event);
        };
        signal('touchstart', [{clientX: 160, clientY: 180}]);
        for (let y = 181; y <= 185; y++) signal('touchmove', [{clientX: 160, clientY: y}]);
        el.querySelector<HTMLElement>('.messages-rail')!.style.marginBottom = '64px';
        el.scrollTop -= 300;
        signal('touchend', []);
      });
    } else {
      await rail.evaluate(el => {
        el.addEventListener('wheel', () => {
          el.querySelector<HTMLElement>('.messages-rail')!.style.marginBottom = '64px';
          void el.scrollHeight;
        }, { once: true });
      });
      const box = (await rail.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -300);
    }
    const jump = page.getByRole('button', { name: '最新へ' });
    await expect(jump).toBeVisible();
    await expect.poll(distance).toBeGreaterThan(100);
    await jump.click();
    await expect.poll(distance).toBeLessThan(3);
  } finally { await app.cleanup(); }
});

test('switching an answer tab with a much taller panel keeps the tab strip visible', async ({ page, isMobile }) => {
  const rows = Array.from({ length: 35 }, (_, i) => `<ui:text>内訳 ${i + 1}</ui:text>`).join('\n');
  const app = await scenario(page, { richAnswer: [
    '<ui state={{section:"summary"}}>',
    '<ui:tabs bind="section">',
    '<ui:tab id="summary" label="概要"><ui:text>短い概要</ui:text></ui:tab>',
    '<ui:tab id="details" label="長い内訳">', rows, '</ui:tab>',
    '</ui:tabs>', '</ui>',
  ].join('\n') });
  try {
    const strip = page.getByRole('tablist');
    const summary = strip.getByRole('tab', {name:'概要'});
    const details = strip.getByRole('tab', {name:'長い内訳'});
    await expect(details).toBeInViewport();
    const top = (await strip.boundingBox())!.y;
    if (isMobile) await details.tap();
    else { await summary.focus(); await summary.press('ArrowRight'); await expect(details).toBeFocused(); }
    await expect(details).toHaveAttribute('aria-selected','true');
    await expect(page.getByText('内訳 1', {exact:true})).toBeInViewport();
    const topAfter = await strip.evaluate(el => new Promise<number>(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => resolve(el.getBoundingClientRect().top)))));
    expect(Math.abs(topAfter - top)).toBeLessThan(5);
  } finally { await app.cleanup(); }
});
