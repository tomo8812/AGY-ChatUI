import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy, TestApiClient } from '../server/tests/helpers/test-harness.js';
import type { AgyLoginFlowState, ParsedSessionOptions, QuotaBucket } from '../web/src/types.js';

const username = 'qa_account_controls';

async function signIn(page: Page, origin: string) {
  await page.goto(origin);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  await login.click();
  await expect(login).toHaveCount(0);
}

const newWindow = (model: string, remainingPercent: number, resetAt: string | null): QuotaBucket => ({
  model, windowLabel: '5時間', remainingPercent, usedPercent: 100 - remainingPercent,
  remainingLabel: `${remainingPercent}%`, resetAt, status: remainingPercent ? 'ok' : 'limited',
});

test('account usage never substitutes another model and labels known, stale, and expired readings', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId } = await registerAndSeedAgy(app, username, 'quota-scope@example.test');
    let fail = false;
    const group = newWindow('Provider account group', 13, null);
    let buckets = [group];
    await page.route(/\/api\/quota(?:\/refresh)?$/, route => {
      if (fail) return route.fulfill({ status: 503, json: { error: 'QUOTA_TEMPORARY', message: '取得先が応答しません' } });
      return route.fulfill({ status: 200, json: { quota: {
        userId, status: 'ok', fetchedAt: Date.now(), buckets, rawSummary: null, errorMessage: null,
      } } });
    });
    await signIn(page, app.baseUrl);
    await expect(page.locator('.effort-trigger-btn')).toContainText('2.5 Pro');
    const trigger = page.getByTitle('アカウント別の利用枠を確認', { exact: true });
    await trigger.click();
    const detail = page.getByRole('dialog', { name: '利用枠とアカウント状態' });
    const refresh = detail.getByRole('button', { name: '利用枠を更新' });
    await expect(detail).toContainText('Provider account group');
    await expect(detail).toContainText('選択モデルの枠は未確認');
    await expect(detail).toContainText('13%');
    await expect(trigger).toHaveText('利用枠');

    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    const shared = { ...newWindow('Gemini Models · 5h', 74, future), group: 'Gemini Models' };
    const argon = { ...newWindow('Gemini 4 Argon · 5h', 12, future), group: 'Gemini 4 Argon' };
    buckets = [group, argon, shared];
    await refresh.click();
    await expect(trigger).toHaveText('共有枠 74%');
    await expect(detail.locator('.quota-group-card').first()).toContainText('Gemini Models');
    await expect(detail.locator('.quota-group-card').first().getByText('共有枠', { exact: true })).toHaveCount(1);
    await expect(detail.locator('.quota-group-card').filter({ hasText: 'Gemini 4 Argon' }))
      .not.toContainText('共有枠');

    const weekly = { ...shared, model: 'Gemini Models · Weekly', windowLabel: 'Weekly' };
    buckets = [group, argon, shared, weekly];
    await refresh.click();
    await expect(detail.getByText('共有枠', { exact: true })).toHaveCount(1);
    await expect(trigger).toHaveText('利用枠');

    // The full human-readable model name is the same identity; other pools
    // must not carry an exact model indicator or affect its summary.
    buckets = [group, shared, newWindow('Gemini 2.5 Pro', 72, future)];
    await refresh.click();
    await expect(trigger).toContainText('72%');
    const selected = detail.locator('.quota-group-card').first();
    await expect(selected).toContainText('72%');
    await expect(selected).toContainText('回復');
    await expect(selected.locator('time')).toHaveAttribute('datetime', future);
    await expect(selected.getByText('選択中', { exact: true })).toHaveCount(1);
    await expect(detail).not.toContainText(/取得時刻:|選択中のモデル:/);

    fail = true;
    await refresh.click();
    await expect(detail.getByRole('alert')).toContainText('利用枠を更新できませんでした');
    await expect(detail).toContainText('前回の値');
    await expect(trigger).toHaveText('利用枠');

    fail = false;
    buckets = [newWindow('gemini-2.5-pro', 0, new Date(Date.now() - 60 * 60_000).toISOString())];
    await refresh.click();
    await expect(detail).toContainText('回復後未確認');
    await expect(detail.locator('.quota-pct')).not.toContainText('0%');
    await expect(detail.locator('.quota-bar-track')).toHaveCount(0);
    await expect(trigger).toHaveText('利用枠');
  } finally {
    await app.cleanup();
  }
});

test('a slow Antigravity URL request cannot be issued twice while its link is pending', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const api = new TestApiClient(app.baseUrl);
    const created = await api.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username, displayName: 'Web account', password: 'password123',
    });
    expect(created.status).toBe(201);
    const userId = created.data.user.id;
    const profile = app.ctx.db.getAgyProfile(userId)!;
    const expectation = (status: AgyLoginFlowState['status']): AgyLoginFlowState => ({
      userId, status, authUrl: null, outputLines: [], error: null, startedAt: Date.now(), updatedAt: Date.now(),
    });
    let starts = 0;
    await page.route('**/api/agy/login/start', route => {
      starts += 1;
      return route.fulfill({ json: { profile: { ...profile, authStatus: 'pending_login' }, loginFlow: expectation('awaiting_url') } });
    });
    await page.route('**/api/agy/login/cancel', route =>
      route.fulfill({ json: { profile, loginFlow: expectation('cancelled') } }));
    await signIn(page, app.baseUrl);
    const start = page.getByRole('button', { name: 'Google 認証リンクを発行' });
    await start.click();
    await expect(page.getByRole('status').filter({ hasText: 'Google 認証リンクを準備しています' })).toBeVisible();
    await expect(start).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Gemini API Key' })).toBeDisabled();
    expect(starts).toBe(1);
    await page.getByRole('button', { name: '認証をキャンセル' }).click();
    await expect(start).toBeVisible();
    await start.click();
    await expect(page.getByRole('status').filter({ hasText: 'Google 認証リンクを準備しています' })).toBeVisible();
    expect(starts).toBe(2);
  } finally {
    await app.cleanup();
  }
});

test('an unconfirmed all-device logout leaves settings visible and says it did not confirm revocation', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, username, 'connected-provider@example.test');
    await signIn(page, app.baseUrl);
    await expect(page.locator('.header-bar')).toBeVisible();
    if ((page.viewportSize()?.width ?? 1280) < 700) {
      await page.getByRole('button', { name: 'メニューを開く' }).click();
    }
    await page.getByRole('button', { name: '設定を開く' }).click();
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    for (const name of ['一般', 'Antigravity', '情報']) {
      await expect(settings.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await settings.getByRole('button', { name: 'アカウント', exact: true }).click();
    const account = settings.getByRole('region', { name: 'アカウント', exact: true });
    await expect(account.getByText(username, { exact: true }).last()).toBeVisible();
    await expect(account.getByText('この端末', { exact: true })).toBeVisible();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let fail = true;
    await page.route('**/api/auth/logout-all', async route => {
      if (!fail) return route.continue();
      await gate;
      return route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: 'サーバーが応答しません' } });
    });
    const logout = account.getByRole('button', { name: '全端末からログアウト', exact: true });
    await logout.click();
    try {
      await expect(account.getByRole('status')).toContainText('全端末のログアウトを確認');
      await expect(logout).toBeDisabled();
      await expect(account.getByLabel('新規ユーザー名', { exact: true })).toBeDisabled();
      await expect(account.getByRole('button', { name: '追加', exact: true })).toBeDisabled();
    } finally {
      release();
    }
    await expect(account.getByRole('alert')).toContainText('全端末のログアウトを確認できませんでした');
    await expect(settings).toBeVisible();
    expect((await page.request.get(app.baseUrl + '/api/auth/me')).status()).toBe(200);
    fail = false;
    await logout.click();
    await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible();
    expect((await page.request.get(app.baseUrl + '/api/auth/me')).status()).toBe(401);
  } finally {
    await app.cleanup();
  }
});

test('model picker labels a new-chat default and keeps the acknowledged choice on a rejected update', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, username);
    await signIn(page, app.baseUrl);
    const model = page.locator('.effort-trigger-btn');
    await expect(model).toContainText('2.5 Pro');
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await model.click();
    const effort = page.getByRole('dialog', { name: '推論レベル (Effort)' });
    await expect(effort).toContainText('新規チャットの既定');
    await effort.locator('.effort-level-switch-btn').click();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/preferences', async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      await gate;
      return route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: 'モデル変更を確認できません' } });
    });
    await page.getByRole('option', { name: 'Gemini 2.5 Flash' }).click();
    const modelList = page.getByRole('dialog', { name: 'モデル選択' });
    try {
      await expect(modelList.getByRole('status')).toHaveText('モデルを変更中');
      await expect(model).toContainText('2.5 Pro');
      await expect(model).not.toContainText('確認中');
      await expect(modelList.getByRole('option', { name: 'Gemini 2.5 Pro' })).toHaveAttribute('aria-selected', 'true');
      await expect(modelList.getByRole('option', { name: 'Gemini 2.5 Flash' })).toHaveAttribute('aria-selected', 'false');
    } finally {
      release();
    }
    await expect(modelList.getByRole('status')).toHaveCount(0);
    await expect(modelList.getByRole('alert')).toHaveText('モデル変更を確認できません');
    await expect(page.getByText('モデル変更を確認できません', { exact: true })).toHaveCount(1);
    await expect(model).toContainText('2.5 Pro');
    await page.keyboard.press('Escape');
    await expect(modelList).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(effort).toBeHidden();
    await expect(page.getByText('モデル変更を確認できません', { exact: true })).toBeVisible();
  } finally {
    await app.cleanup();
  }
});

test('a project deletion notice does not appear in a model picker used earlier', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, username);
    const project = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: '削除されるプロジェクト' });
    expect(project.status).toBe(201);
    await signIn(page, app.baseUrl);
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    const row = page.locator('.project-row').filter({ hasText: '削除されるプロジェクト' });
    await (await sidebarAction(page, row, '削除されるプロジェクト', 'project-home')).click();
    const projectHome = page.getByRole('region', { name: '削除されるプロジェクト', exact: true });
    await projectHome.getByLabel('プロジェクトの操作', { exact: true }).click();
    await projectHome.getByRole('button', { name: '新規チャット', exact: true }).click();
    const trigger = page.locator('.effort-trigger-btn');
    await expect(trigger).toContainText('2.5 Pro');
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.click();
    const effort = page.getByRole('dialog', { name: '推論レベル (Effort)' });
    await effort.locator('.effort-level-switch-btn').click();
    const models = page.getByRole('dialog', { name: 'モデル選択' });
    await models.getByRole('option', { name: 'Gemini 2.5 Flash' }).click();
    await expect(trigger).toContainText('2.5 Flash');

    // Delete from a separate client while the model picker is closed.
    await page.keyboard.press('Escape');
    if (await effort.isVisible()) await page.keyboard.press('Escape');
    await expect(models).toBeHidden();
    await expect(effort).toBeHidden();
    const deletion = await client.request('DELETE', '/api/projects/' + project.data.project.id);
    expect(deletion.status).toBe(200);
    const notice = /下書きのプロジェクトは削除されました/;
    await expect(page.locator('.composer-dock').getByRole('alert').getByText(notice)).toBeVisible();

    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.click();
    await expect(effort).toBeVisible();
    await expect(effort.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText(notice)).toHaveCount(1);

    // Closing before the configuration response must not hide the failure
    // behind the unrelated notice already shown by the composer.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const failure = 'モデルの設定を変更できませんでした';
    await page.route('**/api/preferences', async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      await gate;
      return route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: failure } });
    });
    await effort.locator('.effort-level-switch-btn').click();
    await models.getByRole('option', { name: 'Gemini 2.5 Pro' }).click();
    try {
      await expect(models.getByRole('status')).toHaveText('モデルを変更中');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(models).toBeHidden();
      await expect(effort).toBeHidden();
    } finally {
      release();
    }
    const composer = page.locator('.composer-dock');
    await expect(composer.getByRole('alert').getByText(failure, { exact: true })).toBeVisible();
    await expect(composer.getByRole('alert').getByText(notice)).toBeVisible();
    await expect(page.getByText(failure, { exact: true })).toHaveCount(1);
    await composer.getByRole('button', { name: 'モデル・思考レベルの通知を閉じる' }).click();
    await expect(page.getByText(failure, { exact: true })).toHaveCount(0);
    await expect(composer.getByRole('alert').getByText(notice)).toBeVisible();
  } finally {
    await app.cleanup();
  }
});

test('a delayed default-model verification failure stays with the new-chat picker', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let finishProbe = () => {};
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '既存のチャット' });
    app.ctx.db.createMessage({
      id: 'default-model-verification',
      userId,
      chatId: chat.id,
      role: 'assistant',
      status: 'completed',
      contentText: '会話内のメッセージ',
    });
    await signIn(page, app.baseUrl);
    const trigger = page.locator('.effort-trigger-btn');
    await expect(trigger).toContainText('2.5 Pro');
    const modelProbe = new Promise<void>(resolve => { finishProbe = resolve; });
    let probing = false;
    await page.route('**/api/agy/options?modelId=gemini-2.5-flash', async route => {
      probing = true;
      await modelProbe;
      await route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: '確認先が応答しません' } });
    });
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.click();
    await page.getByRole('dialog', { name: '推論レベル (Effort)' }).locator('.effort-level-switch-btn').click();
    await page.getByRole('option', { name: 'Gemini 2.5 Flash' }).click();
    await expect.poll(() => probing).toBe(true);
    await page.keyboard.press('Escape');
    if (await page.getByRole('dialog', { name: '推論レベル (Effort)' }).isVisible()) {
      await page.keyboard.press('Escape');
    }
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    await page.getByRole('button', { name: '既存のチャット', exact: true }).click();
    await expect(page.getByText('会話内のメッセージ', { exact: true })).toBeVisible();
    const probeResponse = page.waitForResponse(response => response.url().endsWith('/api/agy/options?modelId=gemini-2.5-flash'));
    finishProbe();
    await probeResponse;

    const failure = '既定のモデルを保存しました。利用できるか確認できませんでした。';
    await expect(page.getByText(failure, { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '新しいチャット', exact: true }).click();
    await expect(page.locator('.composer-dock').getByRole('alert').getByText(failure, { exact: true })).toBeVisible();
    await expect(page.getByText(failure, { exact: true })).toHaveCount(1);
  } finally {
    finishProbe();
    await app.cleanup();
  }
});

for (const nativeAccepts of [true, false]) {
  test(`changing effort holds the requested thumb position until the server responds (native ${nativeAccepts ? 'accepts' : 'keeps old level'})`, async ({ page, isMobile }) => {
    const app = await createTestServer({ installDocRuntime: 'off' });
    try {
      const { client } = await registerAndSeedAgy(app, username);
      await signIn(page, app.baseUrl);
      const trigger = page.locator('.effort-trigger-btn');
      await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
      const prompt = '思考レベルを変える前のメッセージ';
      await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(prompt);
      await page.getByRole('button', { name: '送信', exact: true }).click();
      await expect(page.locator('.assistant-markdown')).toContainText(prompt);
      const chatId = new URL(page.url()).searchParams.get('chatId')!;
      expect(chatId).toBeTruthy();
      await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
      await trigger.click();
      const dialog = page.getByRole('dialog', { name: '推論レベル (Effort)' });
      const slider = dialog.getByRole('slider');
      const track = dialog.locator('.effort-pill-track');
      await expect(dialog).not.toContainText('このチャット');
      await expect(slider).toHaveValue('1');
      const box = (await track.boundingBox())!;
      const thumb = (await track.locator('.effort-pill-thumb').boundingBox())!;
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let wantsEffort: string | null = null;
      await page.route('**/api/chats/' + chatId, async route => {
        if (route.request().method() !== 'PATCH') return route.continue();
        wantsEffort = route.request().postDataJSON().effortValue;
        await gate;
        if (nativeAccepts) return route.continue();
        const response = await route.fetch({ postData: { effortValue: 'medium' } });
        await route.fulfill({ response });
      });
      try {
        if (isMobile) {
          await page.touchscreen.tap(box.x + box.width - 8, box.y + box.height / 2);
        } else {
          await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2, { steps: 5 });
          await page.mouse.up();
        }
        await expect.poll(() => wantsEffort).toBe('high');
        await expect(slider).toHaveValue('2');
        await expect(dialog.locator('.effort-current-label')).toHaveText('推論レベル: 高 変更中');
        await expect(dialog.getByRole('status')).toHaveCount(1);
        await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
        await expect(trigger).not.toContainText('確認中');
      } finally {
        release();
      }
      await expect(dialog.getByRole('status')).toHaveCount(0);
      await expect(slider).toHaveValue(nativeAccepts ? '2' : '1');
      await expect(trigger.locator('.effort-trigger-level')).toHaveText(nativeAccepts ? '高' : '中');
      if (nativeAccepts) {
        await expect(dialog.getByRole('alert')).toHaveCount(0);
      } else {
        await expect(dialog.getByRole('alert')).toHaveText(/Antigravity.*変更/);
      }
      const saved = await client.request<{ chat: { effortValue: string } }>('GET', '/api/chats/' + chatId);
      expect(saved.data.chat.effortValue).toBe(nativeAccepts ? 'high' : 'medium');
    } finally {
      await app.cleanup();
    }
  });
}

test('switching chats does not silently drop a setting change while another chat is saving', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let release = () => {};
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const titles = ['設定変更テスト A', '設定変更テスト B'];
    const ids: string[] = [];
    for (const title of titles) {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      ids.push(chatId);
      app.ctx.db.createMessage({ id: title, userId, chatId, role: 'user', contentText: title, status: 'completed' });
    }
    const [a, b] = ids;
    await signIn(page, app.baseUrl + '/?chatId=' + a);
    const trigger = page.locator('.effort-trigger-btn');
    const change = async (key: 'End' | 'Home') => {
      await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
      await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
      await trigger.click();
      const slider = page.getByRole('slider', { name: '推論レベル (Effort)' });
      await slider.focus();
      await slider.press(key);
    };
    const gate = new Promise<void>(resolve => { release = resolve; });
    let aRequested = false;
    await page.route('**/api/chats/' + a, async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      aRequested = true;
      await gate;
      return route.continue();
    });
    await change('End');
    await expect.poll(() => aRequested).toBe(true);
    await page.keyboard.press('Escape');
    const aDraft = '確定した思考レベルで送る本文';
    const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await input.fill(aDraft);
    await expect(page.getByRole('button', { name: 'モデル・思考レベルを変更中', exact: true })).toBeDisabled();
    if (!isMobile) await input.press('Enter');
    await expect(input).toHaveValue(aDraft);
    expect(app.ctx.db.listMessages(userId, a).filter(m => m.role === 'user')).toHaveLength(1);
    const switchTo = async (title: string, chatId: string) => {
      if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
      await page.locator('.chat-item-main').filter({ hasText: title }).first().click();
      await expect(page).toHaveURL(new RegExp('chatId=' + chatId));
    };
    await switchTo(titles[1], b);
    await change('Home');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('低');
    release();
    await expect.poll(async () => (await client.request<{ chat: { effortValue: string } }>('GET', '/api/chats/' + a)).data.chat.effortValue).toBe('high');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('低');
    expect((await client.request<{ chat: { effortValue: string } }>('GET', '/api/chats/' + b)).data.chat.effortValue).toBe('low');
    await page.keyboard.press('Escape');
    await switchTo(titles[0], a);
    await expect(input).toHaveValue(aDraft);
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('高');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    await expect.poll(() => app.ctx.db.listMessages(userId, a).find(m => m.role === 'assistant')?.thoughtsText).toContain('effort=high');
  } finally { release(); await app.cleanup(); }
});

test('keyboard focus stays in both model and effort panels and returns when dismissed', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, username);
    await signIn(page, app.baseUrl);
    const trigger = page.locator('.effort-trigger-btn');
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.click();
    const effort = page.getByRole('dialog', { name: '推論レベル (Effort)' });
    const checkLoop = async (dialog: ReturnType<typeof page.getByRole>) => {
      for (const key of ['Shift+Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
      }
    };
    await checkLoop(effort);
    await effort.locator('.effort-level-switch-btn').click();
    const model = page.getByRole('dialog', { name: 'モデル選択' });
    await checkLoop(model);
    await page.keyboard.press('Escape');
    await expect(effort).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(effort).toBeHidden();
    await expect(trigger).toBeFocused();
  } finally { await app.cleanup(); }
});

test('parent native effort is shown and retained for the next prompt; child options never replace the parent', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const {client} = await registerAndSeedAgy(app, username);
    const made = await client.request<{chat:{id:string}}>('POST', '/api/chats', {
      title:'ネイティブ設定', modelId:'gemini-2.5-pro', effortValue:'medium',
    });
    expect(made.status).toBe(201);
    const chatId = made.data.chat.id;
    await signIn(page, app.baseUrl + '/?chatId=' + chatId);
    const trigger = page.locator('.effort-trigger-btn');
    const composer = page.getByRole('textbox', {name:'メッセージ',exact:true});
    const send = async (prompt:string) => {
      await composer.fill(prompt);
      await page.getByRole('button',{name:'送信',exact:true}).click();
      await expect(page.locator('.assistant-markdown').last()).toContainText(prompt);
    };
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
    await send('[MOCK_CHILD_CONFIG]');
    await expect(trigger).toContainText('2.5 Pro');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
    await send('[MOCK_NATIVE_EFFORT_HIGH]');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('高');
    const nextPrompt = '同じ設定で続ける';
    await send(nextPrompt);
    await expect(page.locator('.assistant-markdown').last()).toContainText('gemini-2.5-pro/high');
    const read = await client.request<{chat:{effortValue:string}}>('GET','/api/chats/'+chatId);
    expect(read.data.chat.effortValue).toBe('high');
  } finally { await app.cleanup(); }
});

test('a late HTTP reply does not undo a newer native configuration update', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let release = () => {};
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const response = await client.request<{chat:{id:string}}>('POST', '/api/chats', {
      title:'設定応答の順番', modelId:'gemini-2.5-pro', effortValue:'medium',
    });
    const chatId = response.data.chat.id;
    app.ctx.db.createMessage({id:'prior-config-history',userId,chatId,role:'assistant',
      status:'completed',contentText:'前の応答です。'});
    await signIn(page, app.baseUrl + '/?chatId=' + chatId);
    await expect(page.getByText('前の応答です。',{exact:true})).toBeVisible();
    const trigger = page.locator('.effort-trigger-btn');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    await page.route('**/api/chats/' + chatId, async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      const original = await route.fetch();
      held = true;
      await gate;
      await route.fulfill({ response: original });
    });
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.click();
    const slider = page.getByRole('slider');
    await slider.press('Home');
    await expect.poll(() => held).toBe(true);
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('低');
    const changed = await client.request('PATCH', '/api/chats/' + chatId, {effortValue:'high'});
    expect(changed.status).toBe(200);
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('高');
    release();
    await expect(page.getByRole('dialog', {name:'推論レベル (Effort)'}).getByRole('status')).toHaveCount(0);
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('高');
    await expect(slider).toHaveValue('2');
  } finally { release(); await app.cleanup(); }
});

test('opening a chat loads its history without reverting a newer config notification', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let release = () => {};
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const made = await client.request<{chat:{id:string}}>('POST', '/api/chats', {
      title:'チャット設定の同期', modelId:'gemini-2.5-pro', effortValue:'medium',
    });
    const chatId = made.data.chat.id;
    app.ctx.db.createMessage({id:'config-race-history',userId,chatId,role:'assistant',
      status:'completed',contentText:'前に確認した内容です。'});
    await signIn(page, app.baseUrl + '/?chatId=' + chatId);
    const trigger = page.locator('.effort-trigger-btn');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
    const sidebar = page.locator('.sidebar');
    const openSidebar = async () => {
      if (isMobile) await page.getByRole('button', {name:'メニューを開く',exact:true}).click();
    };
    await openSidebar();
    await sidebar.locator('.sidebar-new-chat-pill').click();
    await expect(page).not.toHaveURL(new RegExp(chatId));
    const gate = new Promise<void>(resolve => {release=resolve;});
    let held = false;
    await page.route('**/api/chats/' + chatId, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const oldResponse = await route.fetch();
      held = true;
      await gate;
      await route.fulfill({response:oldResponse});
    });
    await openSidebar();
    await sidebar.getByRole('button',{name:'チャット設定の同期',exact:true}).click();
    await expect.poll(() => held).toBe(true);
    const changed = await client.request('PATCH','/api/chats/'+chatId,{effortValue:'high'});
    expect(changed.status).toBe(200);
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('高');
    release();
    await expect(page.getByText('前に確認した内容です。',{exact:true})).toBeVisible();
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('高');
  } finally {release();await app.cleanup();}
});

test('a chat switch never displays the previous chat’s native model or effort', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let releaseA = () => {};
  let releaseB = () => {};
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    async function make(title:string, modelId:string, effortValue:string) {
      const created = await client.request<{chat:{id:string}}>('POST','/api/chats',{title,modelId,effortValue});
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      app.ctx.db.createMessage({id:'model-'+chatId,userId,chatId,role:'assistant',status:'completed',contentText:title+' の履歴'});
      return chatId;
    }
    const a = await make('調査チャット','gemini-2.5-pro','high');
    const b = await make('要約チャット','gemini-2.5-flash','low');
    await signIn(page, app.baseUrl+'/?chatId='+a);
    await expect(page.getByText('調査チャット の履歴',{exact:true})).toBeVisible();
    const trigger = page.locator('.effort-trigger-btn');
    await expect(trigger).toContainText('2.5 Pro');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('高');

    const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const send = page.getByRole('button', { name: '送信', exact: true });
    const spinner = send.locator(':scope > .composer-loading');
    const status = page.locator('.composer-inner').getByRole('status').filter({ hasText: 'モデルを読み込み中' });
    async function expectLoadingInSendDisc() {
      const skeleton = trigger.locator('.composer-model-skeleton');
      await expect(skeleton).toBeVisible();
      expect((await trigger.boundingBox())!.x).toBeGreaterThan((await page.getByRole('button', { name: '追加', exact: true }).boundingBox())!.x);
      await expect(spinner).toBeVisible();
      await expect(spinner).toHaveAttribute('aria-hidden', 'true');
      await expect(status).toHaveCount(1);
      await expect(send.locator('svg:not(.composer-loading svg)')).toHaveCount(0);
      await expect(page.locator('.composer-toolbar-right > .composer-loading')).toHaveCount(0);
      await expect(send).toBeDisabled();
      const disc = await spinner.evaluate((element) => {
        const spinnerBox = element.getBoundingClientRect();
        const buttonBox = element.parentElement!.getBoundingClientRect();
        const discStyle = getComputedStyle(element.parentElement!, '::before');
        const ownAnimation = getComputedStyle(element).animationName;
        const innerAnimation = element.firstElementChild ? getComputedStyle(element.firstElementChild).animationName : 'none';
        return {
          width: Number.parseFloat(discStyle.width),
          height: Number.parseFloat(discStyle.height),
          animationName: ownAnimation !== 'none' ? ownAnimation : innerAnimation,
          dx: Math.abs(spinnerBox.x + spinnerBox.width / 2 - (buttonBox.x + buttonBox.width / 2)),
          dy: Math.abs(spinnerBox.y + spinnerBox.height / 2 - (buttonBox.y + buttonBox.height / 2)),
          radius: Math.max(spinnerBox.width, spinnerBox.height) / 2,
        };
      });
      expect([disc.width, disc.height]).toEqual([32, 32]);
      expect(disc.animationName).not.toBe('none');
      expect(disc.dx).toBeLessThanOrEqual(1);
      expect(disc.dy).toBeLessThanOrEqual(1);
      expect(disc.radius + Math.max(disc.dx, disc.dy)).toBeLessThan(16);
    }

    const sidebar = page.locator('.sidebar');
    const switchTo = async (title:string) => {
      if (isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
      await sidebar.getByRole('button',{name:title,exact:true}).click();
    };
    async function holdFirstDetail(chatId:string) {
      let held = false;
      let started = false;
      let release = () => {};
      const pending = new Promise<void>(resolve => { release=resolve; });
      await page.route('**/api/chats/'+chatId, async route => {
        if (route.request().method() !== 'GET' || started) return route.continue();
        started=true;
        const response=await route.fetch();
        held=true;
        await pending;
        await route.fulfill({response});
      });
      return { release, captured: () => held };
    }
    const delayedB = await holdFirstDetail(b);
    releaseB = delayedB.release;
    await switchTo('要約チャット');
    await expect.poll(delayedB.captured).toBe(true);
    await input.focus();
    await expect(trigger).toHaveAccessibleName('モデルを読み込み中');
    await expect(trigger).toHaveAttribute('aria-busy', 'true');
    await expectLoadingInSendDisc();
    await expect(trigger).toHaveText('');
    await expect(trigger).toBeDisabled();
    await input.fill('モデル情報の読み込み中にも下書きを作成');
    await expect(send).toBeEnabled();
    await expect(spinner).toBeVisible();
    await expect(send.locator('svg:not(.composer-loading svg)')).toHaveCount(0);
    await input.clear();
    releaseB();
    await expect(page.getByText('要約チャット の履歴',{exact:true})).toBeVisible();
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('低');

    const delayedA = await holdFirstDetail(a);
    releaseA = delayedA.release;
    await switchTo('調査チャット');
    await expect.poll(delayedA.captured).toBe(true);
    await input.focus();
    await expect(trigger).toHaveAccessibleName('モデルを読み込み中');
    await expect(trigger).toHaveAttribute('aria-busy', 'true');
    await expectLoadingInSendDisc();
    await expect(trigger).toHaveText('');
    await expect(trigger).toBeDisabled();
    await switchTo('要約チャット');
    await expect(page.getByText('要約チャット の履歴',{exact:true})).toBeVisible();
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('低');
    const late = page.waitForResponse(response => response.url().endsWith('/api/chats/'+a) && response.request().method()==='GET');
    releaseA();
    await late;
    await expect(trigger).toContainText('2.5 Flash');
    await expect(trigger.locator('.effort-trigger-level')).toHaveText('低');
    await expect(page.getByText('調査チャット の履歴',{exact:true})).toHaveCount(0);

    await input.fill('[ACCEPTANCE_CHAT_STREAM] composer send and stop after model load');
    await expect(spinner).toHaveCount(0);
    await expect(status).toHaveCount(0);
    await expect(send.locator('svg')).toBeVisible();
    await expect(send).toBeEnabled();
    await send.click();
    const stop = page.getByRole('button', { name: '生成を停止', exact: true });
    await expect(stop.locator('svg')).toBeVisible();
    await expect(stop.locator('.composer-loading')).toHaveCount(0);
    await expect(send).toHaveCount(0);
    await stop.click();
    await expect.poll(() => app.ctx.db.listMessages(userId, b).find((message) => message.status === 'cancelled')?.role).toBe('assistant');
  } finally { releaseA();releaseB();await app.cleanup(); }
});


test('model loading never takes over the stop button of an active run', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let release = () => {};
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const title = '読込中のチャット';
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const chatPath = '/api/chats/' + chatId;
    app.ctx.db.createMessage({
      id: 'loading-stop-history', userId, chatId, role: 'assistant', status: 'completed', contentText: '既存の会話',
    });
    await signIn(page, app.baseUrl);
    let held = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**' + chatPath, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      expect((await response.json()).activeRun).toBeNull();
      held = true;
      await gate;
      await route.fulfill({ response });
    });
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    const row = page.locator('.sidebar').getByRole('button', { name: title, exact: true });
    await expect(row).toBeVisible();
    await row.click();
    await expect.poll(() => held).toBe(true);
    const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await input.focus();
    await expect(page.locator('.effort-trigger-btn')).toHaveAttribute('aria-busy', 'true');

    const result = await client.request('POST', chatPath + '/messages', { text: '[ACCEPTANCE_CHAT_STREAM] Separate browser tab' });
    expect(result.status).toBe(202);
    const stop = page.getByRole('button', { name: '生成を停止', exact: true });
    await expect(stop.locator('svg')).toBeVisible();
    await expect(page.locator('.effort-trigger-btn')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('.composer-toolbar-right .composer-loading')).toHaveCount(0);
    await input.fill('フォローアップ下書き');
    const followup = page.getByRole('button', { name: 'フォローアップとして送信', exact: true });
    await expect(followup.locator(':scope > .composer-loading')).toBeVisible();
    await expect(stop.locator('.composer-loading')).toHaveCount(0);
    await expect(stop.locator('svg')).toBeVisible();
    const detail = page.waitForResponse(response =>
      new URL(response.url()).pathname === chatPath && response.request().method() === 'GET');
    release();
    await detail;
    await expect(followup.locator('svg')).toBeVisible();
    await expect(stop.locator('svg')).toBeVisible();
    await stop.click();
    await expect.poll(() => app.ctx.db.listMessages(userId, created.data.chat.id)
      .some(message => message.role === 'assistant' && message.status === 'cancelled')).toBe(true);
    await expect(input).toHaveValue('フォローアップ下書き');
  } finally { release(); await app.cleanup(); }
});


test('a pending session recovery does not show a spinner in another chat', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    async function create(title: string) {
      const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      app.ctx.db.createMessage({ id: chat.id + '-history', userId, chatId: chat.id, role: 'assistant',
        status: 'completed', contentText: title + 'の履歴' });
      return chat.id;
    }
    const a = await create('復旧待ち');
    await create('別の会話');
    const error = { code: 'BUILTIN_RULES_UNAVAILABLE', message: '準備できません' };
    await page.route('**/api/chats/' + a, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), builtinReadinessError: error } });
    });
    let waiting = false;
    await page.route('**/api/chats/' + a + '/session/retry', async route => {
      waiting = true;
      await gate;
      await route.fulfill({ status: 503, json: { error: error.code, message: error.message } });
    });
    await signIn(page, app.baseUrl + '/?chatId=' + a);
    await page.getByRole('button', { name: '準備を再試行', exact: true }).click();
    await expect.poll(() => waiting).toBe(true);
    const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await input.focus();
    await expect(page.locator('.send-btn > .composer-loading')).toBeVisible();
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    await page.locator('.sidebar').getByRole('button', { name: '別の会話', exact: true }).click();
    await expect(page.getByText('別の会話の履歴')).toBeVisible();
    await input.fill('別の会話の下書き');
    await expect(page.getByRole('button', { name: '送信', exact: true }).locator('svg')).toBeVisible();
    await expect(page.locator('.send-btn > .composer-loading')).toHaveCount(0);
  } finally { release(); await app.cleanup(); }
});

test('partial native configuration hides unverified model and effort values without inventing a slider selection', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    async function make(title: string, modelId: string, effortValue: string) {
      const created = await client.request<{chat:{id:string}}>('POST', '/api/chats', {title, modelId, effortValue});
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      app.ctx.db.createMessage({id:'partial-'+chatId,userId,chatId,role:'assistant',status:'completed',contentText:title+' の履歴'});
      return chatId;
    }
    const a = await make('部分通知の調査', 'gemini-2.5-pro', 'high');
    const b = await make('部分通知の要約', 'gemini-2.5-flash', 'low');
    await page.route(/\/api\/quota(?:\/refresh)?$/, route => route.fulfill({
      json: { quota: { userId, status: 'ok', fetchedAt: Date.now(), rawSummary: null, errorMessage: null,
        buckets: [
          newWindow('Gemini 2.5 Flash', 38, null),
          newWindow('Gemini 2.5 Pro', 72, new Date(Date.now()+3600000).toISOString()),
        ],
      } },
    }));
    let configWrites = 0;
    await page.route('**/api/chats/*', async route => {
      const chatId = new URL(route.request().url()).pathname.split('/').at(-1);
      if (chatId !== a && chatId !== b) return route.continue();
      if (route.request().method() !== 'GET') {
        if (route.request().method() === 'PATCH') configWrites++;
        return route.continue();
      }
      const response = await route.fetch();
      const payload = await response.json() as { sessionOptions: ParsedSessionOptions };
      const native = payload.sessionOptions;
      payload.sessionOptions = {
        ...native,
        currentModelId: chatId === a ? null : native.currentModelId,
        currentEffortValue: null,
        configOptions: native.configOptions.flatMap(option => {
          if (option.id === native.modelOptionId) {
            return [{ ...option, currentValue: chatId === a ? '' : option.currentValue,
              options: option.options.filter(item => item.value === 'gemini-2.5-flash') }];
          }
          if (option.id === native.effortOptionId) {
            return chatId === a ? [{ ...option, currentValue: '',
              options: option.options.filter(item => item.value === 'low') }] : [];
          }
          return [option];
        }),
      };
      await route.fulfill({ response, json: payload });
    });
    await signIn(page, app.baseUrl + '/?chatId=' + a);
    await expect(page.getByText('部分通知の調査 の履歴', {exact:true})).toBeVisible();
    const trigger = page.locator('.effort-trigger-btn');
    if (isMobile) await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await expect(trigger).toHaveAccessibleName('モデルを選択');
    await expect(trigger).not.toContainText(/保存値|2.5 Pro|未確認/);
    await expect(trigger.locator('.effort-trigger-level')).toHaveCount(0);
    const quota = page.getByTitle('アカウント別の利用枠を確認', {exact:true});
    await expect(quota).toHaveText('利用枠');
    await quota.click();
    const quotaDialog = page.getByRole('dialog', {name:'利用枠とアカウント状態'});
    await expect(quotaDialog).not.toContainText('保存値');
    const savedBucket = quotaDialog.locator('.quota-group-card').filter({ hasText: 'Gemini 2.5 Pro' });
    await expect(savedBucket).toContainText('Gemini 2.5 Pro');
    await expect(quotaDialog.locator('.quota-scope-tag')).toHaveCount(0);
    await expect(savedBucket).toContainText('72%');
    await expect(quota).toHaveText('利用枠');
    await quotaDialog.getByRole('button',{name:'閉じる',exact:true}).click();

    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.click();
    const effort = page.getByRole('dialog', {name:'推論レベル (Effort)'});
    await expect(effort.getByRole('slider')).toHaveCount(0);
    await expect(effort.getByRole('button', {name:/^低/})).toBeVisible();
    await effort.locator('.effort-level-switch-btn').click();
    const models = page.getByRole('dialog', {name:'モデル選択'});
    await expect(models.getByRole('option')).toHaveCount(1);
    await expect(models.getByRole('option', {name:'Gemini 2.5 Flash'})).toHaveAttribute('aria-selected','false');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(effort).toBeHidden();

    if (isMobile) await page.getByRole('button', {name:'メニューを開く',exact:true}).click();
    await page.getByRole('button', {name:'部分通知の要約',exact:true}).click();
    await expect(page.getByText('部分通知の要約 の履歴',{exact:true})).toBeVisible();
    if (isMobile) await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await expect(trigger).toHaveAccessibleName('Gemini 2.5 Flash');
    await expect(trigger.locator('.effort-trigger-level')).toHaveCount(0);
    await expect(trigger).not.toContainText('高');
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.click();
    await expect(models.getByRole('option', {name:'Gemini 2.5 Flash'})).toHaveAttribute('aria-selected','true');
    await expect(models.getByRole('slider')).toHaveCount(0);
    expect(configWrites).toBe(0);
  } finally {
    await app.cleanup();
  }
});


test('keyboard focus enters directly offered native effort choices when model switching is unavailable', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const created = await client.request<{chat:{id:string}}>('POST', '/api/chats', {
      title: '推論レベルを確認', modelId: 'gemini-2.5-pro', effortValue: 'high',
    });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    app.ctx.db.createMessage({id:'effort-focus-'+chatId,userId,chatId,role:'assistant',status:'completed',contentText:'確認用の履歴'});
    let configWrites = 0;
    await page.route('**/api/chats/'+chatId, async route => {
      if (route.request().method() !== 'GET') {
        if (route.request().method() === 'PATCH') configWrites++;
        return route.continue();
      }
      const response = await route.fetch();
      const payload = await response.json() as { sessionOptions: ParsedSessionOptions };
      const native = payload.sessionOptions;
      payload.sessionOptions = {
        ...native, modelOptionId: null, currentModelId: null, currentEffortValue: null,
        configOptions: native.configOptions.filter(option => option.id === native.effortOptionId)
          .map(option => ({...option, currentValue:''})),
      };
      await route.fulfill({response, json:payload});
    });
    await signIn(page, app.baseUrl + '/?chatId=' + chatId);
    await expect(page.getByText('確認用の履歴', {exact:true})).toBeVisible();
    const trigger = page.locator('.effort-trigger-btn');
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await trigger.focus();
    await page.keyboard.press('Enter');
    const effort = page.getByRole('dialog', {name:'推論レベル (Effort)'});
    const choices = effort.getByRole('group', {name:'利用できる推論レベル'}).getByRole('button');
    await expect(choices.first()).toBeFocused();
    await expect(choices.nth(1)).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(effort).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(configWrites).toBe(0);
  } finally {
    await app.cleanup();
  }
});
