import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { createTestServer, registerAndSeedAgy, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';

const title = 'Workspace actor acceptance';
const username = 'workspace-actor';
const password = 'workspace-actor-pass';
const runtime = process.env.AGY_PR3A_RUNTIME_DIR;
const fixtures = process.env.AGY_PR3A_FIXTURE_DIR;
const source = 'First unchanged\nSecond original\nThird unchanged';

async function setup(files: Array<[string, string | Buffer]>, office = false) {
  const server = await createTestServer({
    installDocRuntime: office ? (process.env.AGY_PR3A_PROFILE === 'full' ? 'full' : 'compact') : 'off',
    ...(office ? { docRuntimeDir: runtime!, sandboxMode: 'off' as const, allowUnsandboxedDocWorkers: true } : {}),
  });
  try {
    const api = new TestApiClient(server.baseUrl);
    const registration = await api.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username, displayName: 'Workspace Actor', password,
    });
    expect(registration.status).toBe(201);
    const userId = registration.data.user.id;
    seedAuthenticatedMockProfile(server.ctx, userId);
    const chat = await api.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    const ids: Record<string, string> = {};
    // Only the starting state is seeded. Saves, edits, races and recovery go through the product.
    for (const [name, bytes] of files) {
      const { artifact } = await server.ctx.artifactService.createArtifact({
        userId, chatId, scopeKind: 'chat', relPath: name, content: Buffer.from(bytes),
        actorKind: 'ai',
      });
      ids[name] = artifact.id;
    }
    const now = Date.now();
    server.ctx.db.createMessage({
      id: 'acceptance-workspace-message', chatId, userId, clientMessageId: null, role: 'assistant',
      contentText: files.map(([name]) => `[${name}](${name})`).join('\n\n'),
      thoughtsText: '', toolCalls: [], attachments: [], artifactIds: Object.values(ids),
      status: 'completed', runId: null, errorMessage: null, createdAt: now, updatedAt: now,
    });
    return {
      ...server, userId, chatId, ids,
      read: (name: string, revision: number) => readFile(
        server.ctx.artifactService.getRevisionContentBlob(userId, ids[name], revision).blobPath),
    };
  } catch (error) {
    await server.cleanup();
    throw error;
  }
}

async function enter(page: Page, origin: string, login: boolean) {
  await page.goto(origin);
  if (login) {
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill(password);
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  }
  await page.locator('.header-bar').waitFor({ state: 'visible' });
  const chat = page.locator('.sidebar .chat-item').filter({ hasText: title });
  // On phone, the chat list lives behind the top-left menu.
  if ((page.viewportSize()?.width ?? 1280) < 700 && !(await chat.isVisible())) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  }
  await chat.click();
}

async function open(page: Page, name: string) {
  await page.locator('.workspace-file-link').filter({ hasText: name }).click();
  const workspace = page.getByRole('dialog', { name, exact: true });
  await expect(workspace).toBeVisible();
  return workspace;
}

const mode = (workspace: Locator, name: '編集' | '依頼') =>
  workspace.getByRole('button', { name, exact: true });
const status = (workspace: Locator) => workspace.locator('.workspace-status');
const saveButton = (workspace: Locator) => workspace.getByRole('button', { name: '保存', exact: true });
const lines = (workspace: Locator) => workspace.locator('.cm-line');

async function save(workspace: Locator, revision: number) {
  await saveButton(workspace).click();
  await expect(status(workspace)).toContainText(`バージョン ${revision}`, { timeout: 45_000 });
  await expect(status(workspace)).toContainText('保存済み');
}

async function editSource(page: Page, workspace: Locator, updated: string) {
  await mode(workspace, '編集').click();
  const editor = workspace.getByRole('textbox', { name: 'ソース' });
  await expect(editor).toBeEditable();
  await editor.focus();
  await workspace.getByRole('button', { name: '全選択', exact: true }).click();
  await page.keyboard.insertText(updated);
  await expect.poll(() => lines(workspace).allTextContents()).toEqual(updated.split('\n'));
  await expect(status(workspace)).toContainText('未保存の変更');
}

async function close(workspace: Locator) {
  await workspace.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(workspace).toHaveCount(0);
}

async function download(page: Page, workspace: Locator, name: string) {
  const [result] = await Promise.all([
    page.waitForEvent('download'),
    workspace.getByRole('link', { name: 'ダウンロード', exact: true }).click(),
  ]);
  expect(result.suggestedFilename()).toBe(name);
  const location = await result.path();
  expect(location).toBeTruthy();
  return readFile(location!);
}

test('[A01] source and grid: chat link, edit, save, reopen, and download the same revision', async ({ page, isMobile }) => {
  const app = await setup([['notes.txt', source], ['counts.csv', 'Item,Count\nApple,7\nPear,10\n']]);
  try {
    await enter(page, app.baseUrl, true);
    const textName = 'notes.txt';
    const changed = source.replace('Second original', 'Second edited in Workspace');
    let workspace = await open(page, textName);
    await editSource(page, workspace, changed);
    // Exercise the actual saving control, not just a standalone component screenshot.
    const primarySave = saveButton(workspace);
    if (isMobile) await expect(primarySave).toHaveAttribute('data-mobile-variant', 'primary');
    else await expect(primarySave).not.toHaveAttribute('data-mobile-variant', /.+/);
    await test.info().attach('workspace-source-edit', { body: await workspace.screenshot({path: test.info().outputPath('workspace-source-edit.png')}), contentType: 'image/png' });
    await save(workspace, 2);
    await close(workspace);
    workspace = await open(page, textName);
    await expect(status(workspace)).toContainText('バージョン 2');
    await expect(workspace.locator('pre code')).toHaveText(changed);
    expect((await download(page, workspace, textName)).toString()).toBe(changed);
    expect((await app.read(textName, 2)).toString()).toBe(changed);
    expect((await app.read(textName, 1)).toString()).toBe(source);
    await close(workspace);

    const gridName = 'counts.csv';
    workspace = await open(page, gridName);
    await mode(workspace, '編集').click();
    await workspace.getByRole('gridcell', { name: 'B2', exact: true }).click();
    await workspace.getByRole('textbox', { name: '数式・セル値' }).fill('8');
    await save(workspace, 2);
    await close(workspace);
    workspace = await open(page, gridName);
    await expect(status(workspace)).toContainText('バージョン 2');
    await expect(workspace.getByRole('gridcell', { name: 'B2', exact: true })).toHaveText('8');
    const persisted = await app.read(gridName, 2);
    expect(persisted.toString()).toMatch(/^Item,Count\r?\nApple,8\r?\nPear,10\r?\n?$/);
    expect(await download(page, workspace, gridName)).toEqual(persisted);
  } finally {
    await app.cleanup();
  }
});

test('[A01] page: edit a slide through the chat-link Workspace and reopen/download revision 2', async ({ page }) => {
  if (process.env.CI && (!runtime || !fixtures)) throw new Error('Real document runtime and fixture directory are required for A01 page in CI.');
  test.skip(!runtime || !fixtures, 'Set AGY_PR3A_RUNTIME_DIR and AGY_PR3A_FIXTURE_DIR for the real slide browser case.');
  test.setTimeout(150_000);
  const name = 'sample.pptx';
  const app = await setup([[name, await readFile(path.join(fixtures!, name))]], true);
  try {
    await enter(page, app.baseUrl, true);
    let workspace = await open(page, name);
    await mode(workspace, '編集').click();
    const original = workspace.getByRole('button', { name: 'Title', exact: true });
    await original.click({ timeout: 45_000 });
    await original.press('F2');
    const text = workspace.getByRole('textbox', { name: 'キャンバス内の図形テキスト' });
    const updated = 'Acceptance slide revised';
    await text.fill(updated);
    await text.press('Escape');
    await save(workspace, 2);
    await close(workspace);
    workspace = await open(page, name);
    await expect(status(workspace)).toContainText('バージョン 2');
    await mode(workspace, '編集').click();
    await workspace.getByRole('button', { name: 'Title', exact: true }).click({ timeout: 45_000 });
    await expect(workspace.getByRole('textbox', { name: '図形テキスト', exact: true })).toHaveValue(updated);
    const bytes = await download(page, workspace, name);
    expect(bytes).toEqual(await app.read(name, 2));
    const zip = await JSZip.loadAsync(bytes);
    expect(await zip.file('ppt/slides/slide1.xml')!.async('string')).toContain(updated);
  } finally {
    await app.cleanup();
  }
});

test('[A02] two tabs edit and save from the same version, then both reopen the explicit resolution', async ({ page, context }) => {
  const name = 'collision.txt';
  const app = await setup([[name, source]]);
  try {
    const tabB = await context.newPage();
    await enter(page, app.baseUrl, true);
    await enter(tabB, app.baseUrl, false);
    let a = await open(page, name);
    let b = await open(tabB, name);
    await expect(status(a)).toContainText('バージョン 1');
    await expect(status(b)).toContainText('バージョン 1');

    const fromA = source.replace('Second original', 'Second change from tab A');
    const fromB = source.replace('Second original', 'Second change from tab B');
    await editSource(page, a, fromA);
    await editSource(tabB, b, fromB);
    await save(a, 2);
    await expect(status(b)).toContainText('バージョン 2');
    await expect(lines(b)).toHaveText(fromB.split('\n'));

    await saveButton(b).click();
    const conflict = tabB.getByRole('alertdialog', { name: '編集の競合' });
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText('Second change from tab A');
    await expect(conflict).toContainText('Second change from tab B');
    expect(app.ctx.db.getArtifact(app.userId, app.ids[name])?.revision).toBe(2);
    expect((await app.read(name, 2)).toString()).toBe(fromA);

    await close(a);
    const overwrite = conflict.getByRole('button', { name: 'v2 へ明示上書き', exact: true });
    tabB.once('dialog', dialog => void dialog.dismiss());
    await overwrite.click();
    await expect(conflict).toBeVisible();
    expect(app.ctx.db.getArtifact(app.userId, app.ids[name])?.revision).toBe(2);
    tabB.once('dialog', dialog => void dialog.accept());
    await overwrite.click();
    await expect(conflict).toHaveCount(0);
    await expect(status(b)).toContainText('バージョン 3');
    await close(b);
    a = await open(page, name);
    b = await open(tabB, name);
    for (const workspace of [a, b]) {
      await expect(status(workspace)).toContainText('バージョン 3');
      await expect(workspace.locator('pre code')).toHaveText(fromB);
    }
    expect((await app.read(name, 2)).toString()).toBe(fromA);
    expect((await app.read(name, 3)).toString()).toBe(fromB);
  } finally {
    await app.cleanup();
  }
});

test('[A03] a second tab changes the selected content: require user reconfirmation before sending to agy', async ({ page, context }) => {
  const name = 'target.txt';
  const app = await setup([[name, source]]);
  try {
    const tabB = await context.newPage();
    await enter(page, app.baseUrl, true);
    await enter(tabB, app.baseUrl, false);
    const a = await open(page, name);
    const b = await open(tabB, name);
    await mode(a, '依頼').click();
    const pinLine = async (label: string) => {
      await lines(a).filter({ hasText: label }).click();
      await a.getByRole('button', { name: '選択行を対象にする', exact: true }).click();
      await expect(a.locator('.workspace-selection')).toContainText('2–2 行');
    };
    await pinLine('Second original');
    const instruction = 'Review the second line';
    await a.getByRole('textbox', { name: '変更内容' }).fill(instruction);
    await a.getByRole('button', { name: '依頼を追加', exact: true }).click();
    const request = a.locator('.workspace-request-item').filter({ hasText: instruction });
    await expect(request).toContainText('未送信');
    const [draft] = app.ctx.editRequestService.listRequests(app.userId, app.chatId);
    expect(draft).toMatchObject({ baseRevision: 1, selectedContentSnapshot: 'Second original', sentMessageId: null });

    const changed = source.replace('Second original', 'Second revised by other tab');
    await editSource(tabB, b, changed);
    await save(b, 2);
    await expect(status(a)).toContainText('バージョン 2');
    await expect(request).toContainText('再確認が必要');
    await expect(a.getByRole('button', { name: '編集依頼を一括送信' })).toHaveCount(0);
    expect(app.ctx.editRequestService.getRequest(app.userId, app.chatId, draft.id)?.sentMessageId).toBeNull();
    expect((await app.read(name, 2)).toString()).toBe(changed);

    await pinLine('Second revised by other tab');
    await request.getByRole('button', { name: '選択した対象で再確認' }).click();
    await expect(request).toContainText('未送信 · v2');
    await a.getByRole('button', { name: '編集依頼を一括送信' }).click();
    await expect(request).toContainText('送信済み · v2');
    expect(app.ctx.editRequestService.getRequest(app.userId, app.chatId, draft.id)).toMatchObject({
      baseRevision: 2, selectedContentSnapshot: 'Second revised by other tab', sentMessageId: expect.any(String),
    });
    expect(app.ctx.db.getArtifact(app.userId, app.ids[name])?.revision).toBe(2);
  } finally {
    await app.cleanup();
  }
});

test('project original and chat copy keep distinct versions through save, conflict, cancel, and save as', async ({ page, context }, testInfo) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  const name = 'shared-notes.md';
  const projectName = 'Workspace scope project';
  const copyName = 'shared-notes-alternate.md';
  const fromCopy = '# Saved in the chat copy';
  const fromOriginal = '# Saved directly to the original';
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    // Use the registration fixture’s password for this independent server.
    const { data: { project } } = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: projectName });
    const form = new FormData();
    form.append('files', new Blob(['# Original start'], { type: 'text/markdown' }), name);
    const uploaded = await client.request<{ project: { files: Array<{ artifactId: string }> } }>(
      'POST', '/api/projects/' + project.id + '/files', form);
    expect(uploaded.status).toBe(201);
    const originalId = uploaded.data.project.files[0].artifactId;
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title, projectId: project.id });
    app.ctx.db.createMessage({
      id: 'workspace-project-scope', chatId: chat.id, userId, role: 'assistant', contentText: 'Project workspace ready',
      status: 'completed',
    });
    if (testInfo.project.name === 'iphone-webkit') await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.header-bar')).toBeVisible();

    const b = await context.newPage();
    if (testInfo.project.name === 'iphone-webkit') await b.setViewportSize({ width: 430, height: 844 });
    await b.goto(app.baseUrl);
    const openOriginal = async (tab: Page) => {
      const showSidebar = async () => {
        if ((tab.viewportSize()?.width ?? 1280) < 700 && !(await tab.locator('.sidebar.open').isVisible())) {
          await tab.getByRole('button', { name: 'メニューを開く', exact: true }).click();
        }
      };
      await expect(tab.locator('.header-bar')).toBeVisible();
      await showSidebar();
      await tab.locator('.sidebar .chat-item').filter({ hasText: title }).locator('.chat-item-main').click();
      await expect(tab.getByText('Project workspace ready', { exact: true })).toBeVisible();
      if ((tab.viewportSize()?.width ?? 1280) < 700) await expect(tab.locator('.sidebar.open')).toHaveCount(0);
      await showSidebar();
      const row = tab.locator('.sidebar .project-row').filter({ hasText: projectName });
      await (await sidebarAction(tab, row, projectName, 'project-settings')).click();
      const projectSettings = tab.getByRole('dialog', { name: 'プロジェクト設定' });
      await projectSettings.getByRole('tab', { name: /資料/ }).click();
      await projectSettings.getByRole('button', { name, exact: true }).click();
      const workspace = tab.getByRole('dialog', { name, exact: true });
      await expect(workspace).toBeVisible();
      await expect(status(workspace)).toContainText('プロジェクト原本');
      await expect(status(workspace)).not.toContainText('原本の基準');
      return workspace;
    };

    const initial = await openOriginal(page);
    const createdCopy = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/working-copy'));
    await initial.getByRole('button', { name: '作業コピーで依頼', exact: true }).click();
    const copyResponse = await createdCopy;
    expect(copyResponse.status()).toBe(201);
    const { artifact: { id: copyId } } = await copyResponse.json() as { artifact: { id: string } };
    const copy = page.getByRole('dialog', { name, exact: true });
    await expect(status(copy)).toContainText('チャット内コピー');
    await expect(status(copy)).toContainText('原本の基準: v1');
    await editSource(page, copy, fromCopy);
    expect(await status(copy).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const more = copy.getByRole('button', { name: 'その他の操作' });
    await more.click();
    await expect(copy.getByText('保存済みの版のみ反映', { exact: true })).toBeVisible();
    await more.click();
    page.once('dialog', (dialog) => void dialog.dismiss());
    await copy.getByRole('button', { name: '破棄', exact: true }).click();
    await expect(status(copy)).toContainText('未保存の変更');
    expect(app.ctx.db.getArtifact(userId, originalId)?.revision).toBe(1);
    expect(app.ctx.db.getArtifact(userId, copyId)?.revision).toBe(1);
    await save(copy, 2);
    await expect(status(copy)).toContainText('原本の基準: v1');
    expect(app.ctx.db.getArtifact(userId, originalId)?.revision).toBe(1);

    const original = await openOriginal(b);
    await editSource(b, original, fromOriginal);
    expect(await status(original).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await save(original, 2);

    const reflect = async () => {
      await more.click();
      await copy.getByRole('button', { name: 'プロジェクト資料へ反映', exact: true }).click();
      const conflict = page.getByRole('alertdialog', { name: 'プロジェクト資料への反映競合' });
      await expect(conflict).toBeVisible();
      return conflict;
    };
    let conflict = await reflect();
    const confirm = conflict.getByRole('button', { name: '最新原本 (v2) を明示上書き', exact: true });
    await expect(confirm).toBeEnabled();
    page.once('dialog', (dialog) => void dialog.dismiss());
    await confirm.click();
    await expect(conflict).toBeVisible();
    expect(app.ctx.db.getArtifact(userId, originalId)?.revision).toBe(2);

    await conflict.getByLabel('保存先ファイル名').fill(copyName);
    await conflict.getByRole('button', { name: '別名で新規保存', exact: true }).click();
    await expect(conflict).toHaveCount(0);
    await expect(copy.getByText(new RegExp(copyName.replace('.', '\\.')))).toBeVisible();
    expect(app.ctx.db.getArtifact(userId, originalId)?.revision).toBe(2);
    expect(app.ctx.db.getArtifact(userId, copyId)?.revision).toBe(2);
    const alternate = app.ctx.db.listProjectFiles(userId, project.id).find((file) => file.filename === copyName);
    expect(alternate?.artifactId).toBeTruthy();
    expect(await client.request<string>('GET', '/api/files/' + alternate!.artifactId + '/content'))
      .toMatchObject({ status: 200, data: fromCopy });
    expect(await client.request<string>('GET', '/api/files/' + originalId + '/content'))
      .toMatchObject({ status: 200, data: fromOriginal });

    conflict = await reflect();
    page.once('dialog', (dialog) => void dialog.accept());
    await conflict.getByRole('button', { name: '最新原本 (v2) を明示上書き', exact: true }).click();
    await expect(conflict).toHaveCount(0);
    await expect(status(original)).toContainText('バージョン 3');
    await expect(status(copy)).toContainText('原本の基準: v3');
    const originalBytes = await client.request<string>('GET', '/api/files/' + originalId + '/content');
    expect(originalBytes).toMatchObject({ status: 200, data: fromCopy });
  } finally {
    await app.cleanup();
  }
});
