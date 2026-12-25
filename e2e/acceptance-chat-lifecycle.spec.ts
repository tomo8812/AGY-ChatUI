import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'acceptance_lifecycle';
const input = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const history = (page: Page) => page.locator('.sidebar');
const chatRow = (page: Page, title: string) => history(page).locator('.chat-item')
  .filter({ has: page.getByRole('button', { name: title, exact: true }) });
const toggleSidebar = (page: Page) => page.getByRole('button', { name: 'メニューを開く' });
const messageRow = (page: Page, text: string) =>
  page.locator('.msg-row.user').filter({ has: page.getByText(text, { exact: true }) });
const sendButton = (page: Page) => page.getByRole('button', { name: '送信', exact: true });
const stagedAttachment = (page: Page, filename: string) =>
  page.getByRole('button', { name: `${filename} を添付から除外`, exact: true });

type World = Awaited<ReturnType<typeof createTestServer>> & Awaited<ReturnType<typeof registerAndSeedAgy>>;
const lifecycle = test.extend<{ world: World }>({
  world: async ({ page }, use) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const user = await registerAndSeedAgy(server, username);
      await page.goto(server.baseUrl);
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(input(page)).toBeVisible();
      await expect(page.locator('.sync-badge.warn')).toHaveCount(0);
      await use({ ...server, ...user });
    } finally {
      await server.cleanup();
    }
  },
});

async function showHistory(page: Page) {
  await expect(page.locator('.header-bar')).toBeVisible();
  if (await toggleSidebar(page).isVisible() &&
      !(await history(page).evaluate((element) => element.classList.contains('open')))) {
    await toggleSidebar(page).click();
  }
  await expect(history(page).getByRole('button', { name: '履歴を検索', exact: true })).toBeVisible();
}

async function hideHistory(page: Page) {
  const dismiss = page.locator('.sidebar-backdrop[data-open="true"]');
  if (await dismiss.isVisible()) {
    const bounds = await dismiss.boundingBox();
    if (!bounds) throw new Error('The open history drawer has no backdrop');
    await dismiss.click({ position: { x: bounds.width - 8, y: 12 } });
  }
}

async function selectChat(page: Page, title: string) {
  await showHistory(page);
  await chatRow(page, title).getByRole('button', { name: title, exact: true }).click();
  await expect(input(page)).toBeVisible();
}

async function rename(page: Page, title: string, next: string, key: 'Enter' | 'Escape' = 'Enter') {
  await showHistory(page);
  const row = chatRow(page, title);
  await (await sidebarAction(page, row, title, 'rename')).click();
  const editor = history(page).locator('.chat-rename-input input');
  await editor.fill(next);
  await editor.press(key);
  await expect(chatRow(page, key === 'Enter' ? next : title)).toBeVisible();
}

function selectedId(page: Page) {
  const id = new URL(page.url()).searchParams.get('chatId');
  if (!id) throw new Error('Expected selected chat in the product URL');
  return id;
}

async function sendFresh(page: Page, body: string) {
  await hideHistory(page);
  await page.getByRole('button', { name: '新しいチャット', exact: true }).click();
  await input(page).fill(body);
  await sendButton(page).click();
  await expect(messageRow(page, body)).toHaveCount(1);
  await expect(page.locator('.assistant-markdown').filter({ hasText: body })).toBeVisible();
  await expect(sendButton(page)).toBeVisible();
  await expect(page).toHaveURL(/\?chatId=/);
  return selectedId(page);
}

async function stageFile(page: Page, filename: string) {
  await page.locator('.composer-box input[type=file]').setInputFiles({
    name: filename,
    mimeType: 'text/plain',
    buffer: Buffer.from(`Body of ${filename}`),
  });
  await expect(stagedAttachment(page, filename)).toBeVisible();
}

lifecycle('[C08] create first message, cancel and save a rename, then find it in refreshed history', async ({ page, world }) => {
  const first = 'Lifecycle original chat';
  const title = 'Renamed acceptance archive';
  const chatId = await sendFresh(page, first);
  const originalTitle = world.ctx.db.getChat(world.userId, chatId)!.title;
  await rename(page, originalTitle, 'This rename is cancelled', 'Escape');
  expect(world.ctx.db.getChat(world.userId, chatId)?.title).toBe(originalTitle);
  await rename(page, originalTitle, title);
  await expect.poll(() => world.ctx.db.getChat(world.userId, chatId)?.title).toBe(title);

  await page.reload();
  await expect(messageRow(page, first)).toHaveCount(1);
  await sendFresh(page, 'Lifecycle search decoy');
  await showHistory(page);
  await expect(chatRow(page, 'Lifecycle search decoy')).toBeVisible();
  await history(page).getByRole('button', { name: '履歴を検索' }).click();
  const searchDialog = page.getByRole('dialog', { name: 'チャット履歴を検索', exact: true });
  const search = searchDialog.getByRole('searchbox', { name: 'タイトルやメッセージを検索' });
  await search.fill('No matching acceptance archive');
  await expect(searchDialog.getByText('一致するチャットがありません', { exact: true })).toBeVisible();
  await search.fill('Renamed acceptance');
  const result = searchDialog.getByRole('button', { name: new RegExp(title) });
  await expect(result).toBeVisible();
  await expect(searchDialog.getByRole('button', { name: /Lifecycle search decoy/ })).toHaveCount(0);
  await result.click();
  await expect(searchDialog).toHaveCount(0);
  expect(selectedId(page)).toBe(chatId);
  await expect(messageRow(page, first)).toHaveCount(1);
  await expect(messageRow(page, 'Lifecycle search decoy')).toHaveCount(0);
});

lifecycle('[C09] switch two product chats without merging their drafts and send only attached files', async ({ page, world }) => {
  const titleA = 'Draft isolation chat A';
  const titleB = 'Draft isolation chat B';
  const a = await sendFresh(page, titleA);
  const b = await sendFresh(page, titleB);
  await input(page).fill('Unsent B');
  await stageFile(page, 'keep-b.txt');
  await stageFile(page, 'remove-b.txt');

  await selectChat(page, titleA);
  await expect(input(page)).toHaveValue('');
  await expect(stagedAttachment(page, 'keep-b.txt')).toHaveCount(0);
  await input(page).fill('Unsent A');
  await stageFile(page, 'keep-a.txt');

  await selectChat(page, titleB);
  await expect(input(page)).toHaveValue('Unsent B');
  await expect(stagedAttachment(page, 'keep-b.txt')).toBeVisible();
  await expect(stagedAttachment(page, 'remove-b.txt')).toBeVisible();
  await expect(stagedAttachment(page, 'keep-a.txt')).toHaveCount(0);
  await stagedAttachment(page, 'remove-b.txt').click();
  await sendButton(page).click();
  await expect(messageRow(page, 'Unsent B').getByRole('button', { name: 'keep-b.txt', exact: true })).toBeVisible();
  await expect(messageRow(page, 'Unsent B').getByRole('button', { name: 'remove-b.txt', exact: true })).toHaveCount(0);

  await selectChat(page, titleA);
  await expect(input(page)).toHaveValue('Unsent A');
  await expect(stagedAttachment(page, 'keep-a.txt')).toBeVisible();
  await expect(stagedAttachment(page, 'keep-b.txt')).toHaveCount(0);
  expect(world.ctx.db.listMessages(world.userId, a).filter((message) => message.role === 'user')
    .map((message) => message.contentText)).toEqual([titleA]);
  expect(world.ctx.db.listMessages(world.userId, b).find((message) => message.contentText === 'Unsent B')
    ?.attachments.map((file) => file.filename)).toEqual(['keep-b.txt']);
});

lifecycle('[C10] composer presents slash commands, respects multiline entry, stops active output and sends again', async ({ page, world }, info) => {
  const chatId = await sendFresh(page, 'Keyboard lifecycle chat');
  await input(page).fill('/');
  await expect(page.getByText('/compact', { exact: true })).toBeVisible();
  await expect(page.locator('.slash-palette-item[aria-selected="true"]')).toHaveCount(0);
  await input(page).press('ArrowDown');
  await expect(page.locator('.slash-palette-item[aria-selected="true"]')).toHaveCount(1);
  await input(page).fill('/comp');
  await expect(page.locator('.slash-palette-item[aria-selected="true"]')).toHaveCount(0);
  await input(page).press('Tab');
  await expect(input(page)).toHaveValue('/compact ');
  await expect.poll(() => world.ctx.db.listMessages(world.userId, chatId).length).toBe(2);
  await input(page).clear();

  await input(page).fill('[ACCEPTANCE_CHAT_STREAM] First line');
  await input(page).press('End');
  await input(page).press('Shift+Enter');
  await input(page).pressSequentially('Second line');
  const body = '[ACCEPTANCE_CHAT_STREAM] First line\nSecond line';
  await expect(input(page)).toHaveValue(body);
  expect(world.ctx.db.listMessages(world.userId, chatId)).toHaveLength(2);
  if (info.project.name === 'iphone-webkit') {
    // Enter is a keyboard newline in the touch composer; the button is the send control.
    await input(page).press('Enter');
    await expect(input(page)).toHaveValue(`${body}\n`);
    expect(world.ctx.db.listMessages(world.userId, chatId)).toHaveLength(2);
    await sendButton(page).click();
  } else {
    await input(page).press('Enter');
  }

  const stop = page.getByRole('button', { name: /^(生成を停止|待機を取り消す)$/ });
  const tactileStop = page.locator('input[switch][aria-label="生成・キューを停止"]');
  await expect.poll(async () => (await tactileStop.isVisible()) || (await stop.isVisible())).toBe(true);
  await expect(page.locator('.assistant-markdown .stream-cursor')).toHaveCount(1);
  await expect.poll(() => world.ctx.db.listMessages(world.userId, chatId).find(
    (message) => message.role === 'user' && message.contentText.startsWith('[ACCEPTANCE_CHAT_STREAM]')
  )?.contentText.trimEnd()).toBe(body);
  if (await tactileStop.isVisible()) await tactileStop.click();
  else await stop.click();
  await expect.poll(() => world.ctx.db.listMessages(world.userId, chatId).filter(
    (message) => message.role === 'assistant'
  ).map(({ status }) => status)).toEqual(['completed', 'cancelled']);

  const next = 'Next message after stop';
  await input(page).fill(next);
  await sendButton(page).click();
  await expect(page.locator('.assistant-markdown').filter({ hasText: next })).toBeVisible();
  await expect.poll(() => world.ctx.db.listMessages(world.userId, chatId).filter(
    (message) => message.role === 'assistant'
  ).map(({ status }) => status)).toEqual(['completed', 'cancelled', 'completed']);
});

async function deleteFromHistory(page: Page, title: string, confirm: boolean) {
  await showHistory(page);
  const row = chatRow(page, title);
  const remove = await sidebarAction(page, row, title, 'delete');
  const dialog = page.waitForEvent('dialog');
  await Promise.all([
    dialog.then(async (prompt) => {
      expect(prompt.type()).toBe('confirm');
      expect(prompt.message()).toContain(title);
      if (confirm) await prompt.accept();
      else await prompt.dismiss();
    }),
    remove.click(),
  ]);
  if (!confirm) {
    const sheet = page.getByRole('dialog', { name: `「${title}」の操作`, exact: true });
    await page.keyboard.press('Escape');
    await expect(sheet).not.toBeVisible();
  }
}

lifecycle('[C11] cancel deletion, then confirm in one tab and re-open the unaffected chat in another', async ({ page, world }) => {
  const titleA = 'Delete target acceptance';
  const titleB = 'Keep unrelated acceptance';
  const target = await sendFresh(page, titleA);
  const keep = await sendFresh(page, titleB);
  const anotherTab = await page.context().newPage();
  try {
    await anotherTab.goto(new URL(`/?chatId=${target}`, world.baseUrl).href);
    await expect(messageRow(anotherTab, titleA)).toHaveCount(1);
    await page.bringToFront();

    await deleteFromHistory(page, titleA, false);
    await expect(chatRow(page, titleA)).toBeVisible();
    await expect(messageRow(anotherTab, titleA)).toHaveCount(1);
    expect(world.ctx.db.getChat(world.userId, target)?.title).toBe(titleA);

    await deleteFromHistory(page, titleA, true);
    await expect(chatRow(page, titleA)).toHaveCount(0);
    await expect(messageRow(anotherTab, titleA)).toHaveCount(0);
    await expect.poll(() => world.ctx.db.getChat(world.userId, target) ?? null).toBeNull();
    expect((await world.client.request('GET', `/api/chats/${target}`)).status).toBe(404);

    await anotherTab.reload();
    await showHistory(anotherTab);
    await expect(chatRow(anotherTab, titleA)).toHaveCount(0);
    await selectChat(anotherTab, titleB);
    expect(selectedId(anotherTab)).toBe(keep);
    await expect(messageRow(anotherTab, titleB)).toHaveCount(1);
    expect(world.ctx.db.listMessages(world.userId, keep).filter((message) => message.role === 'user')
      .map((message) => message.contentText)).toEqual([titleB]);
  } finally {
    await anotherTab.close();
  }
});

lifecycle('the matching v87 header has one sidebar affordance and a centered context value', async ({ page, world }) => {
  const mobile = await page.evaluate(() => document.documentElement.dataset.layoutMode === 'mobile');
  const contextButton = page.getByRole('button', { name: /コンテキスト利用量/ });
  await expect(contextButton).toHaveCSS('width','44px');
  await expect(contextButton).toHaveCSS('height','44px');
  await expect(contextButton.locator('.context-ring-face')).toHaveCount(1);
  const geometry = await contextButton.locator('.context-ring-face').evaluate((face) => {
    const ring = face.querySelector('svg')!.getBoundingClientRect();
    const value = face.querySelector('.context-ring-value')!.getBoundingClientRect();
    return { width: ring.width, height: ring.height, dx: Math.abs((ring.left + ring.width / 2) - (value.left + value.width / 2)),
      dy: Math.abs((ring.top + ring.height / 2) - (value.top + value.height / 2)) };
  });
  expect(geometry.width).toBe(36);
  expect(geometry.height).toBe(36);
  expect(geometry.dx).toBeLessThanOrEqual(1);
  expect(geometry.dy).toBeLessThanOrEqual(1);

  if (mobile) {
    await expect(toggleSidebar(page)).toHaveCount(1);
    await toggleSidebar(page).click();
    await expect(history(page)).toBeVisible();
    await history(page).getByRole('button', { name: 'サイドバーを閉じる', exact: true }).click();
    await expect(toggleSidebar(page)).toBeVisible();
  } else {
    await expect(toggleSidebar(page)).toHaveCount(0);
    await history(page).getByRole('button', { name: 'サイドバーを閉じる', exact: true }).click();
    const reopen = page.getByRole('button', { name: 'サイドバーを開く', exact: true });
    await expect(reopen).toHaveCount(1);
    await reopen.click();
    await expect(reopen).toHaveCount(0);
    await expect(history(page)).toBeVisible();
  }
});

lifecycle('the measured context ring fits its value and the mobile quota stays centered', async ({ page, world }) => {
  // Use persisted product data, including the reported small fractional value.
  const created = await world.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Measured header' });
  expect(created.status).toBe(201);
  const chatId = created.data.chat.id;
  world.ctx.db.updateChat(world.userId, chatId, { contextUsed: 1700, contextSize: 100000 });
  await page.goto(world.baseUrl + '/?chatId=' + chatId);
  const button = page.getByRole('button', {name:'コンテキスト利用量 1.7%'});
  await expect(button).toBeVisible();
  const rects = await button.evaluate(el => {
    const ring = el.querySelector('svg')!.getBoundingClientRect();
    const value = el.querySelector('.context-ring-value')!.getBoundingClientRect();
    const outer = el.getBoundingClientRect();
    return {width: ring.width, height:ring.height,
      dx: Math.abs((ring.left + ring.width / 2) - (outer.left + outer.width / 2)),
      dy: Math.abs((ring.top + ring.height / 2) - (outer.top + outer.height / 2)),
      contains: value.left >= ring.left && value.right <= ring.right &&
      value.top >= ring.top && value.bottom <= ring.bottom};
  });
  expect(rects).toMatchObject({width:36,height:36,contains:true});
  expect(rects.dx).toBeLessThanOrEqual(1);
  expect(rects.dy).toBeLessThanOrEqual(1);
  const quotaAlignment = await page.locator('.quota-anchor .pill-btn').evaluate(el => {
    const icon = el.querySelector('svg')!.getBoundingClientRect();
    const label = el.querySelector('.quota-pill-label')!.getBoundingClientRect();
    return { dy: Math.abs((icon.top + icon.height / 2) - (label.top + label.height / 2)),
      gap: label.left - icon.right };
  });
  expect(quotaAlignment.dy).toBeLessThanOrEqual(1);
  expect(quotaAlignment.gap).toBeGreaterThanOrEqual(4);
  await button.click();
  await expect(page.getByRole('dialog',{name:'コンテキスト利用量'})).toContainText('1,700 / 100,000');
  await page.keyboard.press('Escape');

  const mobile = await page.evaluate(() => document.documentElement.dataset.layoutMode === 'mobile');
  if (mobile) {
    const assertLayout = async (centered: boolean) => {
      const geometry = await page.locator('.header-bar').evaluate(el => {
        const header = el.getBoundingClientRect();
        const left = el.querySelector('.header-left')!.getBoundingClientRect();
        const quota = el.querySelector('.quota-anchor')!.getBoundingClientRect();
        const right = el.querySelector('.header-right')!.getBoundingClientRect();
        return { dx: Math.abs((quota.left + quota.width / 2) - (header.left + header.width / 2)),
          clear: left.right <= quota.left && quota.right <= right.left };
      });
      expect(geometry.clear).toBe(true);
      if (centered) expect(geometry.dx).toBeLessThanOrEqual(1);
    };
    await expect(page.locator('.sync-badge.warn')).toHaveCount(0);
    await assertLayout((page.viewportSize()?.width ?? 0) >= 360);
    await page.setViewportSize({width:320,height:700});
    await assertLayout(false);
  }
});
