import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ArtifactLibraryResponse } from '../shared/artifact-library.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

function waitForLibrary(page: Page, params: { scope: string; search?: string; cursor?: string }) {
  return page.waitForResponse(response => {
    const { pathname, searchParams } = new URL(response.url());
    return pathname === '/api/files' && response.request().method() === 'GET' &&
      searchParams.get('scope') === params.scope && (searchParams.get('search') ?? '') === (params.search ?? '') &&
      searchParams.get('cursor') === (params.cursor ?? null);
  });
}

test('the artifact library pages owned metadata, filters saved files, and opens the existing workspace', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_artifact_library';
    const owner = await registerAndSeedAgy(app, username, 'user:artifact-library-owner');
    const outsider = await registerAndSeedAgy(app, 'qa_library_other', 'user:artifact-library-other');
    const createChat = async (client: typeof owner.client, title: string) => {
      const result = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(result.status).toBe(201);
      return result.data.chat.id;
    };
    const chatId = await createChat(owner.client, 'ライブラリの会話');
    const draftId = await createChat(owner.client, 'メッセージのない下書き');
    const foreignId = await createChat(outsider.client, '別の利用者の会話');
    for (const [id, account] of [[chatId, owner], [foreignId, outsider]] as const) {
      app.ctx.db.createMessage({ id: 'catalogue-message-' + id, userId: account.userId, chatId: id,
        role: 'user', status: 'completed', contentText: '成果物の作成を依頼します。' });
    }
    const newProject = await owner.client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'ライブラリの資料' });
    expect(newProject.status).toBe(201);
    const chatFile = '検証_日本語.md';
    const projectFile = '検証_日本語_資料.md';
    const draftFile = '未送信添付.md';
    const foreignOnly = '別アカウント専用.md';
    const chatContent = '会話成果物の本文センチネル';
    const projectContent = 'プロジェクト資料の本文センチネル';
    const foreignContent = '他人の本文センチネル';
    const seedChatFile = async (id: string, userId: string, name: string, body: string,
      source: 'generated' | 'attachment' = 'generated') => (await app.ctx.artifactService.createArtifact({
      userId, chatId: id, scopeKind: 'chat', relPath: name, source, content: Buffer.from('# ' + body),
      actorKind: source === 'attachment' ? 'user' : 'ai',
    })).artifact.id;
    const chatArtifact = await seedChatFile(chatId, owner.userId, chatFile, chatContent);
    const { artifact: projectArtifact } = await app.ctx.artifactService.createArtifact({
      userId: owner.userId, projectId: newProject.data.project.id, scopeKind: 'project',
      relPath: projectFile, content: Buffer.from('# ' + projectContent), source: 'project_upload', actorKind: 'user',
    });
    const complement: string[] = [];
    for (let n = 1; n <= 29; n++) {
      complement.push(await seedChatFile(chatId, owner.userId, `過去資料-${n}.md`, 'ページングの成果物'));
    }
    const hidden = [
      await seedChatFile(chatId, owner.userId, draftFile, '履歴にある会話へ未送信', 'attachment'),
      await seedChatFile(draftId, owner.userId, '下書きだけ.md', '下書きにしかない添付', 'attachment'),
      await seedChatFile(foreignId, outsider.userId, chatFile, foreignContent),
      await seedChatFile(foreignId, outsider.userId, foreignOnly, foreignContent),
    ];

    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
    await expect(page.locator('.header-connection-state')).toHaveCount(0);
    // Startup may already have an idle native session. Observe new operations
    // during the library flow rather than asserting a worker does not exist.
    const acpCalls: string[] = [];
    const ensureSession = app.ctx.acp.ensureSessionOptions.bind(app.ctx.acp);
    app.ctx.acp.ensureSessionOptions = (...args) => {
      acpCalls.push('ensureSessionOptions');
      return ensureSession(...args);
    };
    const executeTurn = app.ctx.acp.executeTurn.bind(app.ctx.acp);
    app.ctx.acp.executeTurn = (...args) => {
      acpCalls.push('executeTurn');
      return executeTurn(...args);
    };
    const fileRequests: Array<{ method: string; path: string }> = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/files' || path.startsWith('/api/files/')) fileRequests.push({ method: request.method(), path });
    });

    if (hasTouch) {
      await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
      await page.locator('#main-sidebar').getByRole('button', { name: '機能を探す', exact: true }).tap();
    }
    const press = (target: Locator) => hasTouch ? target.tap() : target.click();
    const open = page.locator('#main-sidebar').getByRole('button', { name: '成果物ライブラリ', exact: true });
    const [initial] = await Promise.all([waitForLibrary(page, { scope: 'all' }), press(open)]);
    expect(initial.ok()).toBe(true);
    expect(initial.headers()['cache-control']).toContain('no-store');
    expect(initial.headers().vary).toContain('Cookie');
    const first = await initial.json() as ArtifactLibraryResponse;
    expect(first.files).toHaveLength(30);
    expect(first.nextCursor).toEqual(expect.any(String));
    const library = page.getByRole('dialog', { name: '成果物ライブラリ', exact: true });
    const items = library.getByRole('listitem');
    await expect(items).toHaveCount(30);
    const [continued] = await Promise.all([
      waitForLibrary(page, { scope: 'all', cursor: first.nextCursor! }),
      press(library.getByRole('button', { name: 'さらに表示', exact: true })),
    ]);
    expect(continued.ok()).toBe(true);
    const next = await continued.json() as ArtifactLibraryResponse;
    expect(next.files).toHaveLength(1);
    expect(next.nextCursor).toBeNull();
    await expect(items).toHaveCount(31);
    await expect(library.getByRole('button', { name: 'さらに表示', exact: true })).toHaveCount(0);
    const complete = [...first.files, ...next.files];
    expect(complete.map(file => file.id).sort()).toEqual([chatArtifact, projectArtifact.id, ...complement].sort());
    for (const [index, row] of complete.entries()) {
      expect(Object.keys(row).sort()).toEqual(['filename', 'id', 'mimeType', 'previewKind', 'scopeKind', 'sizeBytes', 'updatedAt']);
      expect(hidden).not.toContain(row.id);
      const prior = complete[index - 1];
      if (prior) expect(prior.updatedAt > row.updatedAt || (prior.updatedAt === row.updatedAt && prior.id > row.id)).toBe(true);
    }
    await expect(library.getByText(draftFile, { exact: true })).toHaveCount(0);
    await expect(library.getByText(foreignOnly, { exact: true })).toHaveCount(0);
    await expect(library.getByText(chatContent, { exact: true })).toHaveCount(0);
    await expect(library.getByText(projectContent, { exact: true })).toHaveCount(0);

    const search = library.getByRole('searchbox', { name: '成果物を名前で検索', exact: true });
    const scopes = library.getByRole('group', { name: '成果物の範囲' });
    const searchTerm = '検証_日本語';
    await search.fill(searchTerm);
    const chatRow = library.getByRole('button', { name: chatFile + 'を開く', exact: true });
    const projectRow = library.getByRole('button', { name: projectFile + 'を開く', exact: true });
    await expect(items).toHaveCount(2);
    await expect(chatRow).toHaveCount(1);
    await expect(projectRow).toBeVisible();
    await page.screenshot({ path: info.outputPath('artifact-library.png'), animations: 'disabled' });
    await press(scopes.getByRole('button', { name: 'チャット', exact: true }));
    await expect(chatRow).toBeVisible();
    await expect(chatRow).toContainText('チャットの成果物');
    await expect(projectRow).toHaveCount(0);
    await press(scopes.getByRole('button', { name: 'プロジェクト', exact: true }));
    await expect(projectRow).toBeVisible();
    await expect(projectRow).toContainText('プロジェクトの資料');
    await expect(chatRow).toHaveCount(0);
    expect(fileRequests.length).toBeGreaterThanOrEqual(5);
    expect(fileRequests.every(request => request.method === 'GET' && request.path === '/api/files')).toBe(true);
    expect(acpCalls).toEqual([]);
    expect(app.ctx.db.getActiveRunForChat(owner.userId, chatId)).toBeNull();

    await press(projectRow);
    await expect(library).toBeHidden();
    const workspace = page.getByRole('dialog', { name: projectFile, exact: true });
    await expect(workspace.locator('.workspace-source-preview')).toContainText(projectContent);
    await expect(workspace).not.toContainText(foreignContent);
    expect(fileRequests).toContainEqual({ method: 'GET', path: '/api/files/' + projectArtifact.id });
    expect(fileRequests.some(request => request.path === '/api/files/' + chatArtifact)).toBe(false);
    expect(acpCalls).toEqual([]);
    expect(app.ctx.db.getActiveRunForChat(owner.userId, chatId)).toBeNull();
  } finally {
    await app.cleanup();
  }
});
