import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy, type TestApiClient } from '../server/tests/helpers/test-harness.js';

const input = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const chip = (page: Page, file: string) => button(page, `${file} を添付から除外`);
const send = (page: Page) => button(page, '送信');

const actor = test.extend<{ world: Awaited<ReturnType<typeof createTestServer>> & { userId: string; client: TestApiClient } }>({
  world: async ({ page }, use) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const { userId, client } = await registerAndSeedAgy(server, 'composer_actor');
      await page.goto(server.baseUrl);
      await page.getByLabel('ユーザー名').fill('composer_actor');
      await page.getByLabel('パスワード').fill('password123');
      await button(page, 'ログイン').click();
      await expect(input(page)).toBeVisible();
      await use({ ...server, userId, client });
    } finally {
      await server.cleanup();
    }
  },
});

async function assertFullHitSize(control: Locator) {
  await expect(control).toBeVisible();
  const geometry = await control.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const midX = (rect.left + rect.right) / 2;
    const midY = (rect.top + rect.bottom) / 2;
    const points = [[rect.left + 2, midY], [rect.right - 2, midY], [midX, rect.top + 2], [midX, rect.bottom - 2]];
    const hits = points.map(([x, y]) => document.elementFromPoint(x, y));
    return { w: rect.width, h: rect.height, hit: hits.every((item) => element.contains(item)),
      label: element.getAttribute('aria-label'), hits: hits.map((item) => item?.className) };
  });
  expect(geometry.w).toBeGreaterThanOrEqual(44);
  expect(geometry.h).toBeGreaterThanOrEqual(44);
  expect(geometry.hit, JSON.stringify(geometry)).toBe(true);
}

actor('mobile composer has real 44px attachment, send and stop targets at 375–430px', async ({ page, world }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Touch hit targets use iPhone WebKit');
  await expect(page.locator('html')).toHaveAttribute('data-device-class', 'mobile-touch');
  await input(page).fill('Ready to send');
  await input(page).blur();
  for (const width of [375, 390, 430]) {
    await page.setViewportSize({ width, height: 820 });
    await assertFullHitSize(button(page, 'ファイルを添付'));
    await assertFullHitSize(send(page));
    await expect(input(page)).toHaveAttribute('placeholder', 'メッセージを入力');
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(fits).toBe(true);
  }
  // Confirm an off-center attach tap actually opens the product file picker.
  await page.setViewportSize({ width: 375, height: 820 });
  const picker = page.waitForEvent('filechooser');
  await button(page, 'ファイルを添付').tap({ position: { x: 3, y: 22 } });
  await (await picker).setFiles({ name: 'hit-target.txt', mimeType: 'text/plain', buffer: Buffer.from('Touch attachment') });
  await expect(chip(page, 'hit-target.txt')).toBeVisible();
  await input(page).fill('[ACCEPTANCE_CHAT_STREAM] Stop at this partial answer');
  await send(page).tap({ position: { x: 3, y: 22 } });
  await expect(page.locator('.assistant-markdown .stream-cursor')).toBeVisible();
  const stop = button(page, '生成を停止');
  for (const width of [430, 390, 375]) {
    await page.setViewportSize({ width, height: 820 });
    await expect(input(page)).toHaveAttribute('placeholder', '続けて入力');
    await assertFullHitSize(stop);
  }
  await stop.tap({ position: { x: 3, y: 22 } });
  const chatId = new URL(page.url()).searchParams.get('chatId')!;
  await expect.poll(() => world.ctx.db.listMessages(world.userId, chatId).find((message) => message.role === 'assistant')?.status).toBe('cancelled');
  await expect(page.getByText('（生成がキャンセルされました）')).toBeVisible();
});

actor('opening the skills list preserves draft text, selection, attachments and direct slash input', async ({ page, world }, info) => {
  const body = '前の本文 next selection tail';
  await input(page).fill(body);
  await page.locator('.composer-box input[type=file]').setInputFiles({
    name: 'skills-draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Remain in draft'),
  });
  await expect(chip(page, 'skills-draft.txt')).toBeVisible();
  await expect(page.getByText('下書きはこのタブのみ。別端末には同期されません。')).toBeVisible();
  await input(page).evaluate((node: HTMLTextAreaElement) => { node.focus(); node.setSelectionRange(4, 11); });
  const skills = button(page, 'スキル・コマンド一覧');
  if (info.project.name === 'iphone-webkit') await skills.tap();
  else await skills.click();
  await expect(skills).toHaveAttribute('aria-expanded', 'true');
  await expect(input(page)).toHaveValue(body);
  await expect.poll(() => input(page).evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([4, 11]);
  await expect(chip(page, 'skills-draft.txt')).toBeVisible();
  const composingEnterAcceptedByIme = await input(page).evaluate((node) =>
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })));
  expect(composingEnterAcceptedByIme).toBe(true);
  await expect(input(page)).toHaveValue(body);
  await skills.click();
  await expect(skills).toHaveAttribute('aria-expanded', 'false');
  await input(page).fill('/comp');
  await expect(page.locator('.slash-palette').getByText('/compact', { exact: true })).toBeVisible();
  await input(page).press('Tab');
  await expect(input(page)).toHaveValue('/compact ');
  await expect(chip(page, 'skills-draft.txt')).toBeVisible();
  const chatId = new URL(page.url()).searchParams.get('chatId')!;
  expect(world.ctx.db.listMessages(world.userId, chatId)).toHaveLength(0);
});

actor('latest jump is offered only while reading history and resets in the next chat', async ({ page, world }) => {
  const latest = button(page, '最新へ');
  const created = await world.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'History reading' });
  expect(created.status).toBe(201);
  const chatId = created.data.chat.id;
  await page.goto(`${world.baseUrl}/?chatId=${chatId}`);
  await expect(input(page)).toBeVisible();
  await expect(latest).toHaveCount(0);
  for (let i = 0; i < 3; i += 1) {
    const marker = `Message ${i} history`;
    const body = [marker, ...Array.from({ length: 9 }, (_, line) => `Line ${line} with extra text for a long conversation`)].join('\n\n');
    expect((await world.client.request('POST', `/api/chats/${chatId}/messages`, { text: body })).status).toBe(202);
    await expect.poll(() => world.ctx.db.listMessages(world.userId, chatId)
      .filter((message) => message.role === 'assistant' && message.status === 'completed').length).toBe(i + 1);
    await expect(page.locator('.assistant-markdown').filter({ hasText: marker })).toHaveCount(1);
  }
  const rail = page.locator('.messages-scroll');
  await expect.poll(() => rail.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(24);
  await expect(latest).toHaveCount(0);
  await rail.evaluate((el) => { el.scrollTop = 0; });
  await expect(latest).toBeVisible();
  await latest.click();
  await expect(latest).toHaveCount(0);
  await expect.poll(() => rail.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(24);
  await rail.evaluate((el) => { el.scrollTop = 0; });
  await expect(latest).toBeVisible();
  const appended = 'A new answer from another actor';
  expect((await world.client.request('POST', `/api/chats/${chatId}/messages`, { text: appended })).status).toBe(202);
  await expect(page.locator('.assistant-markdown').filter({ hasText: appended })).toHaveCount(1);
  await expect(latest).toBeVisible();
  expect(await rail.evaluate((el) => el.scrollTop)).toBeLessThan(25);
  await page.locator('.header-bar').getByRole('button', { name: '新しいチャット', exact: true }).click();
  await expect(latest).toHaveCount(0);
  await expect(input(page)).toHaveValue('');
});
