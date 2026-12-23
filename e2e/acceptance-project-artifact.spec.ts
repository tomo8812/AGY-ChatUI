import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'browser_project_owner';
const projectTitle = 'Project Reflection Acceptance';
const chatTitle = 'Planning Session';
const filename = 'project-notes.md';
const seededMessage = 'Ready to review the project plan.';

async function openOriginal(page: Page) {
  const mobile = (page.viewportSize()?.width ?? 1280) < 700;
  const showSidebar = async () => {
    if (mobile && !(await page.locator('.sidebar.open').isVisible())) {
      await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    }
  };
  await showSidebar();
  await page.locator('.sidebar .chat-item').filter({ hasText: chatTitle }).locator('.chat-item-main').click();
  await expect(page.getByText(seededMessage, { exact: true })).toBeVisible();
  if (mobile) await expect(page.locator('.sidebar.open')).toHaveCount(0);
  await showSidebar();
  const projectRow = page.locator('.sidebar .project-row').filter({ hasText: projectTitle });
  await (await sidebarAction(page, projectRow, projectTitle, 'project-settings')).click();
  const project = page.getByRole('dialog', { name: 'プロジェクト設定' });
  await expect(project.getByRole('tab', { name: /資料/ })).toBeVisible();
  await project.getByRole('tab', { name: /資料/ }).click();
  await project.getByRole('button', { name: filename, exact: true }).click();
  const workspace = page.getByRole('dialog', { name: filename, exact: true });
  await expect(workspace).toBeVisible();
  return workspace;
}

test('[A04] two tabs and agy edit a copy and reconcile the project original through the Workspace', async ({ page, context }) => {
  const srv = await createTestServer({ installDocRuntime: '0' });
  let mcp: Client | undefined;
  let revoke: (() => void) | undefined;
  let anotherTab: Page | undefined;
  try {
    const { client, userId } = await registerAndSeedAgy(srv, username, 'user:projectowner');
    const { data: { project } } = await client.request<{ project: { id: string } }>(
      'POST', '/api/projects', { name: projectTitle },
    );
    const files = new FormData();
    files.append('files', new Blob(['# Original v1'], { type: 'text/markdown' }), filename);
    const uploaded = await client.request<{ project: { files: Array<{ artifactId: string }> } }>(
      'POST', '/api/projects/' + project.id + '/files', files,
    );
    expect(uploaded.status).toBe(201);
    const [{ artifactId: originalId }] = uploaded.data.project.files;
    const { data: { chat } } = await client.request<{ chat: { id: string } }>(
      'POST', '/api/chats', { title: chatTitle, projectId: project.id },
    );

    // Empty chats are intentionally absent from the sidebar history.
    const now = Date.now();
    srv.ctx.db.createMessage({
      id: 'project-reflection-fixture', chatId: chat.id, userId, clientMessageId: null,
      role: 'assistant', contentText: seededMessage, thoughtsText: '',
      toolCalls: [], attachments: [], artifactIds: [], status: 'completed', runId: null,
      errorMessage: null, createdAt: now, updatedAt: now,
    });

    await page.goto(srv.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    anotherTab = await context.newPage();
    await anotherTab.goto(srv.baseUrl);
    await expect(anotherTab.locator('.header-bar')).toBeVisible();

    const originalA = await openOriginal(page);
    const [response] = await Promise.all([
      page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/working-copy')),
      originalA.getByRole('button', { name: '作業コピーで依頼', exact: true }).click(),
    ]);
    expect(response.status()).toBe(201);
    const { artifact: copy } = await response.json() as { artifact: { id: string; sourceArtifactId: string } };
    expect(copy.sourceArtifactId).toBe(originalId);
    const copyWorkspace = page.getByRole('dialog', { name: filename, exact: true });
    await expect(copyWorkspace.getByRole('button', { name: '作業コピーで依頼', exact: true })).toHaveCount(0);

    const binding = await srv.ctx.mcpService.bindBuiltinArtifactServer({ userId, chatId: chat.id });
    if (!binding) throw new Error('Expected the built-in MCP binding');
    revoke = binding.revoke;
    mcp = new Client({ name: 'acceptance-agy', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(binding.server.url), {
      requestInit: { headers: Object.fromEntries(binding.server.headers.map(h => [h.name, h.value])) },
    }));
    const agyText = '# Edited by agy in the working copy';
    const result = await mcp.callTool({ name: 'artifact_edit', arguments: {
      artifactId: copy.id,
      expectedRevision: 1,
      idempotencyKey: 'agy-edits-copy',
      operation: { op: 'replace_source', content: agyText },
    } });
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    await expect(copyWorkspace.locator('.workspace-status')).toContainText('バージョン 2');

    const originalB = await openOriginal(anotherTab);
    await expect(originalB.locator('.workspace-status')).toContainText('バージョン 1');
    await originalB.getByRole('button', { name: '編集', exact: true }).click();
    const editor = originalB.getByRole('textbox', { name: 'ソース' });
    await expect(editor).toBeEditable();
    await editor.focus();
    await originalB.getByRole('button', { name: '全選択', exact: true }).click();
    const ownerText = '# Original edited by tab B';
    await anotherTab.keyboard.insertText(ownerText);
    await originalB.getByRole('button', { name: '保存', exact: true }).click();
    await expect(originalB.locator('.workspace-status')).toContainText('バージョン 2');

    await copyWorkspace.getByRole('button', { name: 'その他の操作' }).click();
    await copyWorkspace.getByRole('button', { name: 'プロジェクト資料へ反映', exact: true }).click();
    const conflict = page.getByRole('alertdialog', { name: 'プロジェクト資料への反映競合' });
    await expect(conflict).toBeVisible();
    const approve = conflict.getByRole('button', { name: '最新原本 (v2) を明示上書き' });
    await expect(approve).toBeEnabled();
    const beforeConfirmation = await page.request.get(srv.baseUrl + '/api/files/' + originalId + '/content');
    expect(beforeConfirmation.status()).toBe(200);
    expect(await beforeConfirmation.text()).toBe(ownerText);

    page.once('dialog', (dialog) => void dialog.accept());
    await approve.click();
    await expect(conflict).toHaveCount(0);
    await expect(originalB.locator('.workspace-status')).toContainText('バージョン 3');
    const reopened = await anotherTab.request.get(srv.baseUrl + '/api/files/' + originalId + '/content');
    expect(reopened.status()).toBe(200);
    expect(await reopened.text()).toBe(agyText);
    const prior = await anotherTab.request.get(srv.baseUrl + '/api/files/' + originalId + '/revisions/2/content');
    expect(prior.status()).toBe(200);
    expect(await prior.text()).toBe(ownerText);
  } finally {
    try {
      await mcp?.close();
    } finally {
      revoke?.();
      await anotherTab?.close();
      await srv.cleanup();
    }
  }
});
