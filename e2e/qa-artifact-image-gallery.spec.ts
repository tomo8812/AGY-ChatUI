import { expect, test, type Locator, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import type { ArtifactLibraryResponse } from '../shared/artifact-library.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from '../server/tests/helpers/test-harness.js';

function raster(width: number, height: number, base: number, deflateLevel = 6) {
  const image = new PNG({ width, height });
  // Synthetic stripes make thumbnails distinct without real image data.
  for (let offset = 0; offset < image.data.length; offset += 4) {
    image.data[offset] = (offset / (width * 4) | 0) % 32 < 16 ? base : 235;
    image.data[offset + 1] = 110;
    image.data[offset + 2] = 255 - base;
    image.data[offset + 3] = 255;
  }
  return PNG.sync.write(image, { deflateLevel });
}

function listResponse(page: Page, scope: string, image: boolean) {
  return page.waitForResponse(response => {
    const { pathname, searchParams } = new URL(response.url());
    return response.request().method() === 'GET' && pathname === '/api/files' &&
      searchParams.get('scope') === scope && (searchParams.get('kind') === 'image') === image;
  });
}

test('the private artifact gallery loads nearby eligible thumbnails only and opens the existing workspace', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_artifact_image_gallery';
    const owner = await registerAndSeedAgy(app, username);
    const other = await registerAndSeedAgy(app, 'qa_gallery_other');
    const createChat = async (account: typeof owner, title: string) => {
      const result = await account.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(result.status).toBe(201);
      const { id } = result.data.chat;
      app.ctx.db.createMessage({ id: 'gallery-fixture-' + id, userId: account.userId, chatId: id,
        role: 'user', status: 'completed', contentText: '画像を保存してください。' });
      return id;
    };
    const chatId = await createChat(owner, '画像ギャラリーの会話');
    const foreignChatId = await createChat(other, '別アカウントの会話');
    const project = await owner.client.request<{ project: { id: string } }>('POST', '/api/projects', { name: '画像の資料' });
    expect(project.status).toBe(201);
    const seed = async (name: string, content: Buffer, options: { foreign?: boolean; attachment?: boolean } = {}) =>
      (await app.ctx.artifactService.createArtifact({
        relPath: name, content, chatId: options.foreign ? foreignChatId : chatId,
        userId: options.foreign ? other.userId : owner.userId, scopeKind: 'chat',
        source: options.attachment ? 'attachment' : 'generated', actorKind: options.attachment ? 'user' : 'ai',
      })).artifact;
    const shot = raster(120, 96, 65);
    const fillers: Array<Awaited<ReturnType<typeof seed>>> = [];
    for (let n = 0; n < 26; n++) {
      fillers.push(await seed(`保存した画像-${n + 1}.png`, shot));
    }
    const primary = await seed('検証風景.png', shot);
    const projectImage = raster(96, 120, 220);
    const { artifact: projectFile } = await app.ctx.artifactService.createArtifact({
      userId: owner.userId, scopeKind: 'project', projectId: project.data.project.id, relPath: '検証資料.png',
      content: projectImage, source: 'project_upload', actorKind: 'user',
    });
    const text = await seed('画像と一緒に保存したメモ.md', Buffer.from('# これは画像ではありません。'));
    const svg = await seed('除外するベクター.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>'));
    const oversizeBytes = raster(650, 450, 85, 0);
    expect(oversizeBytes.length).toBeGreaterThan(1024 * 1024);
    const oversize = await seed('容量超過.png', oversizeBytes);
    const bigPixels = raster(2001, 2000, 180);
    expect(bigPixels.length).toBeLessThan(1024 * 1024);
    const overPixels = await seed('画素数超過.png', bigPixels);
    const pending = await seed('未送信の添付.png', shot, { attachment: true });
    const sameName = await seed(primary.filename, shot, { foreign: true });
    const foreign = await seed('別アカウントの画像.png', shot, { foreign: true });
    const pathFor = (file: { id: string; revision: number }) => `/api/files/${file.id}/library-image/${file.revision}`;

    const externalHttp: string[] = [];
    await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== app.baseUrl, route => {
      externalHttp.push(route.request().url());
      return route.abort();
    });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
    await expect(page.locator('.header-connection-state')).toHaveCount(0);
    const fileRequests: Array<{ origin: string; method: string; path: string }> = [];
    page.on('request', request => {
      const { origin, pathname } = new URL(request.url());
      if (pathname === '/api/files' || pathname.startsWith('/api/files/')) {
        fileRequests.push({ origin, method: request.method(), path: pathname });
      }
    });

    const press = (target: Locator) => hasTouch ? target.tap() : target.click();
    const sidebar = page.locator('#main-sidebar');
    if (hasTouch) {
      await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
      await sidebar.getByRole('button', { name: '機能を探す', exact: true }).tap();
    }
    const [initial] = await Promise.all([listResponse(page, 'all', false),
      press(sidebar.getByRole('button', { name: '成果物ライブラリ', exact: true }))]);
    expect(initial.ok()).toBe(true);
    const library = page.getByRole('dialog', { name: '成果物ライブラリ', exact: true });
    const card = (filename: string) => library.getByRole('button', { name: filename + 'を開く', exact: true });
    const imageMode = library.getByRole('button', { name: '画像', exact: true });
    await expect(library.getByRole('button', { name: 'すべてのファイル', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(card(text.filename)).toBeVisible();
    expect(fileRequests.map(request => [request.method, request.path])).toEqual([['GET', '/api/files']]);

    const receivedThumb = page.waitForResponse(response => new URL(response.url()).pathname === pathFor(projectFile));
    const [filtered] = await Promise.all([listResponse(page, 'all', true), press(imageMode)]);
    expect(filtered.ok()).toBe(true);
    const imageList = await filtered.json() as ArtifactLibraryResponse;
    const eligible = [primary, projectFile, oversize, overPixels, ...fillers];
    expect(imageList.files.map(file => file.id).sort()).toEqual(eligible.map(file => file.id).sort());
    expect(imageList.files.find(file => file.id === oversize.id)).not.toHaveProperty('imagePreviewRevision');
    expect(imageList.nextCursor).toBeNull();
    await expect(imageMode).toHaveAttribute('aria-pressed', 'true');
    await expect(card(primary.filename)).toHaveCount(1);
    for (const file of [text, svg, pending, foreign]) {
      await expect(card(file.filename)).toHaveCount(0);
    }
    await expect(card(oversize.filename)).toBeVisible();
    await expect(card(oversize.filename).locator('img')).toHaveCount(0);
    await expect(card(overPixels.filename)).toBeVisible();
    const thumbnail = await receivedThumb;
    expect(thumbnail.ok()).toBe(true);
    expect(thumbnail.headers()['content-type']).toContain('image/png');
    expect(thumbnail.headers()['cache-control']).toContain('no-store');
    expect(thumbnail.headers()['x-content-type-options']).toBe('nosniff');
    expect(await thumbnail.body()).toEqual(projectImage);
    const thumb = card(projectFile.filename).locator('img');
    await expect.poll(() => thumb.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(96);
    const last = eligible.find(file => file.id === imageList.files.at(-1)?.id)!;
    expect(last.id).not.toBe(projectFile.id);
    expect(fileRequests.some(request => request.path === pathFor(last))).toBe(false);
    await page.screenshot({ path: info.outputPath('private-image-gallery.png'), animations: 'disabled' });
    const receivedFar = page.waitForResponse(response => new URL(response.url()).pathname === pathFor(last));
    await card(last.filename).scrollIntoViewIfNeeded();
    expect((await receivedFar).ok()).toBe(true);

    const scopes = library.getByRole('group', { name: '成果物の範囲' });
    const [projectOnly] = await Promise.all([listResponse(page, 'project', true),
      press(scopes.getByRole('button', { name: 'プロジェクト', exact: true }))]);
    expect((await projectOnly.json() as ArtifactLibraryResponse).files.map(file => file.id)).toEqual([projectFile.id]);
    await expect(card(projectFile.filename)).toBeVisible();
    await expect(card(primary.filename)).toHaveCount(0);

    const noSession = new TestApiClient(app.baseUrl);
    expect((await noSession.request('GET', pathFor(projectFile))).status).toBe(401);
    expect((await other.client.request('GET', pathFor(projectFile))).status).toBe(404);
    expect((await owner.client.request('GET', pathFor(sameName))).status).toBe(404);
    for (const file of [svg, oversize, overPixels, pending]) {
      const denied = await owner.client.request('GET', pathFor(file));
      expect(denied.status).toBeGreaterThanOrEqual(400);
      expect(denied.headers.get('content-type')).not.toMatch(/^image\//);
    }
    // Pixel dimensions are verified on the immutable blob at request time:
    // the browser may request that candidate, but it receives no raster bytes.
    const allowed = new Set(['/api/files', ...eligible.filter(file => file.id !== oversize.id).map(pathFor)]);
    expect(fileRequests.every(request =>
      request.origin === app.baseUrl && request.method === 'GET' && allowed.has(request.path))).toBe(true);

    const [opened] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/files/' + projectFile.id),
      press(card(projectFile.filename)),
    ]);
    expect(opened.ok()).toBe(true);
    await expect(library).toBeHidden();
    const workspace = page.getByRole('dialog', { name: projectFile.filename, exact: true });
    await expect(workspace.locator('.workspace-image-preview')).toBeVisible();
    await expect.poll(() => workspace.locator('.workspace-image-preview')
      .evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(96);
    expect(externalHttp).toEqual([]);
  } finally {
    await app.cleanup();
  }
});
