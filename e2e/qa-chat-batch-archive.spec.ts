import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_chat_batch_archive';
const batchPath = '/api/chats/archive-batch';
const archiveName = 'アーカイブ済みのチャット';
const sidebar = (page: Page) => page.locator('#main-sidebar');
const row = (page: Page, title: string) => sidebar(page).locator('.chat-item-main').filter({ hasText: title });
const press = (target: Locator, hasTouch: boolean) => hasTouch ? target.tap() : target.click();
const archiveDialog = (page: Page) => page.getByRole('dialog', { name: archiveName, exact: true });
const candidates = (page: Page) => page.getByRole('dialog').filter({
  has: page.getByRole('heading', { name: /^アーカイブするチャットを(選択|確認)$/ }),
});

async function openThread(page: Page, url: string) {
  await page.goto(url);
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
  await expect(login.or(composer)).toBeVisible();
  if (await login.isVisible()) {
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await login.click();
  }
  await expect(composer).toBeVisible();
  await expect(page.locator('.header-connection-state')).toHaveCount(0);
}

async function showSidebar(page: Page, hasTouch: boolean) {
  if (hasTouch && !(await sidebar(page).evaluate(node => node.classList.contains('open')))) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
  }
  await expect(sidebar(page).getByRole('button', { name: '履歴を検索', exact: true })).toBeVisible();
}

async function openArchive(page: Page, hasTouch: boolean) {
  await showSidebar(page, hasTouch);
  const entry = sidebar(page).getByRole('button', { name: archiveName, exact: true });
  if (hasTouch && !(await entry.isVisible())) await sidebar(page).getByRole('button', { name: '機能を探す', exact: true }).tap();
  await press(entry, hasTouch);
  await expect(archiveDialog(page)).toBeVisible();
}

function waitForApi(page: Page, method: string, path: string) {
  return page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === path);
}

test('selected chats are confirmed, atomically archived and restored without stopping native work', async ({ page, context, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const names = { first: '集計済みの作業記録', active: '別の承認待ち作業', keep: '残す未選択の会話' };
    const firstBody = '表示したまま残す検証本文です。';
    const seed = async (title: string, body?: string) => {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(created.status).toBe(201);
      const id = created.data.chat.id;
      if (body) app.ctx.db.createMessage({ id: 'qa-batch-' + id, userId, chatId: id, role: 'assistant', status: 'completed', contentText: body });
      return id;
    };
    const first = await seed(names.first, firstBody);
    const active = await seed(names.active);
    const keep = await seed(names.keep, 'この会話には手を加えません。');
    const draft = await seed('未送信だけなので対象外の会話');
    expect((await client.request('PATCH', `/api/chats/${first}/pin`, { pinned: true })).status).toBe(200);
    const prompt = 'アーカイブ中も承認を待つ [PERMISSION]';
    expect((await client.request('POST', `/api/chats/${active}/messages`, { text: prompt })).status).toBe(202);
    await expect.poll(() => app.ctx.db.getActiveRunForChat(userId, active)?.status).toBe('awaiting_permission');

    const run = app.ctx.db.getActiveRunForChat(userId, active)!;
    const firstPinnedAt = app.ctx.db.getChat(userId, first)?.pinnedAt;
    const ids = [first, active, keep, draft];
    const snapshot = () => ids.map(id => ({
      lastMessageAt: app.ctx.db.getChat(userId, id)?.lastMessageAt,
      messages: app.ctx.db.listMessages(userId, id).map(({ id, status, contentText }) => ({ id, status, contentText })),
    }));
    const original = snapshot();
    const url = new URL('/?chatId=' + first, app.baseUrl).href;
    await openThread(page, url);
    const mirror = await context.newPage();
    try {
      await openThread(mirror, url);
      await expect(mirror.locator('.messages-rail')).toContainText(firstBody);
      await showSidebar(mirror, hasTouch);
      await page.bringToFront();
      await expect(page.locator('.messages-rail')).toContainText(firstBody);
      const requests: Array<{ method: string; path: string; data: unknown }> = [];
      page.on('request', req => {
        const { pathname } = new URL(req.url());
        if (pathname.startsWith('/api/chats') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method())) {
          requests.push({ method: req.method(), path: pathname, data: req.postData() ? req.postDataJSON() : null });
        }
      });
      const acp: string[] = [];
      const ensure = app.ctx.acp.ensureSessionOptions.bind(app.ctx.acp);
      app.ctx.acp.ensureSessionOptions = (...args) => { acp.push('ensure'); return ensure(...args); };
      const execute = app.ctx.acp.executeTurn.bind(app.ctx.acp);
      app.ctx.acp.executeTurn = (...args) => { acp.push('turn'); return execute(...args); };

      await openArchive(page, hasTouch);
      const archive = archiveDialog(page);
      const start = () => press(archive.getByRole('button', { name: 'まとめてアーカイブ', exact: true }), hasTouch);
      await start();
      const panel = candidates(page);
      const search = panel.getByRole('searchbox', { name: 'アーカイブ候補を検索', exact: true });
      const checkFirst = panel.getByRole('checkbox', { name: names.first, exact: true });
      const checkActive = panel.getByRole('checkbox', { name: names.active, exact: true });
      const next = panel.getByRole('button', { name: '確認へ', exact: true });
      const confirm = panel.getByRole('button', { name: '選んだ2件をアーカイブ', exact: true });
      const selectAndReview = async () => {
        await expect(next).toBeDisabled();
        await expect(panel.getByRole('checkbox', { name: '未送信だけなので対象外の会話', exact: true })).toHaveCount(0);
        await search.fill('集計済み');
        await press(checkFirst, hasTouch);
        await expect(checkFirst).toBeChecked();
        await search.fill('承認待ち');
        await press(checkActive, hasTouch);
        await expect(checkActive).toBeChecked();
        await expect(checkActive).toHaveAccessibleDescription(/確認待ち/);
        await expect(panel.getByRole('status')).toHaveText('2件選択済み');
        await press(next, hasTouch);
        await expect(confirm).toBeVisible();
        const confirmedNames = panel.getByRole('list', { name: '選んだチャット', exact: true }).getByRole('listitem');
        await expect(confirmedNames).toHaveCount(2);
        await expect(confirmedNames.locator('time[datetime]')).toHaveCount(2);
        expect((await confirmedNames.locator('.batch-archive-title').allTextContents()).sort()).toEqual([names.first, names.active].sort());
      };
      await selectAndReview();
      await press(panel.getByRole('button', { name: '選択に戻る', exact: true }), hasTouch);
      await expect(checkActive).toBeChecked();
      await press(panel.getByRole('button', { name: '一覧に戻る', exact: true }), hasTouch);
      await expect(archive).toBeVisible();
      expect(requests).toEqual([]);
      for (const id of ids) expect(app.ctx.db.getChat(userId, id)?.archivedAt).toBeNull();

      await start();
      await selectAndReview();
      const modalCard = panel.locator('.modal-card');
      const selectedCount = panel.locator('.batch-archive-footer').getByRole('status');
      await expect.poll(async () => {
        const [cardBox, countBox, buttonBox] = await Promise.all([
          modalCard.boundingBox(), selectedCount.boundingBox(), confirm.boundingBox(),
        ]);
        if (!cardBox || !countBox || !buttonBox) return 0;
        return Math.min(...[countBox, buttonBox].flatMap(control => [
          control.x - cardBox.x,
          cardBox.x + cardBox.width - control.x - control.width,
          cardBox.y + cardBox.height - control.y - control.height,
        ]));
      }, { message: 'Count and confirmation button each need at least 12 CSS px from the card sides and bottom' }).toBeGreaterThanOrEqual(12);
      await page.screenshot({ path: info.outputPath('batch-archive-confirm.png'), animations: 'disabled' });
      await page.route(url => url.pathname === batchPath, route => route.fulfill({
        status: 503, json: { error: 'TEMPORARY', message: '一時的なエラー' },
      }), { times: 1 });
      const [failed] = await Promise.all([waitForApi(page, 'POST', batchPath), press(confirm, hasTouch)]);
      expect(failed.status()).toBe(503);
      await expect(panel.getByRole('alert')).toBeVisible();
      await expect(panel.getByRole('status')).toHaveText('2件選択済み');
      for (const id of ids) expect(app.ctx.db.getChat(userId, id)?.archivedAt).toBeNull();
      await expect(row(mirror, names.first)).toHaveCount(1);
      const [saved] = await Promise.all([waitForApi(page, 'POST', batchPath), press(confirm, hasTouch)]);
      expect(saved.ok()).toBe(true);
      const { chats } = await saved.json() as { chats: Array<{ id: string; archivedAt: number }> };
      expect(chats.map(({ id }) => id).sort()).toEqual([first, active].sort());
      for (const chat of chats) expect(chat.archivedAt).toEqual(expect.any(Number));
      await expect(panel).toBeHidden();
      for (const tab of [page, mirror]) {
        await expect(row(tab, names.first)).toHaveCount(0);
        await expect(row(tab, names.active)).toContainText('アーカイブ済み・操作待ち');
        await expect(row(tab, names.keep)).toHaveCount(1);
        await expect(tab).toHaveURL(url);
        await expect(tab.locator('.messages-rail')).toContainText(firstBody);
      }
      expect(app.ctx.db.getChat(userId, first)?.pinnedAt).toBe(firstPinnedAt);
      expect(app.ctx.db.getChat(userId, keep)?.archivedAt).toBeNull();
      expect(app.ctx.db.getRun(userId, run.id)?.status).toBe('awaiting_permission');
      expect(snapshot()).toEqual(original);
      expect(acp).toEqual([]);
      expect(requests.map(x => [x.method, x.path])).toEqual([['POST', batchPath], ['POST', batchPath]]);
      for (const request of requests) {
        expect(Object.keys(request.data as object)).toEqual(['chatIds']);
        expect((request.data as { chatIds: string[] }).chatIds.sort()).toEqual([first, active].sort());
      }

      if (!(await archive.isVisible())) await openArchive(page, hasTouch);
      await expect(archive.getByRole('button', { name: names.first, exact: true })).toBeVisible();
      await expect(archive.getByRole('button', { name: names.active, exact: true })).toBeVisible();
      await press(archive.getByRole('button', { name: `「${names.first}」を履歴に戻す`, exact: true }), hasTouch);
      await expect(archive.getByRole('status')).toHaveText('チャットを履歴に戻しました。');
      await expect(archive.getByRole('button', { name: names.active, exact: true })).toBeVisible();
      await press(archive.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
      for (const tab of [page, mirror]) {
        await expect(sidebar(tab).getByRole('region', { name: 'ピン留め', exact: true })
          .getByRole('button', { name: names.first, exact: true })).toHaveCount(1);
        await expect(row(tab, names.active)).toContainText('アーカイブ済み・操作待ち');
      }
      expect(app.ctx.db.getChat(userId, first)?.pinnedAt).toBe(firstPinnedAt);
      expect(app.ctx.db.getRun(userId, run.id)?.status).toBe('awaiting_permission');
      expect(snapshot()).toEqual(original);
      expect(acp).toEqual([]);
      expect(requests.map(x => [x.method, x.path])).toEqual([
        ['POST', batchPath], ['POST', batchPath], ['PATCH', `/api/chats/${first}/archive`],
      ]);

      await press(row(page, names.active), hasTouch);
      const permission = page.getByRole('region', { name: 'ツール実行の承認待ち' });
      await expect(permission).toBeVisible();
      await press(permission.getByRole('button', { name: '拒否', exact: true }), hasTouch);
      await expect(permission).toHaveCount(0);
      await showSidebar(page, hasTouch);
      await expect(row(page, names.active)).toHaveCount(0);
      await expect(row(mirror, names.active)).toHaveCount(0);
      expect(requests.some(request => request.method === 'DELETE')).toBe(false);
    } finally {
      await mirror.close();
    }
  } finally {
    await app.cleanup();
  }
});
