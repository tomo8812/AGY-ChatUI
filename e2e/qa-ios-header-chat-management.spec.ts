import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_ios_chat_management';
const title = '研究メモ';
const body = '会話に保存された検証用の本文です。';
const header = (page: Page) => page.locator('.chat-shell-header');
const tools = (page: Page) => header(page).getByRole('button', { name: 'チャット操作', exact: true });
const action = (page: Page, name: string) => header(page).getByRole('button', { name, exact: true });
const input = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });

async function signedIn(page: Page, baseUrl: string, chatId?: string) {
  const url = new URL('/', baseUrl);
  if (chatId) url.searchParams.set('chatId', chatId);
  await page.goto(url.href);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(tools(page)).toBeVisible();
}

function waitForApi(page: Page, method: string, path: string) {
  return page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === path);
}

async function openTools(page: Page, hasTouch: boolean) {
  if (await tools(page).getAttribute('aria-expanded') !== 'true') {
    if (hasTouch) await tools(page).tap();
    else await tools(page).click();
  }
  await expect(tools(page)).toHaveAttribute('aria-expanded', 'true');
}

async function answerConfirmation(page: Page, remove: Locator, chatTitle: string, confirmed: boolean) {
  await Promise.all([
    page.waitForEvent('dialog').then(async prompt => {
      expect(prompt.type()).toBe('confirm');
      expect(prompt.message()).toContain(chatTitle);
      if (confirmed) await prompt.accept();
      else await prompt.dismiss();
    }),
    remove.tap(),
  ]);
}

test('the iPhone conversation menu renames with retry, archives in place, restores, and confirms deletion', async ({ page, hasTouch }, info) => {
  test.skip(!hasTouch, 'Only the iPhone conversation header has these management shortcuts.');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(text: string) { sessionStorage.setItem('qa-ios-private-chat-link', text); },
      } });
    });
    const { client, userId } = await registerAndSeedAgy(app, username);
    const seed = async (name: string, text: string) => {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: name });
      expect(created.status).toBe(201);
      const { id } = created.data.chat;
      app.ctx.db.createMessage({ id: 'header-chat-' + id, chatId: id, userId, role: 'user', status: 'completed', contentText: text });
      return id;
    };
    const chatId = await seed(title, body);
    const keepId = await seed('残す会話', 'こちらは削除の対象外です。');
    const chatPath = '/api/chats/' + chatId;
    const archivePath = chatPath + '/archive';
    await signedIn(page, app.baseUrl, chatId);
    const rail = page.locator('.messages-rail');
    await expect(rail).toContainText(body);
    await expect(header(page)).toHaveAttribute('data-active-chat', 'true');
    const draft = '書きかけの本文を残す';
    await input(page).fill(draft);
    await input(page).blur();

    const writes: Array<{ method: string; path: string }> = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/chats') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        writes.push({ method: request.method(), path });
      }
    });
    const expectSameConversation = async () => {
      await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBe(chatId);
      await expect(rail).toContainText(body);
      await expect(input(page)).toHaveValue(draft);
    };

    await openTools(page, hasTouch);
    await expect(action(page, '会話の本文を書き出す')).toBeVisible();
    await expect(action(page, 'アーカイブ')).toBeVisible();
    await expect(action(page, '削除')).toBeVisible();
    await expect(header(page).getByRole('button', { name: /公開リンク|共有リンク/ })).toHaveCount(0);
    const clipboard = () => page.evaluate(() => sessionStorage.getItem('qa-ios-private-chat-link'));
    expect(await clipboard()).toBeNull();
    const clipboardRequests: string[] = [];
    const recordClipboardRequest = (request: import('@playwright/test').Request) => {
      clipboardRequests.push(request.method() + ' ' + request.url());
    };
    page.on('request', recordClipboardRequest);
    try {
      await action(page, 'チャットへのリンクをコピー').tap();
      await expect(header(page).getByText('チャットのリンクをコピーしました。', { exact: true })).toBeVisible();
      const canonicalLink = new URL('/', app.baseUrl);
      canonicalLink.searchParams.set('chatId', chatId);
      expect(await clipboard()).toBe(canonicalLink.href);
      expect(clipboardRequests).toEqual([]);
    } finally {
      page.off('request', recordClipboardRequest);
    }
    await openTools(page, hasTouch);
    await action(page, '名前を変更').tap();
    const rename = page.getByRole('dialog', { name: 'チャットの名前を変更', exact: true });
    const name = rename.getByRole('textbox', { name: 'チャット名', exact: true });
    const save = rename.getByRole('button', { name: '保存', exact: true });
    await expect(name).toHaveValue(title);
    await name.fill('キャンセルした題名');
    await rename.getByRole('button', { name: 'キャンセル', exact: true }).tap();
    await expect(rename).toBeHidden();
    await expect(tools(page)).toBeFocused();
    expect(writes).toEqual([]);
    expect(app.ctx.db.getChat(userId, chatId)?.title).toBe(title);

    const renamed = '確認後の研究メモ';
    await openTools(page, hasTouch);
    await action(page, '名前を変更').tap();
    await expect(name).toHaveValue(title);
    await name.fill(renamed);
    const renameEndpoint = (url: URL) => url.pathname === chatPath;
    await page.route(renameEndpoint, async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      await route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: '一度だけ保存に失敗します。' } });
    });
    const [failed] = await Promise.all([waitForApi(page, 'PATCH', chatPath), save.tap()]);
    expect(failed.status()).toBe(503);
    await expect(rename.getByRole('alert')).toBeVisible();
    await expect(name).toHaveValue(renamed);
    expect(app.ctx.db.getChat(userId, chatId)?.title).toBe(title);
    await page.unroute(renameEndpoint);
    const [saved] = await Promise.all([waitForApi(page, 'PATCH', chatPath), save.tap()]);
    expect(saved.ok()).toBe(true);
    await expect(rename).toBeHidden();
    await expect(tools(page)).toBeFocused();
    expect(app.ctx.db.getChat(userId, chatId)?.title).toBe(renamed);
    await expectSameConversation();

    await openTools(page, hasTouch);
    await expect(header(page).locator('.header-chat-tool-context')).toHaveText(renamed);
    await page.screenshot({ path: info.outputPath('ios-chat-management.png'), animations: 'disabled' });
    const [archived] = await Promise.all([waitForApi(page, 'PATCH', archivePath), action(page, 'アーカイブ').tap()]);
    expect(archived.ok()).toBe(true);
    expect(app.ctx.db.getChat(userId, chatId)?.archivedAt).toEqual(expect.any(Number));
    await expectSameConversation();
    await openTools(page, hasTouch);
    await expect(action(page, '履歴に戻す')).toBeVisible();
    const [restored] = await Promise.all([waitForApi(page, 'PATCH', archivePath), action(page, '履歴に戻す').tap()]);
    expect(restored.ok()).toBe(true);
    expect(app.ctx.db.getChat(userId, chatId)?.archivedAt).toBeNull();
    await expectSameConversation();

    await openTools(page, hasTouch);
    await answerConfirmation(page, action(page, '削除'), renamed, false);
    expect(writes.some(write => write.method === 'DELETE')).toBe(false);
    expect(app.ctx.db.getChat(userId, chatId)?.title).toBe(renamed);
    await expectSameConversation();

    await openTools(page, hasTouch);
    const [deleted] = await Promise.all([
      waitForApi(page, 'DELETE', chatPath),
      answerConfirmation(page, action(page, '削除'), renamed, true),
    ]);
    expect(deleted.ok()).toBe(true);
    await expect(header(page)).toHaveAttribute('data-active-chat', 'false');
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeNull();
    await expect(rail).not.toContainText(body);
    await expect(page.getByRole('button', { name: 'メニューを開く', exact: true })).toBeFocused();
    expect(writes.filter(write => write.method === 'DELETE')).toEqual([{ method: 'DELETE', path: chatPath }]);
    expect(app.ctx.db.getChat(userId, chatId)).toBeNull();
    expect(app.ctx.db.getChat(userId, keepId)?.title).toBe('残す会話');
  } finally {
    await app.cleanup();
  }
});

test('empty and unsent mobile drafts and the desktop header do not offer chat management', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    let chatId: string | undefined;
    if (!hasTouch) {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(created.status).toBe(201);
      chatId = created.data.chat.id;
      app.ctx.db.createMessage({ id: 'desktop-header-chat', chatId, userId, role: 'user',
        status: 'completed', contentText: body });
    }
    await signedIn(page, app.baseUrl, chatId);
    await expect(header(page)).toHaveAttribute('data-active-chat', String(Boolean(chatId)));
    const management = header(page).getByRole('button', { name: /^(名前を変更|アーカイブ|履歴に戻す|削除)$/ });
    await openTools(page, hasTouch);
    await expect(management).toHaveCount(0);
    if (!hasTouch) {
      await expect(action(page, '会話の本文を書き出す')).toBeVisible();
    } else {
      await expect(action(page, '会話の本文を書き出す')).toHaveCount(0);
      await expect(action(page, 'チャットへのリンクをコピー')).toHaveCount(0);
      await tools(page).tap();
      await input(page).fill('未送信の下書きだけがあります。');
      await input(page).blur();
      await openTools(page, hasTouch);
      await expect(management).toHaveCount(0);
      await expect(action(page, '会話の本文を書き出す')).toHaveCount(0);
      await expect(action(page, 'チャットへのリンクをコピー')).toHaveCount(0);
      expect(app.ctx.db.listChats(userId)).toEqual([]);
    }
    await expect(header(page).getByRole('button', { name: /公開リンク|共有リンク/ })).toHaveCount(0);
  } finally {
    await app.cleanup();
  }
});

test('removal in another tab closes the stale iPhone rename without touching the remaining chat', async ({ page, context, hasTouch }) => {
  test.skip(!hasTouch, 'The rename dialog belongs to the iPhone header.');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const keptTitle = '別タブでも残す会話';
    const keptBody = '変更されない会話の本文。';
    const create = async (name: string, text: string) => {
      const result = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: name });
      expect(result.status).toBe(201);
      const id = result.data.chat.id;
      app.ctx.db.createMessage({ id: 'header-remote-' + id, userId, chatId: id, role: 'user', status: 'completed', contentText: text });
      return id;
    };
    const chatId = await create(title, body);
    const keptId = await create(keptTitle, keptBody);
    await signedIn(page, app.baseUrl, chatId);
    await expect(page.locator('.messages-rail')).toContainText(body);
    await openTools(page, hasTouch);
    await action(page, '名前を変更').tap();
    const rename = page.getByRole('dialog', { name: 'チャットの名前を変更', exact: true });
    await rename.getByRole('textbox', { name: 'チャット名', exact: true }).fill('別の会話には保存してはいけない名前');
    const patchPaths: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (request.method() === 'PATCH' && pathname.startsWith('/api/chats/')) patchPaths.push(pathname);
    });

    const anotherTab = await context.newPage();
    try {
      await anotherTab.goto(new URL('/?chatId=' + keptId, app.baseUrl).href);
      await expect(anotherTab.locator('.messages-rail')).toContainText(keptBody);
      await anotherTab.bringToFront();
      await anotherTab.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
      const rowMenu = anotherTab.getByRole('button', { name: `「${title}」の操作`, exact: true });
      await rowMenu.tap();
      const rowActions = anotherTab.getByRole('dialog', { name: `「${title}」の操作`, exact: true });
      const remove = rowActions.getByRole('button', { name: `「${title}」を削除`, exact: true });
      const [deleted] = await Promise.all([
        waitForApi(anotherTab, 'DELETE', '/api/chats/' + chatId),
        answerConfirmation(anotherTab, remove, title, true),
      ]);
      expect(deleted.ok()).toBe(true);
      await page.bringToFront();
      await expect(rename).toBeHidden();
      await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeNull();
      await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
      const aside = page.locator('#main-sidebar');
      await expect(aside.getByRole('button', { name: title, exact: true })).toHaveCount(0);
      await aside.getByRole('button', { name: keptTitle, exact: true }).tap();
      await expect(page.locator('.messages-rail')).toContainText(keptBody);
      await expect(rename).toHaveCount(0);
      expect(patchPaths).toEqual([]);
      expect(app.ctx.db.getChat(userId, chatId)).toBeNull();
      expect(app.ctx.db.getChat(userId, keptId)?.title).toBe(keptTitle);
    } finally {
      await anotherTab.close();
    }
  } finally {
    await app.cleanup();
  }
});
