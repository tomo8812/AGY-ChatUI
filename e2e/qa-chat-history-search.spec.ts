import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

type App = Awaited<ReturnType<typeof createTestServer>>;
type Account = Awaited<ReturnType<typeof registerAndSeedAgy>>;

async function seed(app: App, account: Account, slug: string, title: string, body: string) {
  const response = await account.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
  expect(response.status).toBe(201);
  const chatId = response.data.chat.id;
  app.ctx.db.createMessage({
    id: `history-${slug}`, userId: account.userId, chatId, role: 'assistant', contentText: body, status: 'completed',
  });
  return chatId;
}

async function signIn(page: Page, app: App) {
  await page.goto(app.baseUrl);
  await page.getByLabel('ユーザー名').fill('qa_history_search');
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.locator('.header-bar')).toBeVisible();
}

const dialogFor = (page: Page) => page.getByRole('dialog', { name: 'チャット履歴を検索', exact: true });
const queryIn = (dialog: Locator) => dialog.getByRole('searchbox', { name: 'タイトルやメッセージを検索' });

async function openViaSidebar(page: Page, hasTouch: boolean) {
  if (hasTouch) await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
  const trigger = page.getByRole('button', { name: '履歴を検索', exact: true });
  if (hasTouch) await trigger.tap();
  else await trigger.click();
  const dialog = dialogFor(page);
  await expect(dialog).toBeVisible();
  await expect(queryIn(dialog)).toBeFocused();
  return trigger;
}

test('history searches owned titles and Japanese message text and opens the original chat with a snippet', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const account = await registerAndSeedAgy(app, 'qa_history_search', 'user:qa-history-search');
    const outsider = await registerAndSeedAgy(app, 'qa_history_second', 'user:qa-history-second');
    const phrase = '水族館体験チケット';
    const target = await seed(app, account, 'one', '旅の計画', `港に立ち寄ります。予約済みの${phrase}は印刷不要です。支払表示は100%_済です。`);
    await seed(app, account, 'two', '予定確認', '別の確認です。数値は100AB済です。');
    await seed(app, outsider, 'private', '他ユーザーの履歴', `同名の${phrase}を含む非公開の記録。`);
    if (hasTouch) await page.setViewportSize({ width: 375, height: 812 });
    await signIn(page, app);

    const trigger = await openViaSidebar(page, hasTouch);
    const dialog = dialogFor(page);
    const query = queryIn(dialog);
    await expect(dialog.getByRole('status')).toHaveText(hasTouch ? 'チャットを検索' : '最近のチャット');
    await expect(dialog.getByRole('button', { name: '検索を閉じる' })).toHaveText('閉じる');
    if (hasTouch) {
      const bounds = (await dialog.boundingBox())!;
      // Mobile search is a full-screen route now. Its controls, not the
      // dialog frame, keep a tappable gutter inside the handset.
      expect(bounds.x).toBeCloseTo(0, 0);
      expect(bounds.width).toBeCloseTo(375, 0);
      const entry = (await query.boundingBox())!;
      const close = (await dialog.getByRole('button', { name: '検索を閉じる' }).boundingBox())!;
      expect(entry.x).toBeGreaterThanOrEqual(8);
      expect(close.x + close.width).toBeLessThanOrEqual(367);
      expect(entry.y).toBeGreaterThan(bounds.height * .75);
    }
    if (hasTouch) await expect(dialog.locator('[data-history-result]')).toHaveCount(0);
    else await expect(dialog.getByRole('button', { name: /旅の計画/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    if (hasTouch) await trigger.tap();
    else {
      const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
      await composer.focus();
      await page.keyboard.press('Control+k');
      await expect(query).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(composer).toBeFocused();
      await page.keyboard.press('Meta+k');
    }
    await expect(query).toBeFocused();

    await query.fill('予定確認');
    await expect(dialog.getByRole('status')).toHaveText('1件');
    await expect(dialog.getByRole('button', { name: /予定確認/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /旅の計画/ })).toHaveCount(0);

    await query.fill('%_');
    await expect(dialog.getByRole('status')).toHaveText('1件');
    await expect(dialog.getByRole('button', { name: /予定確認/ })).toHaveCount(0);
    await expect(dialog.locator('.history-search-snippet mark')).toHaveText('%_');

    await query.fill(phrase);
    await expect(dialog.getByRole('status')).toHaveText('1件');
    const result = dialog.getByRole('button', { name: /旅の計画/ });
    await expect(result.locator('.history-search-snippet')).toContainText(`予約済みの${phrase}は印刷不要`);
    await expect(result.locator('mark')).toHaveText(phrase);
    await expect(dialog.getByRole('button', { name: /他ユーザーの履歴/ })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('history-search.png'), animations: 'disabled' });

    if (hasTouch) await result.tap();
    else {
      await query.press('ArrowDown');
      await expect(result).toBeFocused();
      await result.press('Enter');
    }
    await expect(dialog).toBeHidden();
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBe(target);
    await expect(page.locator('.messages-rail')).toContainText(phrase);
    if (hasTouch) await expect(page.locator('#main-sidebar')).not.toHaveClass(/\bopen\b/);
  } finally {
    await app.cleanup();
  }
});

test('history ignores older search responses and retries a failure without dropping the query', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const account = await registerAndSeedAgy(app, 'qa_history_search', 'user:qa-history-search');
    await seed(app, account, 'old', '古い検索対象', '先に入力した文字');
    await seed(app, account, 'new', '新しい検索対象', '後で入力した文字');
    await seed(app, account, 'retry', '障害からの復旧', '再試行を確認する文字');
    let releaseOld!: () => void;
    let oldPrepared!: () => void;
    let oldFinished!: () => void;
    const late = new Promise<void>(resolve => { releaseOld = resolve; });
    const ready = new Promise<void>(resolve => { oldPrepared = resolve; });
    const completed = new Promise<void>(resolve => { oldFinished = resolve; });
    let retries = 0;

    await page.route(url => url.pathname === '/api/chats' && url.searchParams.has('search'), async route => {
      const query = new URL(route.request().url()).searchParams.get('search');
      if (query === '先に入力した文字') {
        try {
          const response = await route.fetch();
          oldPrepared();
          await late;
          await route.fulfill({ response }).catch(() => { /* An aborted old request no longer has a receiver. */ });
        } finally { oldFinished(); }
        return;
      }
      if (query === '再試行を確認する文字' && retries++ === 0) {
        await route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: '一時的な失敗' } });
        return;
      }
      await route.continue();
    });

    try {
      await signIn(page, app);
      await openViaSidebar(page, hasTouch);
      const dialog = dialogFor(page);
      const field = queryIn(dialog);
      await field.fill('先に入力した文字');
      await ready;
      await field.fill('後で入力した文字');
      await expect(dialog.getByRole('button', { name: /新しい検索対象/ })).toBeVisible();
      releaseOld();
      await completed;
      await expect(dialog.getByRole('button', { name: /古い検索対象/ })).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: /新しい検索対象/ })).toBeVisible();

      await field.fill('再試行を確認する文字');
      await expect(dialog.getByRole('alert')).toContainText('検索できませんでした。');
      await expect(dialog.getByRole('button', { name: /新しい検索対象/ })).toHaveCount(0);
      await dialog.getByRole('button', { name: '再試行', exact: true }).click();
      await expect(field).toHaveValue('再試行を確認する文字');
      await expect(field).toBeFocused();
      await expect(dialog.getByRole('button', { name: /障害からの復旧/ })).toBeVisible();
      await expect(dialog.getByRole('alert')).toHaveCount(0);

      await field.fill('対象に存在しない語');
      await expect(dialog.getByRole('status')).toHaveText('一致するチャットがありません');
      await dialog.getByRole('button', { name: '検索をクリア', exact: true }).click();
      await expect(field).toBeEmpty();
      await expect(dialog.getByRole('status')).toHaveText(hasTouch ? 'チャットを検索' : '最近のチャット');
    } finally { releaseOld(); }
  } finally {
    await app.cleanup();
  }
});
