import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_project_appearance';
const projectName = '観測計画のプロジェクト';
const composer = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const sidebar = (page: Page) => page.locator('#main-sidebar');
const projectRow = (page: Page) => sidebar(page).locator('.project-row').filter({ hasText: projectName });
const colors = (page: Page) => page.getByRole('dialog', { name: 'プロジェクトのアイコンと色', exact: true });
const badgeButton = (parent: Locator) => parent.getByRole('button', { name: 'プロジェクトのアイコンと色を変更', exact: true });
const editDialog = (page: Page) => page.getByRole('dialog', { name: 'プロジェクト設定', exact: true });
const press = (locator: Locator, hasTouch: boolean) => hasTouch ? locator.tap() : locator.click();

async function badge(target: Locator, glyph: string, tone: string) {
  const value = target.locator('.project-badge');
  await expect(value).toHaveAttribute('data-project-glyph', glyph);
  await expect(value).toHaveAttribute('data-project-tone', tone);
}

async function showSidebar(page: Page, hasTouch: boolean) {
  if (hasTouch && !(await sidebar(page).evaluate(node => node.classList.contains('open')))) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
  }
  await expect(sidebar(page)).toBeVisible();
}

async function load(page: Page, url: string) {
  await page.goto(url);
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  await expect(login.or(composer(page))).toBeVisible();
  if (await login.isVisible()) {
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await login.click();
  }
  await expect(composer(page)).toBeVisible();
  await expect(page.locator('.header-connection-state')).toHaveCount(0);
}

function responseFor(page: Page, method: string, pathname: string) {
  return page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === pathname);
}

test('project badges are staged, saved and synchronized without changing an existing ACP turn', async ({ page, context, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    await load(page, app.baseUrl);
    const projectWrites: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/projects') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        projectWrites.push(request.method() + ' ' + pathname);
      }
    });
    const catalog = page.getByRole('dialog', { name: 'プロジェクト', exact: true });
    const showCatalog = async () => {
      if (!(await catalog.isVisible())) await page.getByRole('button', { name: 'プロジェクトを開く', exact: true }).tap();
      await expect(catalog).toBeVisible();
    };
    if (hasTouch) {
      await showCatalog();
      await catalog.getByRole('button', { name: '新しいプロジェクト', exact: true }).tap();
    } else {
      await showSidebar(page, hasTouch);
      await sidebar(page).getByRole('button', { name: 'プロジェクトを作成', exact: true }).click();
    }
    const create = page.getByRole('dialog', { name: '新しいプロジェクト', exact: true });
    const picker = colors(page);
    const choose = async (icon: string, tone: string) => {
      const glyph = picker.getByRole('group', { name: 'アイコン', exact: true }).getByRole('button', { name: icon, exact: true });
      const color = picker.getByRole('group', { name: '色', exact: true }).getByRole('button', { name: tone, exact: true });
      await press(glyph, hasTouch);
      await press(color, hasTouch);
      await expect(glyph).toHaveAttribute('aria-pressed', 'true');
      await expect(color).toHaveAttribute('aria-pressed', 'true');
    };
    await create.getByRole('textbox', { name: 'プロジェクト名', exact: true }).fill(projectName);
    await badge(badgeButton(create), 'folder', 'neutral');
    await press(badgeButton(create), hasTouch);
    await choose('開発', '紫');
    await badge(picker.locator('.project-badge-preview'), 'terminal', 'violet');
    await press(picker.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
    await expect(picker).toBeHidden();
    await badge(badgeButton(create), 'folder', 'neutral');
    await press(badgeButton(create), hasTouch);
    await choose('開発', '紫');
    await page.screenshot({ path: info.outputPath('project-badge-picker.png'), animations: 'disabled' });
    await press(picker.getByRole('button', { name: '適用', exact: true }), hasTouch);
    await expect(picker).toBeHidden();
    await badge(badgeButton(create), 'terminal', 'violet');
    expect(projectWrites).toEqual([]);
    expect(app.ctx.db.listProjects(userId)).toEqual([]);
    const [created] = await Promise.all([responseFor(page, 'POST', '/api/projects'),
      press(create.getByRole('button', { name: 'プロジェクトを作成', exact: true }), hasTouch)]);
    expect(created.status()).toBe(201);
    expect(created.request().postDataJSON()).toMatchObject({ appearance: { glyph: 'terminal', tone: 'violet' } });
    const { project } = await created.json() as { project: { id: string; contextVersion: number } };
    const path = '/api/projects/' + project.id;
    await expect(create).toBeHidden();
    if (hasTouch) {
      await showCatalog();
      await badge(catalog.getByRole('button', { name: projectName + 'で新規チャット', exact: true }), 'terminal', 'violet');
      await catalog.getByRole('button', { name: 'プロジェクトを閉じる', exact: true }).tap();
    }
    await showSidebar(page, hasTouch);
    await badge(projectRow(page), 'terminal', 'violet');

    // Exercise appearance changes with a real, deterministically paused mock
    // turn rather than accepting a synthetic idle/session placeholder.
    const chat = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '外観変更前の会話', projectId: project.id });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    const prompt = '実行状態を保持してください [PERMISSION]';
    const sent = await client.request('POST', `/api/chats/${chatId}/messages`, { text: prompt });
    expect(sent.status).toBe(202);
    await expect.poll(() => app.ctx.db.getActiveRunForChat(userId, chatId)?.status).toBe('awaiting_permission');
    const storedChat = app.ctx.db.getChat(userId, chatId)!;
    const runId = app.ctx.db.getActiveRunForChat(userId, chatId)!.id;
    const storedMessages = app.ctx.db.listMessages(userId, chatId).map(message => [message.id, message.status, message.contentText]);
    const url = new URL('/?chatId=' + chatId, app.baseUrl).href;
    await load(page, url);
    await expect(page.getByRole('region', { name: 'ツール実行の承認待ち' })).toBeVisible();
    const mirror = await context.newPage();
    try {
      await load(mirror, url);
      await expect(mirror.getByRole('region', { name: 'ツール実行の承認待ち' })).toBeVisible();
      await showSidebar(mirror, hasTouch);
      await badge(projectRow(mirror), 'terminal', 'violet');
      await page.bringToFront();
      await showSidebar(page, hasTouch);

      const acpCalls: string[] = [];
      const ensure = app.ctx.acp.ensureSessionOptions.bind(app.ctx.acp);
      app.ctx.acp.ensureSessionOptions = (...args) => { acpCalls.push('ensure'); return ensure(...args); };
      const execute = app.ctx.acp.executeTurn.bind(app.ctx.acp);
      app.ctx.acp.executeTurn = (...args) => { acpCalls.push('execute'); return execute(...args); };
      const replace = app.ctx.acp.replaceProjectContextSession.bind(app.ctx.acp);
      app.ctx.acp.replaceProjectContextSession = (...args) => { acpCalls.push('replace'); return replace(...args); };
      const checkContext = () => {
        expect(app.ctx.db.getProject(userId, project.id)?.contextVersion).toBe(project.contextVersion);
        expect(app.ctx.db.getChat(userId, chatId)).toMatchObject({
          projectId: project.id, projectContextVersion: storedChat.projectContextVersion, acpSessionId: storedChat.acpSessionId,
        });
        expect(app.ctx.db.getRun(userId, runId)?.status).toBe('awaiting_permission');
        expect(app.ctx.db.listMessages(userId, chatId).map(message => [message.id, message.status, message.contentText])).toEqual(storedMessages);
      };
      const editor = editDialog(page);
      const openEdit = () => press(projectRow(page).getByRole('button', { name: 'プロジェクト設定・資料編集', exact: true }), hasTouch);
      const patch = () => Promise.all([responseFor(page, 'PATCH', path),
        press(editor.getByRole('button', { name: '変更を保存', exact: true }), hasTouch)]);
      await openEdit();
      await press(badgeButton(editor), hasTouch);
      await choose('執筆', '緑');
      await press(picker.getByRole('button', { name: '適用', exact: true }), hasTouch);
      await badge(badgeButton(editor), 'writing', 'green');
      expect(projectWrites).toEqual(['POST /api/projects']);
      // Cancel the entire project edit after accepting the inner picker.
      await Promise.all([
        page.waitForEvent('dialog').then(prompt => {
          expect(prompt.type()).toBe('confirm');
          return prompt.accept();
        }),
        press(editor.getByRole('button', { name: '閉じる', exact: true }), hasTouch),
      ]);
      await expect(editor).toBeHidden();
      await badge(projectRow(page), 'terminal', 'violet');
      await badge(projectRow(mirror), 'terminal', 'violet');

      await openEdit();
      await badge(badgeButton(editor), 'terminal', 'violet');
      await press(badgeButton(editor), hasTouch);
      await choose('執筆', '緑');
      await press(picker.getByRole('button', { name: '適用', exact: true }), hasTouch);
      expect(projectWrites).toEqual(['POST /api/projects']);
      const [updated] = await patch();
      expect(updated.ok()).toBe(true);
      expect(updated.request().postDataJSON()).toMatchObject({ appearance: { glyph: 'writing', tone: 'green' } });
      await expect(editor.getByRole('status')).toHaveText('保存しました。');
      await press(editor.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
      await expect(editor).toBeHidden();
      await badge(projectRow(page), 'writing', 'green');
      await badge(projectRow(mirror), 'writing', 'green');
      expect(acpCalls).toEqual([]);
      checkContext();

      await mirror.reload();
      await expect(mirror.getByRole('region', { name: 'ツール実行の承認待ち' })).toBeVisible();
      await showSidebar(mirror, hasTouch);
      await badge(projectRow(mirror), 'writing', 'green');
      checkContext();
      await page.bringToFront();
      acpCalls.length = 0; // The explicit reload can prepare the usual session.
      await openEdit();
      await press(badgeButton(editor), hasTouch);
      await press(picker.getByRole('button', { name: '標準に戻す', exact: true }), hasTouch);
      await badge(picker.locator('.project-badge-preview'), 'folder', 'neutral');
      await press(picker.getByRole('button', { name: '適用', exact: true }), hasTouch);
      await badge(badgeButton(editor), 'folder', 'neutral');
      expect(projectWrites).toEqual(['POST /api/projects', 'PATCH ' + path]);
      const [reset] = await patch();
      expect(reset.ok()).toBe(true);
      expect(reset.request().postDataJSON()).toMatchObject({ appearance: null });
      await expect(editor.getByRole('status')).toHaveText('保存しました。');
      await press(editor.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
      await badge(projectRow(page), 'folder', 'neutral');
      await badge(projectRow(mirror), 'folder', 'neutral');
      expect(app.ctx.db.getProject(userId, project.id)?.appearance).toBeNull();
      expect(projectWrites).toEqual(['POST /api/projects', 'PATCH ' + path, 'PATCH ' + path]);
      expect(acpCalls).toEqual([]);
      checkContext();
    } finally {
      await mirror.close();
    }
  } finally {
    await app.cleanup();
  }
});

test('saving only a project badge does not overwrite fields changed outside the open form', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const initial = await client.request<{ project: { id: string; contextVersion: number } }>('POST', '/api/projects', {
      name: projectName, description: '最初の説明', instructions: '最初の共有指示',
    });
    expect(initial.status).toBe(201);
    const projectId = initial.data.project.id;
    const path = '/api/projects/' + projectId;
    await load(page, app.baseUrl);
    await showSidebar(page, hasTouch);
    await press(projectRow(page).getByRole('button', { name: 'プロジェクト設定・資料編集', exact: true }), hasTouch);
    const editor = editDialog(page);
    await expect(editor.getByRole('textbox', { name: 'プロジェクト名', exact: true })).toHaveValue(projectName);
    await press(badgeButton(editor), hasTouch);
    const picker = colors(page);
    await press(picker.getByRole('group', { name: 'アイコン', exact: true })
      .getByRole('button', { name: '開発', exact: true }), hasTouch);
    await press(picker.getByRole('group', { name: '色', exact: true })
      .getByRole('button', { name: '紫', exact: true }), hasTouch);
    await press(picker.getByRole('button', { name: '適用', exact: true }), hasTouch);
    await badge(badgeButton(editor), 'terminal', 'violet');
    const remote = { name: '別の端末で更新した名称', description: '別の端末で更新した説明', instructions: '新しい共有指示を維持する。' };
    const changed = await client.request<{ project: { contextVersion: number } }>('PATCH', path, remote);
    expect(changed.status).toBe(200);
    expect(changed.data.project.contextVersion).toBeGreaterThan(initial.data.project.contextVersion);
    await expect(sidebar(page).locator('.project-row').filter({ hasText: remote.name })).toHaveCount(1);

    const [saved] = await Promise.all([responseFor(page, 'PATCH', path),
      press(editor.getByRole('button', { name: '変更を保存', exact: true }), hasTouch)]);
    expect(saved.ok()).toBe(true);
    expect(saved.request().postDataJSON()).toEqual({ appearance: { glyph: 'terminal', tone: 'violet' } });
    expect(app.ctx.db.getProject(userId, projectId)).toMatchObject({
      ...remote, appearance: { glyph: 'terminal', tone: 'violet' }, contextVersion: changed.data.project.contextVersion,
    });
    await expect(editor.getByRole('status')).toContainText('保存しました。');
  } finally {
    await app.cleanup();
  }
});
