import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const draft = 'Keep this draft while I work in another chat.';
const fileName = 'update-notes.txt';
const first = 'Update Draft A';
const second = 'Update Draft B';
const projectName = 'Update project';
const chunk = /\/assets\/ArtifactWorkspace-[^/]+\.js(?:\?.*)?$/;

function chatLink(page: Page) {
  return page.locator('.workspace-file-link').filter({ hasText: fileName });
}

async function revealSidebar(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 700 && !await page.locator('.sidebar.open').isVisible()) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  }
}

async function selectChat(page: Page, title: string) {
  await revealSidebar(page);
  await page.locator('.sidebar .chat-item').filter({ hasText: title }).click();
}

const composer = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });

const announceUpdate = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event('agy:app-update-detected')));

async function assertStillWaiting(page: Page) {
  await expect(page.locator('.update-banner')).toContainText('自動更新を待機');
  await page.clock.runFor(1_250);
  expect(await page.evaluate(() => sessionStorage.getItem('agy_last_sw_reload_ts'))).toBeNull();
  await expect(page.locator('.update-banner')).toContainText('自動更新を待機');
}

async function enter(page: Page) {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'update-actor';
    const { client, userId } = await registerAndSeedAgy(server, username, 'user:update');
    const createChat = async (title: string, includeFile = false) => {
      const response = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(response.status).toBe(201);
      const chatId = response.data.chat.id;
      const file = includeFile ? (await server.ctx.artifactService.createArtifact({
        userId, chatId, scopeKind: 'chat', relPath: fileName, content: Buffer.from('Before update'),
        actorKind: 'ai',
      })).artifact : null;
      const now = Date.now();
      server.ctx.db.createMessage({
        id: 'update-fixture-' + chatId, chatId, userId, clientMessageId: null, role: 'assistant',
        contentText: file ? '[' + fileName + '](' + fileName + ')' : 'Keep the chat open',
        thoughtsText: '', toolCalls: [], attachments: [], artifactIds: file ? [file.id] : [],
        status: 'completed', runId: null, errorMessage: null, createdAt: now, updatedAt: now,
      });
      return { chatId, file };
    };
    const a = await createChat(first);
    const b = await createChat(second, true);
    const project = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: projectName });
    expect(project.status).toBe(201);
    await page.goto(server.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    return { ...server, client, userId, a, b, projectId: project.data.project.id };
  } catch (error) {
    await server.cleanup();
    throw error;
  }
}

test('[U02] a retired viewer chunk contains its error, keeps an off-chat draft, and permits safe recovery after the draft is cleared', async ({ page }) => {
  const app = await enter(page);
  try {
    await selectChat(page, first);
    await composer(page).fill(draft);
    await page.locator('.composer-box input[type=file]').setInputFiles({
      name: 'draft-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep the staged attachment.'),
    });
    const removeAttachment = page.getByRole('button', { name: 'draft-note.txt を添付から除外', exact: true });
    await expect(removeAttachment).toBeVisible();
    await selectChat(page, second);
    await expect(composer(page)).toHaveValue('');
    await expect(chatLink(page)).toBeVisible();
    await page.clock.install();
    await announceUpdate(page);
    await assertStillWaiting(page);

    const missing = page.waitForResponse((response) => chunk.test(response.url()));
    await page.route(chunk, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' }));
    await chatLink(page).click();
    expect((await missing).status()).toBe(404);
    const warning = page.getByRole('dialog', { name: 'ビューアを開けませんでした', exact: true });
    await expect(warning).toContainText('チャットはそのまま使えます');
    const confirmation = page.waitForEvent('dialog').then(async (dialog) => {
      const message = dialog.message();
      await dialog.dismiss();
      expect(message).toContain('未保存の下書き');
    });
    await Promise.all([confirmation, warning.getByRole('button', { name: '今すぐ更新', exact: true }).click()]);
    await expect(warning).toBeVisible();
    await warning.getByRole('button', { name: '閉じる', exact: true }).click();

    await selectChat(page, first);
    await expect(composer(page)).toHaveValue(draft);
    await expect(removeAttachment).toBeVisible();
    await composer(page).fill('');
    await assertStillWaiting(page);
    await page.unroute(chunk);
    const reloaded = page.waitForEvent('request', (r) => r.resourceType() === 'document' && r.isNavigationRequest());
    await removeAttachment.click();
    await expect(page.locator('.update-banner')).toContainText('自動的に最新画面へ更新');
    await page.clock.runFor(1_250);
    await reloaded;
    await expect(page.locator('.header-bar')).toBeVisible();
    await selectChat(page, second);
    await chatLink(page).click();
    await expect(page.getByRole('dialog', { name: fileName, exact: true })).toContainText('Before update');
  } finally {
    await app.cleanup();
  }
});

test('[U02] a dirty project editor is kept open until the actor saves, before automatic update', async ({ page }) => {
  const app = await enter(page);
  try {
    await revealSidebar(page);
    const row = page.locator('.project-row').filter({ hasText: projectName });
    await (await sidebarAction(page, row, projectName, 'project-settings')).click();
    const project = page.getByRole('dialog', { name: 'プロジェクト設定', exact: true });
    const label = project.getByLabel('プロジェクト名');
    await label.fill('Saved project after update');
    await page.clock.install();
    await announceUpdate(page);
    await assertStillWaiting(page);
    await expect(label).toHaveValue('Saved project after update');
    const reloaded = page.waitForEvent('request', (r) => r.resourceType() === 'document' && r.isNavigationRequest());
    await project.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.locator('.update-banner')).toContainText('自動的に最新画面へ更新');
    await page.clock.runFor(1_250);
    await reloaded;
    const persisted = await app.client.request<{ project: { name: string } }>('GET', '/api/projects/' + app.projectId);
    expect(persisted.data.project.name).toBe('Saved project after update');
  } finally {
    await app.cleanup();
  }
});

test('[U02] a dirty Workspace is kept open while an update waits and saves the actual edited file', async ({ page }) => {
  const app = await enter(page);
  try {
    await selectChat(page, second);
    await chatLink(page).click();
    const viewer = page.getByRole('dialog', { name: fileName, exact: true });
    await viewer.getByRole('button', { name: '編集', exact: true }).click();
    const editor = viewer.getByRole('textbox', { name: 'ソース' });
    await expect(editor).toBeEditable();
    await editor.focus();
    await viewer.getByRole('button', { name: '全選択', exact: true }).click();
    await page.keyboard.insertText('Saved Workspace after update');
    await expect(viewer.locator('.workspace-status')).toContainText('未保存の変更');
    await page.clock.install();
    await announceUpdate(page);
    await assertStillWaiting(page);
    await expect(viewer.locator('.cm-line')).toHaveText('Saved Workspace after update');
    const reloaded = page.waitForEvent('request', (r) => r.resourceType() === 'document' && r.isNavigationRequest());
    await viewer.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.update-banner')).toContainText('自動的に最新画面へ更新');
    await page.clock.runFor(1_250);
    await reloaded;
    const persisted = await app.client.request<string>('GET', '/api/files/' + app.b.file!.id + '/content');
    expect(persisted.data).toBe('Saved Workspace after update');
  } finally {
    await app.cleanup();
  }
});

test('[U02] an unsaved pin instruction survives a pending update until the request is saved', async ({ page }) => {
  const app = await enter(page);
  try {
    await selectChat(page, second);
    await chatLink(page).click();
    const viewer = page.getByRole('dialog', { name: fileName, exact: true });
    await viewer.getByRole('button', { name: '依頼', exact: true }).click();
    await viewer.locator('.cm-line').filter({ hasText: 'Before update' }).click();
    await viewer.getByRole('button', { name: '選択行を対象にする', exact: true }).click();
    const instruction = 'Adjust the selected line after the release';
    const field = viewer.getByRole('textbox', { name: '変更内容', exact: true });
    await field.fill(instruction);
    await page.clock.install();
    await announceUpdate(page);
    await assertStillWaiting(page);
    await expect(field).toHaveValue(instruction);
    const reloaded = page.waitForEvent('request', (r) => r.resourceType() === 'document' && r.isNavigationRequest());
    await viewer.getByRole('button', { name: '依頼を追加', exact: true }).click();
    await expect(page.locator('.update-banner')).toContainText('自動的に最新画面へ更新');
    await page.clock.runFor(1_250);
    await reloaded;
    const stored = app.ctx.editRequestService.listRequests(app.userId, app.b.chatId);
    expect(stored).toEqual([expect.objectContaining({ instruction, status: 'draft', selectedContentSnapshot: 'Before update' })]);
  } finally {
    await app.cleanup();
  }
});

test('[U02] cancelling deletion keeps another chat draft protected, while acknowledged deletion releases that draft', async ({ page }) => {
  const app = await enter(page);
  try {
    await selectChat(page, first);
    await composer(page).fill(draft);
    await selectChat(page, second);
    await expect(composer(page)).toHaveValue('');
    await page.clock.install();
    await announceUpdate(page);
    await assertStillWaiting(page);
    await revealSidebar(page);
    const row = page.locator('.sidebar .chat-item').filter({ hasText: first });
    const remove = await sidebarAction(page, row, first, 'delete');
    const reject = page.waitForEvent('dialog').then((dialog) => dialog.dismiss());
    await Promise.all([reject, remove.click()]);
    await expect(row).toBeVisible();
    await assertStillWaiting(page);
    expect(app.ctx.db.getChat(app.userId, app.a.chatId)).not.toBeNull();

    const reloaded = page.waitForEvent('request', (r) => r.resourceType() === 'document' && r.isNavigationRequest());
    await expect(remove).toBeVisible();
    const accept = page.waitForEvent('dialog').then((dialog) => dialog.accept());
    await Promise.all([accept, remove.click()]);
    await expect(row).toHaveCount(0);
    await expect(page.locator('.update-banner')).toContainText('自動的に最新画面へ更新');
    await page.clock.runFor(1_250);
    await reloaded;
    await expect(page).toHaveURL(new RegExp('chatId=' + app.b.chatId));
    expect(app.ctx.db.getChat(app.userId, app.a.chatId)).toBeNull();
  } finally {
    await app.cleanup();
  }
});
