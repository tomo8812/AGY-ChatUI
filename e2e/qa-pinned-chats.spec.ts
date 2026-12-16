import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_pinned_chats';
const sidebar = (page: Page) => page.locator('#main-sidebar');
const pins = (page: Page) => sidebar(page).getByRole('region', { name: 'ピン留め', exact: true });
const recent = (page: Page) => sidebar(page).getByRole('region', { name: '最近のチャット', exact: true });
const row = (page: Page, title: string) => sidebar(page).getByRole('button', { name: title, exact: true });
const seeAll = (page: Page) => pins(page).getByRole('button', { name: 'ピン留めをすべて表示（3件）', exact: true });
const savedPins = (page: Page) => page.getByRole('dialog', { name: 'ピン留めしたチャット', exact: true });
const press = (target: Locator, hasTouch: boolean) => hasTouch ? target.tap() : target.click();

async function load(page: Page, url: string) {
  await page.goto(url);
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  const editor = page.getByRole('textbox', { name: 'メッセージ', exact: true });
  await expect(login.or(editor)).toBeVisible();
  if (await login.isVisible()) {
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await login.click();
  }
  await expect(editor).toBeVisible();
  await expect(page.locator('.header-connection-state')).toHaveCount(0);
}

async function showSidebar(page: Page, hasTouch: boolean) {
  if (hasTouch && !(await sidebar(page).getAttribute('class'))?.split(' ').includes('open')) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
  }
  await expect(sidebar(page).getByRole('button', { name: '履歴を検索', exact: true })).toBeVisible();
}

async function fromRow(page: Page, title: string, name: string, hasTouch: boolean) {
  await press(sidebar(page).getByRole('button', { name: `「${title}」の操作`, exact: true }), hasTouch);
  const menu = page.getByRole('dialog', { name: `「${title}」の操作`, exact: true });
  await press(menu.getByRole('button', { name, exact: true }), hasTouch);
  await expect(menu).toBeHidden();
}

test('pins page across two tabs without replacing recent history, and survive archiving until explicitly removed', async ({ page, context, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const foreign = await registerAndSeedAgy(app, 'qa_pinned_chats_other');
    const titles = ['星空の観測計画', '展示の事前準備', '旅行の資料', '作業メモ', '通常の履歴 4', '通常の履歴 3', '通常の履歴 2', '通常の履歴 1'];
    const [target, middle, latestPin] = titles;
    const checkpoint = Date.now() - 60_000;
    const conversations: Array<{ id: string; title: string; body: string; lastMessageAt: number }> = [];
    for (const [index, title] of titles.entries()) {
      const result = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(result.status).toBe(201);
      const { id } = result.data.chat;
      const body = title + '：保存された本文。';
      const lastMessageAt = checkpoint + index * 1000;
      app.ctx.db.createMessage({ id: 'pin-fixture-' + id, userId, chatId: id, role: 'assistant', status: 'completed', contentText: body });
      app.ctx.db.updateChat(userId, id, { lastMessageAt });
      conversations.push({ id, title, body, lastMessageAt });
    }
    const project = await client.request('POST', '/api/projects', { name: 'そのまま使える資料プロジェクト' });
    expect(project.status).toBe(201);
    expect((await foreign.client.request('PATCH', `/api/chats/${conversations[0].id}/pin`, { pinned: true })).status).toBe(404);

    const selected = conversations.at(-1)!;
    const originalUrl = new URL('/?chatId=' + selected.id, app.baseUrl).href;
    await load(page, originalUrl);
    const mirror = await context.newPage();
    try {
      await load(mirror, originalUrl);
      await expect(mirror.locator('.messages-rail')).toContainText(selected.body);
      await showSidebar(mirror, hasTouch);
      await page.bringToFront();
      await showSidebar(page, hasTouch);

      const writes: Array<{ method: string; path: string }> = [];
      page.on('request', request => {
        const { pathname: path } = new URL(request.url());
        if (path.startsWith('/api/chats') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push({ method: request.method(), path });
      });
      const acp: string[] = [];
      const ensure = app.ctx.acp.ensureSessionOptions.bind(app.ctx.acp);
      app.ctx.acp.ensureSessionOptions = (...args) => { acp.push('session'); return ensure(...args); };
      const execute = app.ctx.acp.executeTurn.bind(app.ctx.acp);
      app.ctx.acp.executeTurn = (...args) => { acp.push('turn'); return execute(...args); };

      for (const title of [target, middle, latestPin]) {
        await fromRow(page, title, `「${title}」をピン留め`, hasTouch);
        await expect(sidebar(page).getByText('チャットをピン留めしました。', { exact: true })).toBeVisible();
        await expect.poll(() => app.ctx.db.getChat(userId, conversations.find(chat => chat.title === title)!.id)?.pinnedAt)
          .toEqual(expect.any(Number));
      }
      expect(acp).toEqual([]);
      for (const tab of [page, mirror]) {
        await expect(pins(tab).locator('.chat-item-main')).toHaveText([latestPin, middle]);
        await expect(seeAll(tab)).toHaveText('すべて 3件');
        await expect(row(tab, target)).toHaveCount(0);
        await expect(row(tab, middle)).toHaveCount(1);
        await expect(row(tab, latestPin)).toHaveCount(1);
        await expect(recent(tab).locator('.chat-item-main')).toHaveText(titles.slice(4).reverse());
        const projectEntry = sidebar(tab).getByRole('button', { name: /そのまま使える資料プロジェクト/ });
        await expect(projectEntry).toBeVisible();
        await sidebar(tab).locator('.sidebar-scroll').evaluate(element => { element.scrollTop = 0; });
        await expect(projectEntry).toBeInViewport();
        await expect(tab).toHaveURL(originalUrl);
        await expect(tab.locator('.messages-rail')).toContainText(selected.body);
      }
      await page.screenshot({ path: info.outputPath('pinned-sidebar.png'), animations: 'disabled' });

      await press(seeAll(page), hasTouch);
      const dialog = savedPins(page);
      await expect(dialog.locator('li')).toHaveCount(3);
      const search = dialog.getByRole('searchbox', { name: 'ピン留めを検索', exact: true });
      await search.fill('見つからない語');
      await expect(dialog.getByText('一致するチャットはありません。')).toBeVisible();
      await search.fill('星空');
      await expect(dialog.locator('li')).toHaveCount(1);
      await press(dialog.getByRole('button', { name: target, exact: true }), hasTouch);
      await expect(dialog).toBeHidden();
      await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBe(conversations[0].id);
      await expect(page.locator('.messages-rail')).toContainText(conversations[0].body);
      await showSidebar(page, hasTouch);
      await expect(pins(page).locator('.chat-item-main')).toHaveText([latestPin, target]);
      await expect(row(page, target)).toHaveAttribute('aria-current', 'page');
      const savedTime = app.ctx.db.getChat(userId, conversations[0].id)?.pinnedAt;

      await fromRow(page, target, `「${target}」をアーカイブ`, hasTouch);
      await expect(sidebar(page).getByText('チャットをアーカイブしました。', { exact: true })).toBeVisible();
      await expect(pins(page).locator('.chat-item-main')).toHaveText([latestPin, middle]);
      await expect(seeAll(page)).toHaveCount(0);
      await expect(row(page, target)).toHaveCount(0);
      expect(app.ctx.db.getChat(userId, conversations[0].id)?.pinnedAt).toBe(savedTime);
      await expect(page.locator('.messages-rail')).toContainText(conversations[0].body);

      if (hasTouch) await sidebar(page).getByRole('button', { name: '機能を探す', exact: true }).tap();
      await press(sidebar(page).getByRole('button', { name: 'アーカイブ済みのチャット', exact: true }), hasTouch);
      const archived = page.getByRole('dialog', { name: 'アーカイブ済みのチャット', exact: true });
      await press(archived.getByRole('button', { name: `「${target}」を履歴に戻す`, exact: true }), hasTouch);
      await expect(archived.getByRole('status')).toHaveText('チャットを履歴に戻しました。');
      await press(archived.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
      await expect(archived).toBeHidden();
      await expect(seeAll(page)).toBeVisible();
      await expect(row(page, target)).toHaveCount(1);
      await expect(pins(page).locator('.chat-item-main')).toHaveText([latestPin, target]);
      expect(app.ctx.db.getChat(userId, conversations[0].id)?.pinnedAt).toBe(savedTime);

      await press(seeAll(page), hasTouch);
      await search.fill('星空');
      await press(dialog.getByRole('button', { name: `「${target}」のピン留めを解除`, exact: true }), hasTouch);
      await expect(dialog.getByRole('status')).toHaveText('ピン留めを解除しました。');
      await expect(dialog.getByText('一致するチャットはありません。')).toBeVisible();
      await press(dialog.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
      await expect(dialog).toBeHidden();
      await expect(sidebar(page).getByRole('button', { name: hasTouch ? 'サイドバーを閉じる' : '履歴を検索', exact: true })).toBeFocused();
      for (const tab of [page, mirror]) {
        await expect(pins(tab).locator('.chat-item-main')).toHaveText([latestPin, middle]);
        await expect(row(tab, target)).toHaveCount(1);
        await expect(recent(tab).locator('.chat-item-main')).toHaveText(titles.slice(4).reverse());
      }
      expect(app.ctx.db.getChat(userId, conversations[0].id)?.pinnedAt).toBeNull();
      expect(acp).not.toContain('turn');
      expect(writes).toEqual([
        ...conversations.slice(0, 3).map(({ id }) => ({ method: 'PATCH', path: `/api/chats/${id}/pin` })),
        ...['archive', 'archive', 'pin'].map(tail => ({ method: 'PATCH', path: `/api/chats/${conversations[0].id}/${tail}` })),
      ]);
      for (const chat of conversations) {
        expect(app.ctx.db.getChat(userId, chat.id)?.lastMessageAt).toBe(chat.lastMessageAt);
        expect(app.ctx.db.listMessages(userId, chat.id).map(message => message.contentText)).toEqual([chat.body]);
        expect(app.ctx.db.getActiveRunForChat(userId, chat.id)).toBeNull();
      }
    } finally {
      await mirror.close();
    }
  } finally {
    await app.cleanup();
  }
});
