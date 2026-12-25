import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { buildSyntheticPng } from './fixtures/syntheticAssets.js';

function presentationFixture() {
  const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  return zipSync(Object.fromEntries(Object.entries({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    '_rels/.rels': `<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    'ppt/presentation.xml': `<p:presentation xmlns:p="${presentation}" xmlns:r="${office}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${office}/slide" Target="slides/slide1.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': `<p:sld xmlns:p="${presentation}"><p:cSld><p:spTree/></p:cSld></p:sld>`,
  }).map(([name, xml]) => [name, strToU8(xml)])));
}

async function openViewer(page: Page, filename: string) {
  await page.locator('.workspace-file-link').filter({ hasText: filename }).click();
  const dialog = page.getByRole('dialog', { name: filename, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('[P01] a saturated rendition shows a recoverable error while another tab uses the viewer and sends a chat turn', async ({ page, context }) => {
  const runtime = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-p01-browser-worker-'));
  const release = Promise.withResolvers<void>();
  let srv: Awaited<ReturnType<typeof createTestServer>> | undefined;
  let reservations: Promise<void>[] = [];
  try {
    const bin = path.join(runtime, 'venv', 'bin');
    await fs.mkdir(bin, { recursive: true });
    // External document process is a fixture, not the UI or HTTP path.
    const structure = JSON.stringify({ slides: [{ id: '256', part: 'ppt/slides/slide1.xml' }], slideSize: { widthPt: 720, heightPt: 405 } });
    await fs.writeFile(path.join(runtime, 'slide.png'), buildSyntheticPng(16, 9));
    await fs.writeFile(path.join(bin, 'python3'), [
      '#!/bin/sh',
      'set -eu',
      'runtime="$(dirname "$0")/../.."',
      'if grep -q \'"action":"structure"\' "$AGY_WORKER_IN_DIR/request.json"; then',
      `  printf '%s' '${structure}' > "$AGY_WORKER_OUT_DIR/result"`,
      'elif grep -q \'"action":"render"\' "$AGY_WORKER_IN_DIR/request.json"; then',
      '  cp "$runtime/slide.png" "$AGY_WORKER_OUT_DIR/result"',
      'else',
      '  exit 4',
      'fi',
      '',
    ].join('\n'), { mode: 0o700 });
    srv = await createTestServer({
      docRuntimeDir: runtime,
      installDocRuntime: 'compact',
      docWorkerBudget: 2,
      minMemAvailableMb: 0,
      sandboxMode: 'off',
      allowUnsandboxedDocWorkers: true,
    });
    const username = 'runtime_browser';
    const { client, userId } = await registerAndSeedAgy(srv, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Runtime acceptance' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const docs = [
      { relPath: 'slides.pptx', content: presentationFixture() },
      { relPath: 'notes.txt', content: Buffer.from('This existing file remains available.') },
    ];
    const ids: Record<string, string> = {};
    for (const doc of docs) {
      const artifact = await client.request<{ artifact: { id: string } }>('POST', `/api/chats/${chatId}/artifacts`, {
        relPath: doc.relPath, contentBase64: Buffer.from(doc.content).toString('base64'),
      });
      expect(artifact.status).toBe(201);
      ids[doc.relPath] = artifact.data.artifact.id;
    }
    // Seed the chat links used to open the files; every actual open/retry/send is a UI interaction.
    srv.ctx.db.createMessage({
      id: 'runtime-browser-existing-links', userId, chatId, role: 'assistant',
      contentText: '[slides.pptx](slides.pptx)\n\n[notes.txt](notes.txt)',
      status: 'completed', artifactIds: Object.values(ids),
    });

    await page.goto(srv.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    const url = `${srv.baseUrl}/?chatId=${encodeURIComponent(chatId)}`;
    await page.goto(url);

    const governor = srv.ctx.artifactService.governor;
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    reservations = entered.map(({ resolve }) => governor.runWithBudget('python', async () => {
      resolve();
      await release.promise;
    }));
    await Promise.all(entered.map(({ promise }) => promise));
    const structurePath = `/api/files/${ids['slides.pptx']}/structure`;
    const denied = page.waitForResponse((res) => new URL(res.url()).pathname === structurePath && res.status() === 503);
    const slides = await openViewer(page, 'slides.pptx');
    expect(await (await denied).json()).toMatchObject({ error: 'RESOURCE_BUSY' });

    const tab = await context.newPage();
    await tab.goto(url);
    const notes = await openViewer(tab, 'notes.txt');
    await expect(notes.locator('.workspace-source-text')).toHaveText('This existing file remains available.');
    await notes.getByRole('button', { name: '閉じる', exact: true }).click();
    // The native modal still makes the chat inert during its close motion.
    // Wait for the chat to become genuinely interactive before typing.
    await expect(notes).toBeHidden();
    const prompt = 'Chat continues while presentation preview is busy.';
    const input=tab.getByRole('textbox', { name: 'メッセージ', exact: true });
    await input.fill(prompt);
    await expect(input).toHaveValue(prompt);
    const send=tab.getByRole('button', { name: '送信', exact: true });
    await expect(send).toBeEnabled();
    await send.click();
    await expect(tab.locator('.assistant-markdown').filter({ hasText: prompt })).toBeVisible();
    await expect.poll(() => srv!.ctx.db.listMessages(userId, chatId)
      .find((message) => message.role === 'assistant' && message.contentText.includes(prompt))?.status).toBe('completed');

    const fallback = slides.getByRole('alert').filter({ hasText: 'プレビューを表示できません' });
    await expect(fallback).toBeVisible();
    await expect(fallback).toContainText('ドキュメント処理の同時実行予算');
    expect(governor.getUsedWeight()).toBe(2);

    release.resolve();
    await Promise.all(reservations);
    expect(governor.getUsedWeight()).toBe(0);
    const renderPath = `/api/files/${ids['slides.pptx']}/render`;
    const recovered = page.waitForResponse((res) => new URL(res.url()).pathname === renderPath && res.status() === 200);
    await fallback.getByRole('button', { name: '再試行', exact: true }).click();
    expect((await recovered).headers()['content-type']).toMatch(/^image\/png/);
    await expect(fallback).toBeHidden();
    const recoveredPage=slides.locator('.workspace-slide-page').first().getByRole('img',{name:'スライド 1'});
    await expect(recoveredPage).toBeVisible();
    await expect.poll(()=>recoveredPage.evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBeGreaterThan(0);
    await expect(tab.locator('.assistant-markdown').filter({ hasText: prompt })).toBeVisible();
  } finally {
    release.resolve();
    await Promise.allSettled(reservations);
    try {
      await srv?.cleanup();
    } finally {
      await fs.rm(runtime, { force: true, recursive: true });
    }
  }
});
