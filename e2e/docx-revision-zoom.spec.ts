import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { buildSyntheticDocx } from './fixtures/syntheticAssets.js';

async function wordRevision(text: string): Promise<Buffer> {
  const doc = await JSZip.loadAsync(buildSyntheticDocx());
  const file = 'word/document.xml';
  const xml = await doc.file(file)!.async('string');
  const paragraphs = Array.from({ length: 80 }, (_, i) =>
    `<w:p><w:r><w:t>Paragraph ${i + 1} in the report.</w:t></w:r></w:p>`).join('');
  doc.file(file, xml
    .replace('DOCX viewer zoom fixture', text)
    .replace('<w:sectPr/>', paragraphs + '<w:sectPr/>'));
  return doc.generateAsync({ type: 'nodebuffer' });
}

test('read-only Word preview keeps the reader’s zoom and scroll while the document is revised', async ({ page }) => {
  // The base installation uses the browser's real DOCX-to-HTML fallback.
  const app = await createTestServer({ installDocRuntime: 'off' });
  let resumeRefresh = () => {};
  const refreshGate = new Promise<void>(resolve => { resumeRefresh = resolve; });
  try {
    const username = 'docx-viewer-reader';
    const { client, userId } = await registerAndSeedAgy(app, username);
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Word zoom' });
    const filename = 'scroll-report.docx';
    const firstText = 'Original report';
    const nextText = 'Revised report';
    const asset = {
      userId, chatId: chat.id, relPath: filename, filename,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const { artifact } = await app.ctx.artifactService.saveInlineGeneratedAsset({ ...asset, data: await wordRevision(firstText) });
    const now = Date.now();
    app.ctx.db.createMessage({
      id: 'docx-zoom-report-message', chatId: chat.id, userId, clientMessageId: null, role: 'assistant',
      contentText: `[${filename}](${filename})`, thoughtsText: '', toolCalls: [], attachments: [],
      artifactIds: [artifact.id], status: 'completed', runId: null, errorMessage: null, createdAt: now, updatedAt: now,
    });

    await page.goto(new URL('/?chatId=' + chat.id, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await page.locator('.workspace-file-link').filter({ hasText: filename }).click();

    const viewer = page.getByRole('dialog', { name: filename, exact: true });
    await viewer.getByRole('button', { name: '読取表示', exact: true }).click();
    const preview = viewer.locator('.docx-preview');
    const scroller = viewer.locator('[data-viewer-zoom-surface]');
    await expect(preview).toContainText(firstText);
    await expect(scroller).toHaveAttribute('data-zoom-scale', '100');
    await viewer.getByRole('button', { name: '拡大', exact: true }).click();
    await expect(scroller).toHaveAttribute('data-fit-mode', 'manual');
    const beforeZoom = await scroller.getAttribute('data-zoom-scale');
    expect(Number(beforeZoom)).toBeGreaterThan(100);
    const checkpoint = 260;
    await scroller.evaluate((element, top) => element.scrollTo({ top }), checkpoint);
    const scrollTop = () => scroller.evaluate(node => node.scrollTop);
    await expect.poll(scrollTop).toBeCloseTo(checkpoint, 0);

    // Delay the real revision responses so the test crosses the loading state,
    // not just a hot-cache render. The writer updates the same file while the
    // reader's workspace remains open; the app learns via its WebSocket.
    const rangePath = `/api/files/${artifact.id}/range`;
    const contentPath = `/api/files/${artifact.id}/content`;
    await page.route(url => url.pathname === rangePath ||
      (url.pathname === contentPath && url.searchParams.get('rev') === '2'), async route => {
      await refreshGate;
      await route.continue();
    });
    const rangeRequested = page.waitForRequest(request => new URL(request.url()).pathname === rangePath);
    const { artifact: revised } = await app.ctx.artifactService.saveInlineGeneratedAsset({ ...asset, data: await wordRevision(nextText) });
    expect(revised.id).toBe(artifact.id);
    expect(revised.revision).toBe(2);
    await rangeRequested;
    await expect(viewer.locator('.workspace-status')).toContainText('バージョン 2');
    await expect(scroller).toHaveAttribute('data-zoom-scale', beforeZoom!);
    const refreshNotice = viewer.getByRole('status').filter({ hasText: '前のバージョンを表示中' });
    await expect(refreshNotice).toBeVisible();
    await expect(preview).toContainText(firstText);
    await expect.poll(scrollTop).toBeCloseTo(checkpoint, 0);
    resumeRefresh();

    await expect(preview).toContainText(nextText);
    await expect(refreshNotice).toHaveCount(0);
    await expect(preview).not.toContainText(firstText);
    await expect(scroller).toHaveAttribute('data-zoom-scale', beforeZoom!);
    await expect.poll(scrollTop).toBeCloseTo(checkpoint, 0);
  } finally {
    resumeRefresh();
    await app.cleanup();
  }
});
