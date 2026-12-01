import { expect, test, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import type { RichDocumentV1 } from '../shared/rich-schema.js';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';

function buildMinimalPng(): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  };
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.from([0, 40, 120, 220, 40, 120, 220, 0, 40, 120, 220, 40, 120, 220]);
  let a = 1;
  let s2 = 0;
  for (const byte of raw) {
    a = (a + byte) % 65521;
    s2 = (s2 + a) % 65521;
  }
  const adler = Buffer.alloc(4);
  adler.writeUInt32BE(((s2 << 16) | a) >>> 0, 0);
  const lenLe = Buffer.alloc(4);
  lenLe.writeUInt16LE(raw.length, 0);
  lenLe.writeUInt16LE(raw.length ^ 0xffff, 2);
  const zlib = Buffer.concat([Buffer.from([0x78, 0x01, 0x01]), lenLe, raw, adler]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib), chunk('IEND', Buffer.alloc(0))]);
}

async function loginBrowser(page: Page, baseUrl: string, username: string, password: string) {
  await page.goto(baseUrl);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill(password);
  await page.getByRole('button', { name: 'ログイン' }).click();
  await page.locator('.header-bar').waitFor({ state: 'visible', timeout: 15_000 });
}

test('PR3B: 4 launch paths, remaining formats, agy-rich:// rules, and realtime 8-state preservation', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');
  test.setTimeout(120_000);

  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const client = new TestApiClient(server.baseUrl);
    const {
      data: { user },
    } = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username: 'pr3b_ui',
      displayName: 'PR3B UI',
      password: 'password123',
    });
    const userId = user.id;
    seedAuthenticatedMockProfile(server.ctx, userId);

    // Project + shared file (Launch Path #4)
    const {
      data: { project },
    } = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'Shared Docs' });
    await server.ctx.artifactService.createArtifact({
      userId,
      projectId: project.id,
      scopeKind: 'project',
      relPath: 'project-guide.md',
      content: Buffer.from('# Project Guide\nOriginal content.\n'),
      actorKind: 'user',
    });

    // Other chat for SEC-09 cross-chat rich block rejection test
    const {
      data: { chat: otherChat },
    } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Other Chat' });

    const {
      data: { chat },
    } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {
      title: 'PR3B Verification',
      projectId: project.id,
    });

    // Create chat artifacts across remaining formats
    const { artifact: imgArt } = await server.ctx.artifactService.createArtifact({
      userId, chatId: chat.id, scopeKind: 'chat', relPath: 'chart.png', content: buildMinimalPng(), actorKind: 'ai',
    });
    const { artifact: svgArt } = await server.ctx.artifactService.createArtifact({
      userId, chatId: chat.id, scopeKind: 'chat', relPath: 'box.svg',
      content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect x="10" y="10" width="100" height="60" fill="#3b82f6"/></svg>'),
      actorKind: 'ai',
    });
    const { artifact: htmlArt } = await server.ctx.artifactService.createArtifact({
      userId, chatId: chat.id, scopeKind: 'chat', relPath: 'demo.html',
      content: Buffer.from('<!doctype html><html><body><h1>Sandbox Preview</h1></body></html>'),
      actorKind: 'ai',
    });
    const { artifact: diffArt } = await server.ctx.artifactService.createArtifact({
      userId, chatId: chat.id, scopeKind: 'chat', relPath: 'patch.diff',
      content: Buffer.from('--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-const x = 1;\n+const x = 2;\n const y = 3;\n'),
      actorKind: 'ai',
    });
    const { artifact: binArt } = await server.ctx.artifactService.createArtifact({
      userId, chatId: chat.id, scopeKind: 'chat', relPath: 'archive.bin',
      content: Buffer.from([0x00, 0x01, 0x02, 0xff]),
      actorKind: 'ai',
    });
    const { artifact: noteArt } = await server.ctx.artifactService.createArtifact({
      userId, chatId: chat.id, scopeKind: 'chat', relPath: 'notes.md',
      content: Buffer.from('# Notes\nInitial line\n'),
      actorKind: 'ai',
    });

    // Seed rich blocks:
    // 1. Confirmed block owned by msg1 (embedded twice in msg1, referenced in msg2 as past_reference)
    // 2. Confirmed unembedded block owned by msg2 (auto-attached below msg2)
    // 3. Unconfirmed tentative block (must NOT auto-attach below msg2)
    // 4. Cross-chat block in otherChat (must be rejected in msg2)
    const makeDoc = (title: string, text: string): RichDocumentV1 => ({
      schemaVersion: 1,
      title,
      root: { type: 'text', id: 't1', content: text },
    });
    const { block: b1 } = server.ctx.richContentService.createBlock({
      userId, chatId: chat.id, document: makeDoc('Q1 Summary', 'Revenue up 12%'), bindingState: 'unattached', tentativeMessageId: null,
    });
    const { block: b2 } = server.ctx.richContentService.createBlock({
      userId, chatId: chat.id, document: makeDoc('Auto Attached Card', 'Attached below answer'), bindingState: 'unattached', tentativeMessageId: null,
    });
    const { block: bTentative } = server.ctx.richContentService.createBlock({
      userId, chatId: chat.id, document: makeDoc('Tentative Only', 'Must not auto-attach'), bindingState: 'tentative_sole_turn', tentativeMessageId: null,
    });
    const { block: bOther } = server.ctx.richContentService.createBlock({
      userId, chatId: otherChat.id, document: makeDoc('Secret Other Chat', 'Cross-chat leak'), bindingState: 'unattached', tentativeMessageId: null,
    });

    const msg1Id = crypto.randomUUID();
    const msg2Id = crypto.randomUUID();
    const now = Date.now();
    server.ctx.db.createMessage({
      id: msg1Id, chatId: chat.id, userId, clientMessageId: null, role: 'assistant',
      contentText: `First inline: [Q1](agy-rich://${b1.id}) and second chip: [Q1 again](agy-rich://${b1.id}). Link: [notes.md](notes.md)`,
      thoughtsText: '',
      toolCalls: [
        {
          toolCallId: 'tc-launch-4',
          title: 'Write notes.md',
          kind: 'edit',
          status: 'completed',
          locations: [{ path: 'notes.md' }],
          contentText: 'Updated [notes.md](notes.md)',
        },
      ],
      attachments: [],
      artifactIds: [imgArt.id, svgArt.id, htmlArt.id, diffArt.id, binArt.id, noteArt.id],
      status: 'completed', runId: null, errorMessage: null, createdAt: now, updatedAt: now,
    });
    server.ctx.richContentService.confirmBlockBinding({
      userId, chatId: chat.id, blockId: b1.id, messageId: msg1Id, runId: 'run1', toolCallId: 'tc1',
    });

    server.ctx.db.createMessage({
      id: msg2Id, chatId: chat.id, userId, clientMessageId: null, role: 'assistant',
      contentText: `Past ref: [Old Q1](agy-rich://${b1.id}). Cross-chat: [Forbidden](agy-rich://${bOther.id}).`,
      thoughtsText: '', toolCalls: [], attachments: [], artifactIds: [],
      status: 'completed', runId: null, errorMessage: null, createdAt: now + 10, updatedAt: now + 10,
    });
    server.ctx.richContentService.confirmBlockBinding({
      userId, chatId: chat.id, blockId: b2.id, messageId: msg2Id, runId: 'run2', toolCallId: 'tc2',
    });
    // Explicitly point tentative block's tentative_message_id at msg2Id to verify it STILL does not auto-attach
    server.ctx.db.db.prepare('UPDATE rich_blocks SET tentative_message_id = ? WHERE id = ?').run(msg2Id, bTentative.id);

    await page.setViewportSize({ width: 1280, height: 720 });
    await loginBrowser(page, server.baseUrl, 'pr3b_ui', 'password123');

    await page.locator('.sidebar .chat-item', { hasText: 'PR3B Verification' }).first().click();
    await page.locator('.md-body').first().waitFor({ state: 'visible' });

    // --- Verify Rich UI Chat Integration (ACP-01, RICH-01, SEC-09) ---
    await expect(page.locator(`[data-rich-block-id="${b1.id}"][data-rich-variant="inline"]`)).toBeVisible();
    await expect(page.locator(`[data-rich-ref-chip="${b1.id}"]`)).toBeVisible();
    await expect(page.locator(`[data-rich-block-id="${b1.id}"][data-rich-variant="past_reference"]`)).toBeVisible();
    await expect(page.locator(`[data-rich-block-id="${b2.id}"]`)).toBeVisible();
    await expect(page.locator(`[data-rich-block-id="${bTentative.id}"]`)).toHaveCount(0);
    await expect(page.locator(`[data-rich-ref-rejected="${bOther.id}"]`)).toBeVisible();

    // --- Launch Path #1: Chat artifact pill -> ArtifactWorkspace (Image, Diff, Binary) ---
    await page.locator('.artifact-pill', { hasText: 'chart.png' }).first().click();
    await expect(page.locator('.artifact-workspace')).toBeVisible();
    await expect(page.locator('.artifact-workspace .workspace-image-preview')).toBeVisible();
    await page.locator('.artifact-workspace').getByRole('button', { name: '依頼', exact: true }).click();
    await expect(page.getByRole('group', { name: '画像の対象選択' })).toBeVisible();
    await page.locator('.artifact-workspace').getByRole('button', { name: '閉じる', exact: true }).click();

    await page.locator('.artifact-pill', { hasText: 'patch.diff' }).first().click();
    await expect(page.locator('.artifact-workspace .diff-patch-view')).toBeVisible();
    await expect(page.locator('.artifact-workspace .diff-patch-view .cm-editor')).toBeVisible();
    const nextHunkBtn = page.locator('.artifact-workspace').getByRole('button', { name: '次のハンク' });
    if (await nextHunkBtn.isVisible()) {
      await nextHunkBtn.click();
      await page.locator('.artifact-workspace').getByRole('button', { name: '前のハンク' }).click();
    }
    await page.getByRole('button', { name: '左右比較' }).click();
    await expect(page.locator('.workspace-diff-split')).toBeVisible();
    await expect(page.locator('.workspace-diff-split .cm-mergeView .cm-editor')).toHaveCount(2);
    await page.getByRole('button', { name: '閉じる' }).click();

    await page.locator('.artifact-pill', { hasText: 'archive.bin' }).first().click();
    await expect(page.locator('.workspace-binary-card')).toBeVisible();
    await expect(page.locator('.workspace-modes button', { hasText: '編集' })).toHaveCount(0);
    await expect(page.locator('.workspace-modes button', { hasText: '依頼' })).toHaveCount(0);
    await page.getByRole('button', { name: '閉じる' }).click();

    // --- Launch Path #2: Inline Markdown workspace link -> ArtifactWorkspace + Realtime 8-State Preservation (UX-05) ---
    await page.locator('.workspace-file-link', { hasText: 'notes.md' }).first().click();
    await expect(page.locator('.artifact-workspace')).toBeVisible();
    await page.locator('.artifact-workspace').getByRole('button', { name: '編集', exact: true }).click();
    const editor = page.locator('.cm-content').first();
    await editor.waitFor({ state: 'visible' });
    await editor.click();
    await page.keyboard.type('Unsaved user edit ');
    await expect(page.locator('.workspace-status')).toContainText('未保存の変更');

    // Trigger external update to notes.md while user has unsaved draft in edit mode
    await server.ctx.artifactService.editArtifact({
      userId,
      artifactId: noteArt.id,
      expectedRevision: 1,
      operations: [{ op: 'replace_source', content: '# Notes\nExternal AI update\n' }],
      actorKind: 'ai',
    });
    // Workspace must remain open, stay in edit mode, keep unsaved draft, and show conflict banner
    await expect(page.locator('.artifact-workspace')).toBeVisible();
    await expect(page.locator('.workspace-conflict-banner')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.workspace-status')).toContainText('未保存の変更');
    page.once('dialog', (d) => void d.accept());
    await page.locator('.artifact-workspace').getByRole('button', { name: '破棄', exact: true }).click();
    await page.locator('.artifact-workspace').getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(page.locator('.artifact-workspace')).toHaveCount(0);

    // --- Launch Path #3: ProjectModal shared file -> ArtifactWorkspace -> Working Copy for AI edit request ---
    await page.locator('.sidebar button[title="プロジェクト設定・資料編集"]').first().click();
    await page.getByRole('tab', { name: /資料/ }).click();
    await page.getByRole('button', { name: 'project-guide.md', exact: true }).click();
    await expect(page.locator('.artifact-workspace')).toBeVisible();
    await expect(page.getByRole('button', { name: '作業コピーで依頼' })).toBeVisible();
    await page.getByRole('button', { name: '作業コピーで依頼' }).click();
    // D07: reflect-to-project lives exclusively in the overflow menu (not duplicated in status bar)
    await expect(page.locator('.workspace-status').getByRole('button', { name: 'プロジェクト資料へ反映' })).toHaveCount(0);
    await page.locator('.artifact-workspace').getByRole('button', { name: 'その他の操作' }).click();
    await expect(page.locator('.workspace-menu').getByRole('button', { name: 'プロジェクト資料へ反映' })).toBeVisible({ timeout: 10_000 });
    await page.locator('.artifact-workspace').getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('dialog', { name: 'プロジェクト設定' }).getByRole('button', { name: '閉じる', exact: true }).click();

    // --- Launch Path #4: Tool-output Artifact card -> ArtifactWorkspace + zoom preservation on realtime update (G05, UX-05) ---
    await page.locator('.owui-tool-toggle', { hasText: 'Write notes.md' }).first().click();
    await page.locator('.owui-tool-body .workspace-file-link', { hasText: 'notes.md' }).first().click();
    await expect(page.locator('.artifact-workspace')).toBeVisible();
    const zoomInBtn = page.locator('.artifact-workspace').getByRole('button', { name: '拡大' });
    if (await zoomInBtn.isVisible()) {
      await zoomInBtn.click();
      const zoomBefore = await page.locator('.artifact-workspace .zoom-pct, .artifact-workspace .unified-zoom-pct').first().textContent().catch(() => null);
      await server.ctx.artifactService.editArtifact({
        userId,
        artifactId: noteArt.id,
        expectedRevision: 2,
        operations: [{ op: 'replace_source', content: '# Notes\nExternal AI update v3\n' }],
        actorKind: 'ai',
      });
      await expect(page.locator('.artifact-workspace')).toBeVisible();
      if (zoomBefore) {
        await expect(page.locator('.artifact-workspace .zoom-pct, .artifact-workspace .unified-zoom-pct').first()).toHaveText(zoomBefore);
      }
    }
    await page.locator('.artifact-workspace').getByRole('button', { name: '閉じる', exact: true }).click();

    // --- iPhone viewport sanity check (375x812) ---
    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator('.artifact-pill', { hasText: 'demo.html' }).first().click();
    await expect(page.locator('.artifact-workspace iframe.html-sandbox-frame')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow).toBe(false);
    await page.getByRole('button', { name: '閉じる' }).click();
  } finally {
    await server.cleanup();
  }
});
