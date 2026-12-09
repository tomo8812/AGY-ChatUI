import { chooseComposerAction, composerActions, openFreshDraft } from './helpers/chatShellActions.js';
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
    await assertFullHitSize(composerActions(page));
    await assertFullHitSize(send(page));
    await expect(input(page)).toHaveAttribute('placeholder', 'メッセージ');
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(fits).toBe(true);
  }
  // Confirm an off-center attach tap actually opens the product file picker.
  await page.setViewportSize({ width: 375, height: 820 });
  await composerActions(page).tap({ position: { x: 3, y: 22 } });
  const panel = page.getByRole('group', { name: '添付とスキル', exact: true });
  await expect(panel).toBeVisible();
  // The native-style surface initially scales from its lower-left anchor.
  // Measure the 44px contract at rest; opening frames are checked by the
  // separate attachment-motion actor with a real center hit in every frame.
  await panel.evaluate(async (element) => {
    getComputedStyle(element).transform;
    const animations = element.getAnimations().filter(animation =>
      Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Infinity));
    await Promise.all(animations.map(animation => animation.finished));
  });
  await assertFullHitSize(button(page, 'ファイルを添付'));
  const picker = page.waitForEvent('filechooser');
  await button(page, 'ファイルを添付').tap({ position: { x: 3, y: 22 } });
  await (await picker).setFiles({ name: 'hit-target.txt', mimeType: 'text/plain', buffer: Buffer.from('Touch attachment') });
  await expect(chip(page, 'hit-target.txt')).toBeVisible();
  await input(page).fill('[ACCEPTANCE_CHAT_STREAM] Stop at this partial answer');
  await send(page).tap({ position: { x: 3, y: 22 } });
  await expect(page.locator('.assistant-markdown .md-body')).not.toBeEmpty();
  const stop = button(page, '生成を停止');
  await expect(stop).toBeEnabled();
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
  await expect(input(page)).toHaveAccessibleDescription(/下書きはこのタブのみ。別端末には同期されません。/);
  await input(page).evaluate((node: HTMLTextAreaElement) => { node.focus(); node.setSelectionRange(4, 11); });
  const skills = composerActions(page);
  await chooseComposerAction(page,'スキル・コマンド一覧');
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

actor('latest jump is icon-only, follows explicit reading intent, and resets in the next chat', async ({ page, world }, info) => {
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
  await expect(latest).toHaveText('');
  await expect(latest.locator('svg')).toHaveCount(1);
  await assertFullHitSize(latest);
  const jumpBox = (await latest.boundingBox())!;
  const dockBox = (await page.locator('.composer-dock').boundingBox())!;
  expect(jumpBox.x + jumpBox.width / 2).toBeCloseTo(dockBox.x + dockBox.width / 2, 0);
  expect(jumpBox.y + jumpBox.height).toBeLessThanOrEqual(dockBox.y);
  if (info.project.name === 'iphone-webkit') await latest.tap({ position: { x: 3, y: 22 } });
  else await latest.click();
  await expect(latest).toHaveCount(0);
  await expect.poll(() => rail.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(24);
  await rail.evaluate((el) => { el.scrollTop = 0; });
  await expect(latest).toBeVisible();
  const appended = 'A new answer from another actor';
  expect((await world.client.request('POST', `/api/chats/${chatId}/messages`, { text: appended })).status).toBe(202);
  await expect(page.locator('.assistant-markdown').filter({ hasText: appended })).toHaveCount(1);
  await expect(latest).toBeVisible();
  expect(await rail.evaluate((el) => el.scrollTop)).toBeLessThan(25);
  await openFreshDraft(page);
  await expect(latest).toHaveCount(0);
  await expect(input(page)).toHaveValue('');
});

actor('IME composition cannot be sent through Enter or the composer submit boundary', async ({ page, world }, info) => {
  const field = input(page);
  await field.focus();
  await field.dispatchEvent('compositionstart', { data: '' });
  await field.fill('へんかんちゅう');
  const submit = send(page);
  await expect(submit).toBeDisabled();
  await field.press('Enter');
  // Exercise the final form boundary, not only the disabled visual button.
  await field.evaluate((el: HTMLTextAreaElement) => el.form?.requestSubmit());
  expect(world.ctx.db.listChats(world.userId)).toHaveLength(0);
  await field.dispatchEvent('compositionend', { data: '変換中' });
  await field.fill('変換中の本文を確定しました');
  await expect(submit).toBeEnabled();
  if (info.project.name === 'iphone-webkit') await submit.tap();
  else await submit.click();
  await expect.poll(() => world.ctx.db.listChats(world.userId).flatMap(chat =>
    world.ctx.db.listMessages(world.userId, chat.id).filter(message => message.role === 'user').map(message => message.contentText)
  )).toEqual(['変換中の本文を確定しました']);
});

actor('a new chat is not blocked by an unfinished composition from the old draft', async ({ page, world }) => {
  const field = input(page);
  await field.focus();
  await field.dispatchEvent('compositionstart', { data: '' });
  await field.fill('切り替える前の未確定文字');
  await expect(send(page)).toBeDisabled();
  await field.blur();
  await expect(send(page)).toBeDisabled();
  // Browsers do not always send compositionend on a view switch.
  await openFreshDraft(page);
  await expect(field).toHaveValue('');
  await field.fill('違う下書きを送信する');
  await expect(send(page)).toBeEnabled();
  await send(page).click();
  await expect.poll(() => world.ctx.db.listChats(world.userId).flatMap(chat =>
    world.ctx.db.listMessages(world.userId, chat.id).filter(message => message.role === 'user').map(message => message.contentText)
  )).toEqual(['違う下書きを送信する']);
});

for (const accepted of [true, false]) {
  actor(`the primary composer slot keeps the disabled send icon until ${accepted ? 'acceptance' : 'rejection'}`, async ({ page, world }, info) => {
    const created = await world.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '送信結果を待つ' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    await page.goto(`${world.baseUrl}/?chatId=${chatId}`);
    const message = '[ACCEPTANCE_CHAT_STREAM] 送信結果を待つ入力';
    await input(page).fill(message);
    await input(page).blur();
    const original = await send(page).boundingBox();
    expect(original).not.toBeNull();
    let submitted = 0;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const endpoint = `**/api/chats/${chatId}/messages`;
    await page.route(endpoint, async route => {
      if (route.request().method() !== 'POST') { await route.continue(); return; }
      submitted += 1;
      await pending;
      if (accepted) { await route.continue(); return; }
      await route.fulfill({ status: 400, json: { error: 'INVALID_INPUT', message: '送信を受け付けられませんでした。' } });
    });
    const primary = page.locator('.composer-box .send-btn');
    const stop = button(page, '生成を停止');
    try {
      if (info.project.name === 'iphone-webkit') await send(page).tap();
      else await send(page).click();
      await expect.poll(() => submitted).toBe(1);
      await expect(input(page)).toHaveValue('');
      await expect(primary).toBeVisible();
      expect(await primary.evaluate(node => Number(getComputedStyle(node).opacity))).toBeGreaterThan(0.4);
      await expect(primary).toHaveAttribute('data-send-pending', 'true');
      await expect(primary).toBeDisabled();
      await expect(primary.locator('svg')).toHaveCount(1);
      await expect(stop).toHaveCount(0);
      await expect(button(page, '待機を取り消す')).toHaveCount(0);
      expect(world.ctx.db.listMessages(world.userId, chatId)).toHaveLength(0);
      const waiting = (await primary.boundingBox())!;
      // With the draft cleared the iPhone dock intentionally contracts.
      // The stable location to compare is its pending-to-Stop transition.
      expect(waiting.width).toBe(original!.width);
      if (info.project.name === 'iphone-webkit') {
        expect(waiting.width).toBeGreaterThanOrEqual(44);
        expect(waiting.height).toBeGreaterThanOrEqual(44);
      }
      // Emulate a second real press and direct form submission while the first
      // POST is held. Neither may create a second outbound request.
      if (info.project.name === 'iphone-webkit') await page.touchscreen.tap(waiting.x + waiting.width / 2, waiting.y + waiting.height / 2);
      else await page.mouse.click(waiting.x + waiting.width / 2, waiting.y + waiting.height / 2);
      await input(page).evaluate((element: HTMLTextAreaElement) => element.form?.requestSubmit());
      expect(submitted).toBe(1);
      finish();
      if (accepted) {
        await expect(stop).toBeEnabled();
        await expect(page.locator('[data-send-pending]')).toHaveCount(0);
        const stopping = (await stop.boundingBox())!;
        expect(Math.abs(stopping.x + stopping.width / 2 - (waiting.x + waiting.width / 2))).toBeLessThanOrEqual(1);
        expect(Math.abs(stopping.y + stopping.height / 2 - (waiting.y + waiting.height / 2))).toBeLessThanOrEqual(1);
        await stop.click();
        await expect.poll(() => world.ctx.db.listMessages(world.userId, chatId).find(item => item.role === 'assistant')?.status).toBe('cancelled');
        expect(world.ctx.db.listMessages(world.userId, chatId).filter(item => item.role === 'user').map(item => item.contentText)).toEqual([message]);
      } else {
        await expect(input(page)).toHaveValue(message);
        await expect(send(page)).toBeEnabled();
        await expect(page.locator('[data-send-pending]')).toHaveCount(0);
        await expect(stop).toHaveCount(0);
        expect(world.ctx.db.listMessages(world.userId, chatId)).toHaveLength(0);
      }
      expect(submitted).toBe(1);
    } finally {
      finish();
      await page.unroute(endpoint);
    }
  });
}

actor('a held send indicator follows only its original chat through history navigation', async ({ page, world }, info) => {
  const create = async (title: string) => {
    const response = await world.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    expect(response.status).toBe(201);
    const id = response.data.chat.id;
    // Empty drafting shells are intentionally excluded from history.
    world.ctx.db.createMessage({ id: 'seed-' + id, chatId: id, userId: world.userId,
      role: 'assistant', status: 'completed', contentText: title + 'の以前の回答' });
    return id;
  };
  const from = await create('送信元のチャット');
  const other = await create('別のチャット');
  await page.goto(`${world.baseUrl}/?chatId=${from}`);
  const message = '[ACCEPTANCE_CHAT_STREAM] 送信元にだけ残る状態';
  await input(page).fill(message);
  await input(page).blur();
  let sent = 0;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const endpoint = `**/api/chats/${from}/messages`;
  await page.route(endpoint, async route => {
    if (route.request().method() === 'POST') { sent++; await wait; }
    await route.continue();
  });
  const select = async (title: string) => {
    if (info.project.name === 'iphone-webkit') await button(page, 'メニューを開く').tap();
    const row = page.locator('#main-sidebar .chat-item-main').filter({ hasText: title });
    if (info.project.name === 'iphone-webkit') await row.tap();
    else await row.click();
  };
  const indicator = page.locator('.composer-box [data-send-pending]');
  try {
    if (info.project.name === 'iphone-webkit') await send(page).tap(); else await send(page).click();
    await expect.poll(() => sent).toBe(1);
    await expect(indicator).toBeVisible();
    await select('別のチャット');
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBe(other);
    await expect(input(page)).toHaveValue('');
    await expect(indicator).toHaveCount(0);
    await expect(button(page, '生成を停止')).toHaveCount(0);
    await select('送信元のチャット');
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBe(from);
    await expect(indicator).toBeVisible();
    await expect(indicator).toBeDisabled();
    release();
    await expect(button(page, '生成を停止')).toBeEnabled();
    await expect(indicator).toHaveCount(0);
    await button(page, '生成を停止').click();
    await expect.poll(() => world.ctx.db.listMessages(world.userId, from).findLast(item => item.role === 'assistant' && item.id !== 'seed-' + from)?.status).toBe('cancelled');
    expect(world.ctx.db.listMessages(world.userId, from).filter(item => item.role === 'user').map(item => item.contentText)).toEqual([message]);
    expect(world.ctx.db.listMessages(world.userId, other).map(item => item.id)).toEqual(['seed-' + other]);
    expect(sent).toBe(1);
  } finally {
    release();
    await page.unroute(endpoint);
  }
});

actor('desktop Enter closes attachment actions on an existing chat before HTTP acceptance', async ({ page, world, hasTouch }) => {
  test.skip(hasTouch, 'Desktop Enter submits; iPhone Return inserts a newline.');
  const created = await world.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '添付メニューから入力へ' });
  expect(created.status).toBe(201);
  const { id } = created.data.chat;
  await page.goto(`${world.baseUrl}/?chatId=${id}`);
  const draft = '添付メニューを閉じて続ける';
  const field = input(page);
  const trigger = composerActions(page);
  const panel = page.getByRole('group', { name: '添付とスキル', exact: true });
  const url = `**/api/chats/${id}/messages`;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route(url, async route => {
    if (route.request().method() === 'POST') { requests++; await gate; }
    await route.continue();
  });
  try {
    await field.fill(draft);
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(field).toBeFocused();
    await field.press('Enter');
    await expect.poll(() => requests).toBe(1);
    await expect(field).toHaveValue('');
    await expect(panel).toHaveCount(0, { timeout: 1500 });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(button(page, '生成を停止')).toHaveCount(0);
  } finally { release(); }
  await expect(page.locator('.msg-row.user')).toContainText(draft);
  await expect.poll(() => world.ctx.db.listMessages(world.userId, id)
    .filter(message => message.role === 'user').map(message => message.contentText)).toEqual([draft]);
});
