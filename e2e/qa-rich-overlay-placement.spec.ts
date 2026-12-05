import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const copy = 'この料金には税と手数料を含みます。変更期限や払い戻し条件を変更前に必ず確認してください。';
const content = [
  '<ui state={{active:false}}>',
  ...Array.from({ length: 18 }, (_, i) => `<ui:text>予約条件の説明 ${i + 1}</ui:text>`),
  '<ui:card title="確認と詳細">',
  '<ui:stack direction="row">',
  '<ui:button label="前の条件を変更する" onClick={[{type:"toggle_state",key:"active"}]} />',
  '<ui:popover id="details">',
  '<ui:slot name="trigger"><ui:text>詳細</ui:text></ui:slot>',
  '<ui:slot name="content">',
  ...Array.from({ length: 10 }, (_, i) => `<ui:text>条件 ${i + 1}：${copy}</ui:text>`),
  '</ui:slot>',
  '</ui:popover>',
  '</ui:stack>',
  '<ui:stack direction="row">',
  '<ui:button label="別の条件を変更する" onClick={[{type:"toggle_state",key:"active"}]} />',
  `<ui:tooltip id="tip" content="${copy}"><ui:text>補足情報</ui:text></ui:tooltip>`,
  '</ui:stack>',
  '</ui:card>',
  ...Array.from({ length: 18 }, (_, i) => `<ui:text>別の予約条件 ${i + 1}</ui:text>`),
  '</ui>',
].join('\n');

async function withAnswer(page: Page, run: () => Promise<void>) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_overlay_placement');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '回答オーバーレイの配置' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId, id: 'qa-overlay-answer', role: 'assistant', contentText: content, status: 'completed' });
    await page.setViewportSize({ width: 375, height: 700 });
    await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
    await page.getByLabel('ユーザー名').fill('qa_overlay_placement');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.rich-document')).toHaveCount(1);
    await run();
  } finally {
    await app.cleanup();
  }
}

async function alignWithinScrollport(trigger: Locator, edge: 'top' | 'bottom') {
  await trigger.evaluate((element, edge) => {
    const scroll = element.closest('.messages-scroll')!;
    const viewport = scroll.getBoundingClientRect();
    const anchor = element.getBoundingClientRect();
    const desired = edge === 'top' ? viewport.top + 62 : viewport.bottom - 62;
    scroll.scrollTop += anchor.top - desired;
  }, edge);
}

async function scrollPastAnchor(anchor: Locator, visiblePixels: number) {
  return anchor.evaluate((element, pixels) => {
    const scroll = element.closest('.messages-scroll')!;
    const top = scroll.getBoundingClientRect().top;
    scroll.scrollTop += element.getBoundingClientRect().bottom - top - pixels;
    return scroll.scrollTop;
  }, visiblePixels);
}

async function placement(panel: Locator) {
  return panel.evaluate(element => {
    const panel = element.getBoundingClientRect();
    const anchor = element.parentElement!.getBoundingClientRect();
    const scrollport = element.closest('.messages-scroll')!.getBoundingClientRect();
    const view = window.visualViewport;
    const visualLeft = view?.offsetLeft ?? 0;
    const visualTop = view?.offsetTop ?? 0;
    const fits =
      panel.left >= Math.max(visualLeft, scrollport.left) + 7 &&
      panel.right <= Math.min(visualLeft + (view?.width ?? innerWidth), scrollport.right) - 7 &&
      panel.top >= Math.max(visualTop, scrollport.top) + 7 &&
      panel.bottom <= Math.min(visualTop + (view?.height ?? innerHeight), scrollport.bottom) - 7;
    return {
      fits,
      side: panel.bottom <= anchor.top + 1 ? 'above' : panel.top >= anchor.bottom - 1 ? 'below' : 'unanchored',
      canScroll: element.scrollHeight > element.clientHeight,
      scrolled: element.scrollTop > 0,
    };
  });
}

test('a long right-edge popover flips, scrolls internally and stays attached while the answer scrolls', async ({ page, hasTouch }, info) => {
  await withAnswer(page, async () => {
    const root = page.locator('[data-rich-node-id="details"]');
    const toggle = root.getByRole('button');
    const panel = root.getByRole('region');
    await alignWithinScrollport(toggle, 'bottom');
    if (hasTouch) await toggle.tap();
    else await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => placement(panel)).toMatchObject({ fits: true, side: 'above', canScroll: true });
    await panel.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect.poll(() => placement(panel)).toMatchObject({ scrolled: true });
    await page.screenshot({ path: info.outputPath('overlay-above.png'), animations: 'disabled' });

    await alignWithinScrollport(toggle, 'top');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => placement(panel)).toMatchObject({ fits: true, side: 'below' });
    await expect(panel).toContainText('条件 10');
    const anchor = root.locator('.rich-popover');
    await scrollPastAnchor(anchor, 4);
    await expect.poll(() => placement(panel)).toMatchObject({ fits: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const offscreenScroll = await scrollPastAnchor(anchor, -24);
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Escape');
    expect(await toggle.evaluate(element => element.closest('.messages-scroll')!.scrollTop)).toBeCloseTo(offscreenScroll, 0);

    await alignWithinScrollport(toggle, 'top');
    await expect(panel).toBeHidden();
    if (hasTouch) await toggle.tap();
    else await toggle.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();
  });
});

test('a right-edge tooltip stays within a narrow viewport without taking keyboard focus', async ({ page, hasTouch }, info) => {
  await withAnswer(page, async () => {
    const root = page.locator('[data-rich-node-id="tip"]');
    const trigger = root.locator('.rich-overlay-trigger');
    const tooltip = root.getByRole('tooltip');
    await alignWithinScrollport(trigger, 'top');
    if (hasTouch) await trigger.tap();
    else await trigger.hover();
    await expect(tooltip).toHaveText(copy);
    await expect(tooltip).not.toBeFocused();
    await expect.poll(() => placement(tooltip)).toMatchObject({ fits: true, side: 'below', canScroll: false });
    await page.screenshot({ path: info.outputPath('tooltip-contained.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    // A touch can have focused the trigger; leave and return to start a new focus session.
    if (!hasTouch) await page.mouse.move(5, 5);
    await page.getByRole('button', { name: '別の条件を変更する' }).focus();
    await trigger.focus();
    await expect(tooltip).toBeVisible();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAccessibleDescription(copy);
    await scrollPastAnchor(root.locator('.rich-tooltip'), -24);
    await expect(tooltip).toBeHidden();
    await alignWithinScrollport(trigger, 'top');
    await expect(tooltip).toBeHidden();
  });
});
