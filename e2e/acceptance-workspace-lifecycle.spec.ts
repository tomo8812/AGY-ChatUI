import {openViewerHistory,closeViewerHistory,assertCurrentViewerRevision} from './helpers/viewerMetadata.js';
import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'workspace_lifecycle';
type ProjectFile = { id: string; filename: string; artifactId: string };

const scenario = test.extend<{ app: Awaited<ReturnType<typeof createTestServer>> & Awaited<ReturnType<typeof registerAndSeedAgy>> }>({
  app: async ({ page }, use) => {
    const app = await createTestServer({ installDocRuntime: 'off' });
    try {
      const account = await registerAndSeedAgy(app, username, 'user:workspace-lifecycle');
      await page.goto(app.baseUrl);
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(page.locator('.header-bar')).toBeVisible();
      await expect(page.locator('.sync-badge.warn')).toHaveCount(0);
      await use({ ...app, ...account });
    } finally {
      await app.cleanup();
    }
  },
});

const projectRow = (page: Page, name: string) => page.locator('.project-row').filter({
  has: page.getByText(name, { exact: true }),
});
const projectDialog = (page: Page) => page.getByRole('dialog', { name: 'プロジェクト設定', exact: true });
const composer = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });

async function revealSidebar(page: Page) {
  const mobile = (page.viewportSize()?.width ?? 1280) < 700;
  if (mobile && !(await page.locator('.sidebar.open').isVisible())) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  }
}

async function hideSidebar(page: Page) {
  const overlay = page.locator('.sidebar-backdrop[data-open="true"]');
  if (await overlay.isVisible()) {
    // The exposed right edge of the backdrop sits outside the open drawer.
    const rect = await overlay.boundingBox();
    if (!rect) throw new Error('Mobile sidebar backdrop is not laid out');
    await overlay.click({ position: { x: rect.width - 2, y: rect.height / 2 } });
  }
}

async function createProject(page: Page, name: string) {
  await revealSidebar(page);
  await page.getByRole('button', { name: 'プロジェクトを作成', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新しいプロジェクト', exact: true });
  await expect(create.getByRole('button', { name: 'プロジェクトを作成', exact: true })).toBeDisabled();
  await create.getByLabel('プロジェクト名').fill(name);
  const [response] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects'),
    create.getByRole('button', { name: 'プロジェクトを作成', exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  await expect(create).toHaveCount(0);
  const { project } = await response.json() as { project: { id: string } };
  return project.id;
}

async function openProject(page: Page, name: string) {
  await revealSidebar(page);
  await (await sidebarAction(page, projectRow(page, name), name, 'project-settings')).click();
  const dialog = projectDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function decide(page: Page, action: () => Promise<unknown>, answer: 'accept' | 'dismiss') {
  const handled = page.waitForEvent('dialog', { timeout: 10_000 }).then(dialog => dialog[answer]());
  await Promise.all([handled, action()]);
}

async function download(page: Page, link: Locator, name: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(file.suggestedFilename()).toBe(name);
  const filePath = await file.path();
  if (!filePath) throw new Error(`Browser did not download ${name}`);
  return readFile(filePath);
}

scenario('[W01] create and rename a project; cancel edits and deletion; confirmed deletion retains its chat', async ({ page, app }) => {
  const oldName = 'Lifecycle project';
  const newName = 'Renamed lifecycle project';
  const prompt = 'Retain this project conversation';
  const id = await createProject(page, oldName);
  await hideSidebar(page);

  // Creating the project opens its composer. The first message creates a real chat.
  await expect(page.getByRole('heading', { name: oldName, exact: true })).toBeVisible();
  if ((page.viewportSize()?.width ?? 1280) < 700) {
    await expect(page.locator('.sidebar.open')).toHaveCount(0);
    await expect(page.locator('.sidebar-backdrop')).toHaveCount(0);
  }
  await composer(page).click();
  await composer(page).fill(prompt);
  await expect(composer(page)).toHaveValue(prompt);
  const [chatCreated] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/chats'),
    page.getByRole('button', { name: '送信', exact: true }).click(),
  ]);
  expect(chatCreated.status()).toBe(201);
  const { chat } = await chatCreated.json() as { chat: { id: string; projectId: string } };
  expect(chat.projectId).toBe(id);
  await expect(page.locator('.messages-rail').getByText(prompt, { exact: true })).toBeVisible();
  await expect.poll(() => app.ctx.db.listMessages(app.userId, chat.id).some(
    message => message.role === 'assistant' && message.status === 'completed',
  )).toBe(true);

  let dialog = await openProject(page, oldName);
  await dialog.getByLabel('プロジェクト名').fill('Unsaved title');
  const close = () => dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await decide(page, close, 'dismiss');
  await expect(dialog.getByLabel('プロジェクト名')).toHaveValue('Unsaved title');
  await decide(page, close, 'accept');
  await expect(dialog).toHaveCount(0);

  dialog = await openProject(page, oldName);
  await expect(dialog.getByLabel('プロジェクト名')).toHaveValue(oldName);
  const originalContext = app.ctx.db.getChat(app.userId, chat.id)!.projectContextVersion;
  await dialog.getByLabel('プロジェクト名').fill(newName);
  await dialog.getByLabel('共有カスタム指示（System Instructions）').fill('Keep existing references.');
  await dialog.getByRole('button', { name: '変更を保存', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('保存しました');
  await close();
  await expect(projectRow(page, newName)).toBeVisible();
  await expect(projectRow(page, oldName)).toHaveCount(0);
  await hideSidebar(page);
  const refreshChat = page.getByRole('button', { name: 'このチャットを最新化', exact: true });
  await expect(refreshChat).toBeVisible();
  const currentContext = () => app.ctx.db.getChat(app.userId, chat.id)?.projectContextVersion;
  const targetContext = app.ctx.db.getProject(app.userId, id)!.contextVersion;
  expect(currentContext()).toBe(originalContext);
  expect(targetContext).toBeGreaterThan(originalContext);

  const syncEndpoint = `/api/chats/${chat.id}/sync-project`;
  const intercepted = Promise.withResolvers<void>();
  const releaseRefresh = Promise.withResolvers<void>();
  // Hold the browser's request before transport: the old button label disappears
  // during the loading state, long before the server has committed anything.
  await page.route((url) => url.pathname === syncEndpoint, async (route) => {
    intercepted.resolve();
    await releaseRefresh.promise;
    await route.continue();
  }, { times: 1 });
  const refreshResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === syncEndpoint);
  const staleBanner = page.locator('.stale-banner');
  try {
    await refreshChat.click();
    await intercepted.promise;
    await expect(staleBanner.getByRole('button', { name: '更新中...', exact: true })).toBeDisabled();
    await expect(refreshChat).toHaveCount(0);
    expect(currentContext()).toBe(originalContext);
  } finally {
    releaseRefresh.resolve();
  }

  const refreshed = await refreshResponse;
  expect(refreshed.status()).toBe(200);
  expect(await refreshed.json()).toMatchObject({ chat: { id: chat.id, projectContextVersion: targetContext } });
  expect(currentContext()).toBe(targetContext);
  await expect(staleBanner).toHaveCount(0);
  await expect(page.locator('.messages-rail').getByText(prompt, { exact: true })).toBeVisible();

  dialog = await openProject(page, newName);
  const remove = () => dialog.getByRole('button', { name: 'プロジェクト削除', exact: true }).click();
  await decide(page, remove, 'dismiss');
  await expect(dialog).toBeVisible();
  expect(app.ctx.db.getChat(app.userId, chat.id)?.projectId).toBe(id);
  await decide(page, remove, 'accept');
  await expect(dialog).toHaveCount(0);
  await expect(projectRow(page, newName)).toHaveCount(0);

  // Reload, and rediscover the same chat through the product's history.
  await page.reload();
  await expect(page.locator('.header-bar')).toBeVisible();
  await revealSidebar(page);
  const historyItem = page.locator('.sidebar .chat-item-main').filter({ hasText: prompt });
  await expect(historyItem).toHaveCount(1);
  await historyItem.click();
  await expect(page.locator('.messages-rail').getByText(prompt, { exact: true })).toBeVisible();
  const loaded = await page.request.get(app.baseUrl + '/api/chats/' + chat.id);
  expect(loaded.status()).toBe(200);
  expect(await loaded.json()).toMatchObject({
    chat: { id: chat.id, projectId: null },
    messages: expect.arrayContaining([expect.objectContaining({ role: 'user', contentText: prompt })]),
  });
});

scenario('[W02] upload and download an unsupported shared file; cancel overwrite/delete before applying either', async ({ page, app }) => {
  const name = 'Uploads lifecycle project';
  const id = await createProject(page, name);
  const dialog = await openProject(page, name);
  await dialog.getByRole('tab', { name: /資料/ }).click();
  await expect(dialog.getByText('共有資料はまだありません')).toBeVisible();
  const filename = 'archive.bin';
  const sibling = 'retain.txt';
  const original = Buffer.from([0, 83, 0xff, 1]);
  const changed = Buffer.from([0, 21, 83, 255, 8, 2]);
  const kept = Buffer.from('Keep this sibling unchanged.\n');
  async function upload(entries: Array<[string, string, Buffer]>) {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      dialog.getByRole('button', { name: '資料を追加', exact: true }).click(),
    ]);
    await chooser.setFiles(entries.map(([name, mimeType, buffer]) => ({ name, mimeType, buffer })));
  }
  const [uploaded] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/projects/${id}/files`),
    upload([[filename, 'application/octet-stream', original], [sibling, 'text/plain', kept]]),
  ]);
  expect(uploaded.status()).toBe(201);
  const { project } = await uploaded.json() as { project: { files: ProjectFile[] } };
  const artifact = project.files.find(file => file.filename === filename)!;
  expect(artifact.artifactId).toBeTruthy();
  const fileLink = (label: string) => dialog.getByRole('link', { name: `「${label}」をダウンロード`, exact: true });

  // Unsupported files have the real Workspace entry/download but no edit or pin mode.
  await dialog.getByRole('button', { name: filename, exact: true }).click();
  const workspace = page.getByRole('dialog', { name: filename, exact: true });
  await expect(workspace).toBeVisible();
  await expect(workspace.getByRole('button', { name: '編集', exact: true })).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: '位置指定', exact: true })).toHaveCount(0);
  const workspaceDownload = workspace.getByRole('link', { name: 'ダウンロード', exact: true });
  await expect(workspaceDownload).toHaveCount(1);
  const headerDownload = workspace.locator('.workspace-header').getByRole('link', { name: 'ダウンロード', exact: true });
  await expect(headerDownload).toBeVisible();
  expect(await download(page, headerDownload, filename)).toEqual(original);
  await workspace.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(dialog).toBeVisible();

  const replace = () => upload([[filename, 'application/octet-stream', changed]]);
  await decide(page, replace, 'dismiss');
  expect(await download(page, fileLink(filename), filename)).toEqual(original);
  expect(app.ctx.db.getArtifact(app.userId, artifact.artifactId)?.revision).toBe(1);
  const done = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/projects/${id}/files`);
  await decide(page, replace, 'accept');
  expect((await done).status()).toBe(201);
  await expect(dialog.getByRole('status')).toContainText('上書きしました');
  expect(await download(page, fileLink(filename), filename)).toEqual(changed);
  expect(app.ctx.db.getArtifact(app.userId, artifact.artifactId)?.revision).toBe(2);
  const firstRevision = await app.ctx.artifactService.getRevisionContentBlob(app.userId, artifact.artifactId, 1);
  expect(await readFile(firstRevision.blobPath)).toEqual(original);

  const remove = () => dialog.getByRole('button', { name: `「${filename}」を削除`, exact: true }).click();
  await decide(page, remove, 'dismiss');
  await expect(fileLink(filename)).toBeVisible();
  const removed = page.waitForResponse(res => res.request().method() === 'DELETE' && new URL(res.url()).pathname === `/api/projects/${id}/files/${artifact.id}`);
  await decide(page, remove, 'accept');
  expect((await removed).status()).toBe(200);
  await expect(fileLink(filename)).toHaveCount(0);
  expect(await download(page, fileLink(sibling), sibling)).toEqual(kept);
  const gone = await page.request.get(app.baseUrl + `/api/projects/${id}/files/${artifact.id}/content`);
  expect(gone.status()).toBe(404);
});

scenario('[W03] inspect revision history, cancel then explicitly restore an old version', async ({ page, app }) => {
  const name = 'working-file.txt';
  const source = 'Original heading\nKeep this paragraph.';
  const edited = 'Owner revised heading\nKeep this paragraph.';
  const chatRes = await app.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Revision lifecycle' });
  expect(chatRes.status).toBe(201);
  const { chat } = chatRes.data;
  const { artifact } = await app.ctx.artifactService.createArtifact({
    userId: app.userId, chatId: chat.id, scopeKind: 'chat', relPath: name, content: Buffer.from(source), actorKind: 'ai',
  });
  const now = Date.now();
  app.ctx.db.createMessage({
    id: 'history-lifecycle-start', chatId: chat.id, userId: app.userId, clientMessageId: null, role: 'assistant',
    contentText: `[${name}](${name})`, thoughtsText: '', toolCalls: [], attachments: [], artifactIds: [artifact.id],
    status: 'completed', runId: null, errorMessage: null, createdAt: now, updatedAt: now,
  });
  const url = app.baseUrl + '/?chatId=' + chat.id;
  await page.goto(url);
  await expect(page.locator('.header-bar')).toBeVisible();
  const fileLink = page.locator('.workspace-file-link').filter({ hasText: name });
  await fileLink.click();
  const workspace = page.getByRole('dialog', { name, exact: true });
  const saved = async (rev: number, value: string) => {
    const sheet=page.getByRole('dialog',{name:'バージョン履歴',exact:true});
    if(await sheet.isVisible())await expect(sheet.locator('[data-current="true"]')).toHaveAttribute('data-history-revision',String(rev));
    else await assertCurrentViewerRevision(workspace,rev);
    const response = await page.request.get(app.baseUrl + `/api/files/${artifact.id}/content`);
    expect(response.status()).toBe(200);
    expect(await response.text()).toBe(value);
  };
  await saved(1, source);

  const updated = await app.client.request('POST', '/api/files/' + artifact.id + '/edit', {
    expectedRevision: 1, operations: [{ op: 'replace_source', content: edited }],
  });
  expect(updated.status, JSON.stringify(updated.data)).toBe(200);
  await saved(2, edited);

  const history=await openViewerHistory(workspace);
  const version=(rev:number)=>history.getByRole('button',{name:'バージョン '+rev,exact:true});
  const first=version(1);
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await saved(2,edited);
  const action=(rev:number)=>history.getByRole('region',{name:'選択中のバージョン '+rev});
  await action(1).getByRole('button',{name:'プレビュー',exact:true}).click();
  await expect(action(1).locator('pre')).toContainText('Original heading');
  await version(2).click();
  await action(2).getByRole('button',{name:'差分',exact:true}).click();
  await expect(action(2).locator('pre')).toContainText('Owner revised heading');

  await first.click();
  const restore=()=>action(1).getByRole('button',{name:'復元',exact:true}).click();
  await decide(page,restore,'dismiss');
  await saved(2,edited);
  await decide(page,restore,'accept');
  await saved(3,source);
  await expect(version(3)).toHaveAttribute('aria-pressed','true');
  await expect(version(1)).toBeVisible();
  await expect(version(2)).toBeVisible();
  await closeViewerHistory(history);

  await page.goto(url);
  await fileLink.click();
  await saved(3, source);
  await expect(workspace.locator('.workspace-source-text')).toContainText('Original heading');
  const retained = await page.request.get(app.baseUrl + `/api/files/${artifact.id}/revisions/2/content`);
  expect(retained.status()).toBe(200);
  expect(await retained.text()).toBe(edited);
});

scenario('[W04] two tabs cannot refresh an approval-pending chat; retry succeeds and a delayed duplicate leaves the next turn alone', async ({ page, context, app }) => {
  const projectName = 'Approval refresh race';
  const projectId = await createProject(page, projectName);
  await hideSidebar(page);
  const send = async (tab: Page, input: string) => {
    await tab.bringToFront();
    await composer(tab).fill(input);
    await tab.getByRole('button', { name: '送信', exact: true }).click();
  };
  const created = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/chats');
  await send(page, 'Keep this work [PERMISSION]');
  const { chat } = await (await created).json() as { chat: { id: string } };
  const readChat = () => app.ctx.db.getChat(app.userId, chat.id)!;
  const pending = (tab: Page) => tab.getByRole('region', { name: 'ツール実行の承認待ち' });
  await expect(pending(page)).toBeVisible();
  const b = await context.newPage();
  await b.goto(new URL('/?chatId=' + chat.id, app.baseUrl).href);
  await expect(pending(b)).toBeVisible();

  const dialog = await openProject(b, projectName);
  await dialog.getByLabel('共有カスタム指示（System Instructions）').fill('Project update while a native tool waits.');
  await dialog.getByRole('button', { name: '変更を保存', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('保存しました');
  const sharedName = 'refresh-proof.txt';
  const sharedBytes = Buffer.from('Visible only after a successful explicit refresh.\n');
  await dialog.getByRole('tab', { name: /資料/ }).click();
  const uploadResult = b.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/projects/${projectId}/files`);
  const [chooser] = await Promise.all([
    b.waitForEvent('filechooser'),
    dialog.getByRole('button', { name: '資料を追加', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: sharedName, mimeType: 'text/plain', buffer: sharedBytes });
  expect((await uploadResult).status()).toBe(201);
  const projectCopy = () => app.ctx.db.findArtifactByRelPath(app.userId, chat.id, '.project-context/' + sharedName);
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await hideSidebar(b);

  const refresh = (tab: Page) => tab.getByRole('button', { name: 'このチャットを最新化', exact: true });
  const endpoint = '**/api/chats/' + chat.id + '/sync-project';
  const refreshed = (tab: Page) => tab.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/chats/' + chat.id + '/sync-project');
  await expect(refresh(b)).toBeVisible();
  const before = readChat();
  expect(before.acpSessionId).toBeTruthy();
  expect(before.projectContextVersion).toBeLessThan(app.ctx.db.getProject(app.userId, projectId)!.contextVersion);
  const denied = refreshed(b);
  await refresh(b).click();
  expect((await denied).status()).toBe(409);
  await expect(b.locator('.stale-banner').getByRole('alert')).toContainText('処理が終わってから再試行');
  expect(readChat()).toMatchObject({ acpSessionId: before.acpSessionId, projectContextVersion: before.projectContextVersion });
  expect(projectCopy()).toBeFalsy();
  await expect(pending(page)).toBeVisible();
  await expect(pending(b)).toBeVisible();

  // Click on B now, but deliver its identical request after A has applied the
  // version and started another approval-pending native turn.
  let entered!: () => void;
  const intercepted = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await b.route(endpoint, async route => {
    entered();
    await delayed;
    await route.continue();
  });
  try {
    const duplicate = refreshed(b);
    await refresh(b).click();
    await intercepted;
    await page.bringToFront();
    await pending(page).getByRole('button', { name: '今回のみ許可', exact: true }).click();
    await expect.poll(() => app.ctx.db.findArtifactByRelPath(app.userId, chat.id, 'created-by-tool.md')).toBeTruthy();
    await expect.poll(() => app.ctx.db.getActiveRunForChat(app.userId, chat.id)).toBeNull();
    await expect.poll(() => app.ctx.acp.hasChatWorkerActivity(app.userId, chat.id)).toBe(false);
    await expect(pending(page)).toHaveCount(0);

    const applied = refreshed(page);
    await refresh(page).click();
    expect((await applied).status()).toBe(200);
    await expect(refresh(page)).toHaveCount(0);
    expect(readChat().projectContextVersion).toBe(app.ctx.db.getProject(app.userId, projectId)!.contextVersion);
    const synced = projectCopy();
    expect(synced).toBeTruthy();
    const copied = await app.ctx.artifactService.getRevisionContentBlob(app.userId, synced!.id, 1);
    expect(await readFile(copied.blobPath)).toEqual(sharedBytes);

    await send(page, 'Do not interrupt the next approval [PERMISSION]');
    await expect(pending(page)).toBeVisible();
    const during = readChat().acpSessionId;
    expect(during).toBeTruthy();
    expect(during).not.toBe(before.acpSessionId);
    release();
    const duplicateResponse = await duplicate;
    expect(duplicateResponse.status()).toBe(200);
    expect(await duplicateResponse.json()).toMatchObject({ chat: { acpSessionId: during }, syncedPaths: [] });
    expect(readChat().acpSessionId).toBe(during);
    await expect(pending(page)).toBeVisible();
    await pending(page).getByRole('button', { name: '今回のみ許可', exact: true }).click();
    await expect.poll(() => app.ctx.db.listMessages(app.userId, chat.id)
      .filter(message => message.role === 'assistant').map(message => message.status)).toEqual(['completed', 'completed']);
  } finally {
    release();
  }
});
