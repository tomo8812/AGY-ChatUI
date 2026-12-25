import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { buildSyntheticPdf, buildSyntheticSvg } from './fixtures/syntheticAssets.js';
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
      ...server, api, userId, chatId, ids,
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

const status = (workspace: Locator) => workspace.locator('.workspace-status');
const lines = (workspace: Locator) => workspace.locator('.cm-line');

async function revise(api: TestApiClient, artifactId: string, expectedRevision: number, operation: { op: string } & Record<string, unknown>) {
  return api.request('POST', '/api/files/' + artifactId + '/edit', { expectedRevision, operations: [operation] });
}

async function expectReadOnly(workspace: Locator) {
  await expect(workspace.getByRole('button', { name: '編集', exact: true })).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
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

test('[A01] source and grid: view an external revision, reopen, and download the same bytes', async ({ page }) => {
  const app = await setup([['notes.txt', source], ['counts.csv', 'Item,Count\nApple,7\nPear,10\n']]);
  try {
    await enter(page, app.baseUrl, true);
    const textName = 'notes.txt';
    const changed = source.replace('Second original', 'Second revised externally');
    let workspace = await open(page, textName);
    await expectReadOnly(workspace);
    await expect(workspace.locator('.workspace-source-text')).toHaveText(source);
    await expect(workspace.locator('.code-card, .viewer-zoom-toolbar, .pdf-zoom-group')).toHaveCount(0);
    await expect(workspace.getByRole('button',{name:'画面に合わせる',exact:true})).toHaveCount(0);
    const search=workspace.getByRole('textbox',{name:'検索',exact:true});
    await search.fill('Second original');
    await workspace.getByRole('button',{name:'次の一致',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe('Second original');
    expect(await revise(app.api, app.ids[textName], 1, { op: 'replace_source', content: changed })).toHaveProperty('status', 200);
    await expect(status(workspace)).toContainText('バージョン 2');
    await close(workspace);
    workspace = await open(page, textName);
    await expect(status(workspace)).toContainText('バージョン 2');
    await expect(workspace.locator('.workspace-source-text')).toHaveText(changed);
    expect((await download(page, workspace, textName)).toString()).toBe(changed);
    expect((await app.read(textName, 2)).toString()).toBe(changed);
    expect((await app.read(textName, 1)).toString()).toBe(source);
    await close(workspace);

    const gridName = 'counts.csv';
    workspace = await open(page, gridName);
    await expectReadOnly(workspace);
    const cell = () => workspace.getByRole('gridcell', { name: 'B2', exact: true });
    await expect(cell()).toHaveText('7');
    expect(await revise(app.api, app.ids[gridName], 1, { op: 'set_cell', row: 1, col: 1, value: '8' })).toHaveProperty('status', 200);
    await expect(cell()).toHaveText('8');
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

test('[A01] page: view and download a revised slide through the chat-link Workspace', async ({ page }) => {
  if (process.env.CI && (!runtime || !fixtures)) throw new Error('Real document runtime and fixture directory are required for A01 page in CI.');
  test.skip(!runtime || !fixtures, 'Set AGY_PR3A_RUNTIME_DIR and AGY_PR3A_FIXTURE_DIR for the real slide browser case.');
  test.setTimeout(150_000);
  const name = 'sample.pptx';
  const app = await setup([[name, await readFile(path.join(fixtures!, name))]], true);
  try {
    await enter(page, app.baseUrl, true);
    let workspace = await open(page, name);
    await expectReadOnly(workspace);
    await expect(workspace.getByRole('img', { name: 'スライド背景' })).toBeVisible({ timeout: 45_000 });
    await expect.poll(()=>workspace.evaluate(root=>{
      const sc=root.querySelector<HTMLElement>('.workspace-pptx-scroll')!,slide=root.querySelector<HTMLElement>('.workspace-slide')!;
      const r=sc.getBoundingClientRect(),i=slide.getBoundingClientRect();
      return Math.max(Math.abs(r.x+r.width/2-i.x-i.width/2),Math.abs(r.y+r.height/2-i.y-i.height/2),sc.scrollWidth-sc.clientWidth,sc.scrollHeight-sc.clientHeight);
    })).toBeLessThanOrEqual(2);
    const slidePart = 'ppt/slides/slide1.xml';
    const original = await JSZip.loadAsync(await app.read(name, 1));
    const xml = await original.file(slidePart)!.async('string');
    const titleId = xml.match(/<p:cNvPr\b[^>]*\bid="(\d+)"[^>]*\bname="Title"/);
    expect(titleId).toBeTruthy();
    const updated = 'Acceptance slide revised';
    const response = await revise(app.api, app.ids[name], 1, {
      op: 'pptx.set_shape_text', slidePart, shapeId: Number(titleId![1]), text: updated,
    });
    expect(response.status, JSON.stringify(response.data)).toBe(200);
    await expect(status(workspace)).toContainText('バージョン 2');
    await close(workspace);
    workspace = await open(page, name);
    await expect(status(workspace)).toContainText('バージョン 2');
    await expect(workspace.getByRole('img', { name: 'スライド背景' })).toBeVisible({ timeout: 45_000 });
    const bytes = await download(page, workspace, name);
    expect(bytes).toEqual(await app.read(name, 2));
    const zip = await JSZip.loadAsync(bytes);
    expect(await zip.file('ppt/slides/slide1.xml')!.async('string')).toContain(updated);
  } finally {
    await app.cleanup();
  }
});

test('[A02] two tabs see the winning revision and a stale writer cannot overwrite it', async ({ page, context }) => {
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
    expect(await revise(app.api, app.ids[name], 1, { op: 'replace_source', content: fromA })).toHaveProperty('status', 200);
    expect(await revise(app.api, app.ids[name], 1, { op: 'replace_source', content: fromB })).toHaveProperty('status', 409);
    await expect(status(b)).toContainText('バージョン 2');
    await close(a);
    await close(b);
    a = await open(page, name);
    b = await open(tabB, name);
    for (const workspace of [a, b]) {
      await expect(status(workspace)).toContainText('バージョン 2');
      await expect(workspace.locator('.workspace-source-text')).toHaveText(fromA);
    }
    expect((await app.read(name, 1)).toString()).toBe(source);
    expect((await app.read(name, 2)).toString()).toBe(fromA);
  } finally {
    await app.cleanup();
  }
});

test('[A03] a newer revision requires reconfirming a pinned request before sending to agy', async ({ page }) => {
  const name = 'target.txt';
  const app = await setup([[name, source]]);
  try {
    await enter(page, app.baseUrl, true);
    const a = await open(page, name);
    await a.getByRole('button', { name: '位置指定', exact: true }).click();
    const pinLine = async (label: string) => {
      await lines(a).filter({ hasText: label }).click();
      await a.getByRole('button', { name: '選択行を対象にする', exact: true }).click();
      await expect(a.locator('.workspace-selection')).toContainText('2–2 行');
    };
    await pinLine('Second original');
    const instruction = 'Review the second line';
    await a.getByRole('textbox', { name: '依頼内容' }).fill(instruction);
    await a.getByRole('button', { name: '依頼を追加', exact: true }).click();
    const request = a.locator('.workspace-request-item').filter({ hasText: instruction });
    await expect(request).toContainText('未送信');
    const [draft] = app.ctx.editRequestService.listRequests(app.userId, app.chatId);
    expect(draft).toMatchObject({ baseRevision: 1, selectedContentSnapshot: 'Second original', sentMessageId: null });

    const changed = source.replace('Second original', 'Second revised externally');
    expect(await revise(app.api, app.ids[name], 1, { op: 'replace_source', content: changed })).toHaveProperty('status', 200);
    await expect(status(a)).toContainText('バージョン 2');
    await expect(request).toContainText('再確認が必要');
    await expect(a.getByRole('button', { name: '編集依頼を一括送信' })).toHaveCount(0);
    expect(app.ctx.editRequestService.getRequest(app.userId, app.chatId, draft.id)?.sentMessageId).toBeNull();
    expect((await app.read(name, 2)).toString()).toBe(changed);

    await pinLine('Second revised externally');
    await request.getByRole('button', { name: '選択した対象で再確認' }).click();
    await expect(request).toContainText('未送信 · v2');
    const selector=a.locator('.composer-box .effort-trigger-btn');
    await expect(selector).toContainText('2.5 Pro');
    await selector.click();
    const effort=page.getByRole('dialog',{name:'思考レベル'});
    await effort.locator('.reasoning-model').click();
    const details=page.getByRole('dialog',{name:'詳細設定'});
    await details.getByRole('button',{name:/^モデル/}).click();
    await details.getByRole('listbox').getByRole('option',{name:/Gemini 2\.5 Flash/}).click();
    await expect(details.getByRole('button',{name:/^モデル/})).toContainText('Gemini 2.5 Flash');
    await details.getByRole('button',{name:'詳細設定から戻る'}).click();
    await page.keyboard.press('Escape');
    await expect(effort).toBeHidden();
    await expect(a).toBeVisible();
    await expect(selector).toContainText('2.5 Flash');
    expect(app.ctx.db.getChat(app.userId,app.chatId)?.modelId).toBe('gemini-2.5-flash');
    await a.getByRole('button', { name: '編集依頼を一括送信' }).click();
    await expect(request).toContainText('送信済み · v2');
    expect(app.ctx.editRequestService.getRequest(app.userId, app.chatId, draft.id)).toMatchObject({
      baseRevision: 2, selectedContentSnapshot: 'Second revised externally', sentMessageId: expect.any(String),
    });
    const sent=app.ctx.editRequestService.getRequest(app.userId,app.chatId,draft.id)!;
    const userMessage=app.ctx.db.getMessage(app.userId,sent.sentMessageId!);
    expect(app.ctx.db.getRun(app.userId,userMessage!.runId!)?.modelId).toBe('gemini-2.5-flash');
    expect(app.ctx.db.getArtifact(app.userId, app.ids[name])?.revision).toBe(2);
  } finally {
    await app.cleanup();
  }
});

test('project original and chat copy keep distinct versions through reflection conflict, cancel, and save as', async ({ page, context }, testInfo) => {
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
    await expectReadOnly(copy);
    const more = copy.getByRole('button', { name: 'その他の操作' });
    expect(await revise(client, copyId, 1, { op: 'replace_source', content: fromCopy })).toHaveProperty('status', 200);
    await expect(status(copy)).toContainText('バージョン 2');
    await expect(status(copy)).toContainText('原本の基準: v1');
    expect(app.ctx.db.getArtifact(userId, originalId)?.revision).toBe(1);

    const original = await openOriginal(b);
    await expectReadOnly(original);
    expect(await revise(client, originalId, 1, { op: 'replace_source', content: fromOriginal })).toHaveProperty('status', 200);
    await expect(status(original)).toContainText('バージョン 2');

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

test('PDF viewer preserves page navigation and gestures without zoom buttons', async ({page})=>{
  const app=await setup([['pages.pdf',buildSyntheticPdf([{width:600,height:800},{width:800,height:600}])]]);
  try {
    await enter(page,app.baseUrl,true);
    const viewer=await open(page,'pages.pdf');
    const surface=viewer.locator('.pdf-canvas-scroll');
    await expect(surface).toBeVisible({timeout:20_000});
    await expect(viewer.locator('.pdf-page-indicator')).toHaveText('1 / 2');
    await expect(viewer.locator('.pdf-zoom-group, .viewer-zoom-toolbar')).toHaveCount(0);
    await expect(viewer.getByRole('button',{name:'画面に合わせる',exact:true})).toHaveCount(0);
    await expect(viewer.getByRole('button',{name:'縮小',exact:true})).toHaveCount(0);
    await expect(viewer.getByRole('button',{name:'拡大',exact:true})).toHaveCount(0);
    await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
    const bounds=await surface.boundingBox();
    if(!bounds)throw Error('PDF surface missing');
    const center={clientX:bounds.x+bounds.width/2,clientY:bounds.y+bounds.height/2};
    const pageWidths=()=>viewer.locator('.pdf-page-slot').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().width));
    const baseWidths=await pageWidths();
    expect(baseWidths).toHaveLength(2);
    const before=Number(await surface.getAttribute('data-zoom-scale'));
    // Trigger a shallow actual touch recovery after the PDF is available,
    // then interrupt the live frame with its first wheel input.
    const focal=await surface.evaluate(target=>{
      const dialog=target.closest('dialog')!,card=dialog.querySelector<HTMLElement>(':scope > .modal-card')!;
      const r=target.getBoundingClientRect(),cx=r.x+r.width/2,cy=r.y+r.height/2;
      const dispatch=(type:string,half:number)=>{
        const event=new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(event,'touches',{value:type==='touchend'?[]:[
          {identifier:1,target,clientX:cx-half,clientY:cy},{identifier:2,target,clientX:cx+half,clientY:cy}
        ]});
        target.dispatchEvent(event);
      };
      dispatch('touchstart',80);dispatch('touchmove',66);dispatch('touchend',0);
      if(dialog.dataset.viewerMotion!=='settling')throw Error('Expected live recovery');
      const p=dialog.querySelector<HTMLElement>('.pdf-page-slot[data-page-number="1"]')!;
      const pr=p.getBoundingClientRect(),c=card.getBoundingClientRect();
      const matrix=new DOMMatrixReadOnly(getComputedStyle(card).transform);
      const scale=Math.hypot(matrix.a,matrix.b);
      const x=pr.left+pr.width*.62,y=pr.top+pr.height*.56;
      const py=c.y+c.height/2-matrix.f;
      const sample=()=>{const box=card.getBoundingClientRect(),css=getComputedStyle(card);return [box.x,box.y,box.width,box.height,Number(css.opacity)*100,parseFloat(css.borderRadius),Number(getComputedStyle(dialog,'::backdrop').opacity)*100];};
      const pose=sample();
      target.dispatchEvent(new WheelEvent('wheel',{clientX:x,clientY:y,ctrlKey:true,deltaY:-220,deltaMode:0,bubbles:true,cancelable:true}));
      return {clientX:x,clientY:y,settledY:py+(y-py-matrix.f)/scale,relY:.56,jump:Math.max(...sample().map((v,i)=>Math.abs(v-pose[i])))};
    });
    expect(focal.jump).toBeLessThanOrEqual(2);
    await expect.poll(async()=>Number(await surface.getAttribute('data-zoom-scale'))).toBeGreaterThan(before);
    await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
    await expect(surface).toHaveAttribute('data-fit-mode','manual');
    await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
    const zoomedWidths=await pageWidths();
    expect(zoomedWidths[0]/baseWidths[0]).toBeCloseTo(zoomedWidths[1]/baseWidths[1],2);
    await expect.poll(async()=>viewer.locator('.pdf-page-slot[data-page-number="1"]').evaluate((el,f)=>{
      const r=el.getBoundingClientRect();
      return Math.abs(r.top+r.height*f.relY-f.settledY);
    },focal)).toBeLessThanOrEqual(3);
    await viewer.getByRole('button',{name:'次',exact:false}).click();
    await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');
    // Navigation is now animated; wait for the actual second page rather
    // than merely the eagerly updated destination label.
    await expect.poll(()=>viewer.locator('.pdf-page-slot[data-page-number="2"]').evaluate(el=>{
      const sc=el.closest('.pdf-canvas-scroll')!;
      const ideal=sc.scrollTop+el.getBoundingClientRect().top-sc.getBoundingClientRect().top-parseFloat(getComputedStyle(sc).paddingTop);
      return Math.abs(sc.scrollTop-Math.min(sc.scrollHeight-sc.clientHeight,Math.max(0,ideal)));
    })).toBeLessThanOrEqual(3);
    // In one pinch, shrink the zoomed page through 100% to 85% of the
    // outer viewer and release. A shallow recovery must retain page 2.
    const zoom=Number(await surface.getAttribute('data-zoom-scale'))/100;
    await surface.evaluate((target,ratio)=>{
      const r=target.getBoundingClientRect(),cx=r.x+r.width/2,cy=r.y+r.height/2;
      const dispatch=(type:string,half:number)=>{
        const event=new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(event,'touches',{value:type==='touchend'?[]:[
          {identifier:1,target,clientX:cx-half,clientY:cy},{identifier:2,target,clientX:cx+half,clientY:cy}
        ]});
        target.dispatchEvent(event);
      };
      dispatch('touchstart',80);dispatch('touchmove',80*.85/ratio);dispatch('touchend',0);
    },zoom);
    await expect(viewer).toBeVisible();
    await expect(viewer).toHaveAttribute('data-viewer-motion','settling');
    // A fresh wheel during recovery must also be accepted without waiting,
    // and the visible PDF page must survive both gestures.
    const recovery=await surface.boundingBox();
    if(!recovery)throw Error('missing recovering PDF surface');
    await surface.dispatchEvent('wheel',{clientX:recovery.x+recovery.width*.55,clientY:recovery.y+recovery.height*.6,ctrlKey:true,deltaY:-220,deltaMode:0,bubbles:true,cancelable:true});
    await expect(surface).toHaveAttribute('data-fit-mode','manual');
    await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
    await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
    await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');
    await surface.dispatchEvent('wheel',{...center,ctrlKey:true,deltaY:2000,deltaMode:0,bubbles:true,cancelable:true});
    await expect(surface).toHaveAttribute('data-zoom-scale','100');
    await expect(surface).toHaveAttribute('data-fit-mode','auto');
    await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');
    // An already visited PDF has cached assets and page data. Reopen it
    // and inject the first physical wheel event during actual opening.
    await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(viewer).toHaveCount(0);
    const opening=await page.evaluate(()=>new Promise<{accepted:boolean;jump:number}>(resolve=>{
      const link=Array.from(document.querySelectorAll<HTMLElement>('.workspace-file-link')).find(el=>el.textContent?.includes('pages.pdf'))!;
      // This is separate from the unmodified-clock frame tests. Hold the
      // opening controller after its first painted frame to guarantee an
      // early input even when PDF worker setup outlasts the entrance.
      const raf=window.requestAnimationFrame.bind(window);
      let first=false;
      const queued:FrameRequestCallback[]=[];
      window.requestAnimationFrame=(callback)=>{
        const signature=Function.prototype.toString.call(callback);
        if(signature.includes('520')&&signature.includes('48')&&signature.includes('requestAnimationFrame')){
          if(first)return raf(()=>{queued.push(callback)});
          first=true;
        }
        return raf(callback);
      };
      const restore=()=>{window.requestAnimationFrame=raf;for(const callback of queued)raf(callback);};
      link.click();const start=performance.now();
      const frame=()=>{
        const dialog=document.querySelector<HTMLDialogElement>('dialog[aria-label="pages.pdf"]');
        const sc=dialog?.querySelector<HTMLElement>('.pdf-canvas-scroll');
        const card=dialog?.querySelector<HTMLElement>(':scope > .modal-card');
        if(first&&queued.length>0&&dialog?.dataset.viewerMotion==='settling'&&card&&sc&&sc.querySelector('.pdf-page-slot')){
          const r=sc.getBoundingClientRect(),before=card.getBoundingClientRect();
          sc.dispatchEvent(new WheelEvent('wheel',{clientX:r.x+r.width*.55,clientY:r.y+r.height*.6,ctrlKey:true,deltaY:-220,bubbles:true,cancelable:true}));
          const after=card.getBoundingClientRect();
          const accepted=Number(sc.dataset.zoomScale)>100||sc.dataset.zoomInteracting==='true';
          restore();
          resolve({accepted,jump:Math.max(Math.abs(after.x-before.x),Math.abs(after.y-before.y),Math.abs(after.width-before.width),Math.abs(after.height-before.height))});return;
        }
        if(performance.now()-start>5000){restore();resolve({accepted:false,jump:-1});return}
        requestAnimationFrame(frame);
      };requestAnimationFrame(frame);
    }));
    expect(opening.accepted,JSON.stringify(opening)).toBe(true);
    expect(opening.jump).toBeLessThanOrEqual(2);
    await expect.poll(async()=>Number(await surface.getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
  }finally{await app.cleanup()}
});

test('HTML viewport zoom has no recursive layout growth; SVG fit shares the full viewer stage',async({page})=>{
  const app=await setup([['example.html','<!doctype html><title>Viewport</title><p>Example document</p>'],['wide.svg',buildSyntheticSvg(1200,400)]]);
  try{
    await enter(page,app.baseUrl,true);
    const html=await open(page,'example.html');
    const sc=html.locator('.viewer-zoom-scroll');
    await expect(html.locator('iframe.html-sandbox-frame')).toBeVisible({timeout:20000});
    const frameBody=html.frameLocator('iframe.html-sandbox-frame').locator('body');
    await expect(frameBody).toContainText('Example document');
    const frameTouch=(type:string,span:number)=>frameBody.evaluate((body,{type,span})=>{
      const event=new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperty(event,'touches',{value:type==='touchcancel'||type==='touchend'?[]:[
        {identifier:1,target:body,clientX:100-span,clientY:100},
        {identifier:2,target:body,clientX:100+span,clientY:100},
      ]});
      body.dispatchEvent(event);
    },{type,span});
    await frameTouch('touchstart',40);
    await frameTouch('touchmove',80);
    await expect(sc).toHaveAttribute('data-zoom-interacting','true');
    await frameTouch('touchcancel',0);
    await expect(sc).toHaveAttribute('data-zoom-scale','100');
    await expect(sc).not.toHaveAttribute('data-zoom-interacting','true');
    // Sandboxed content may report pinch, but can never dismiss the parent.
    await frameTouch('touchstart',80);
    await frameTouch('touchmove',30);
    await frameTouch('touchend',0);
    await expect(html).toBeVisible();
    await expect(sc).toHaveAttribute('data-zoom-scale','100');
    const rect=await sc.boundingBox();
    if(!rect)throw Error('missing HTML viewport');
    const center={clientX:rect.x+rect.width/2,clientY:rect.y+rect.height/2};
    await sc.dispatchEvent('wheel',{...center,ctrlKey:true,deltaY:-220,deltaMode:0,bubbles:true,cancelable:true});
    await expect(sc).toHaveAttribute('data-fit-mode','manual');
    await expect(sc).not.toHaveAttribute('data-zoom-interacting','true');
    const geometry=()=>sc.evaluate(el=>{
      const stage=el.querySelector<HTMLElement>('.viewer-zoom-stage')!,inner=el.querySelector<HTMLElement>('.viewer-zoom-content-inner')!;
      const zoom=Number((el as HTMLElement).dataset.zoomScale)/100;
      return Math.max(Math.abs(inner.offsetHeight-el.clientHeight),Math.abs(stage.offsetHeight-el.clientHeight*zoom));
    });
    await expect.poll(geometry).toBeLessThanOrEqual(4);
    await sc.dispatchEvent('wheel',{...center,ctrlKey:true,deltaY:2000,deltaMode:0,bubbles:true,cancelable:true});
    await expect(sc).toHaveAttribute('data-fit-mode','auto');
    await close(html);
    const svg=await open(page,'wide.svg');
    await expect(svg.locator('.workspace-image-preview')).toBeVisible();
    await expect.poll(()=>svg.evaluate(root=>{
      const el=root.querySelector<HTMLElement>('.viewer-zoom-scroll')!,img=root.querySelector<HTMLImageElement>('.workspace-image-preview')!;
      const r=el.getBoundingClientRect(),i=img.getBoundingClientRect();
      if(!img.complete||!img.naturalWidth)return Infinity;
      return Math.max(Math.abs((r.left+r.width/2)-(i.left+i.width/2)),Math.abs((r.top+r.height/2)-(i.top+i.height/2)),el.scrollHeight-el.clientHeight,el.scrollWidth-el.clientWidth);
    })).toBeLessThanOrEqual(2);
  }finally{await app.cleanup()}
});

for (const theme of ['light', 'dark'] as const) {
  test(`PDF toolbar paints its labels and remains interactive (${theme})`, async ({page},testInfo) => {
    const app = await setup([['viewer.pdf', buildSyntheticPdf([{width:600,height:800},{width:600,height:800}])]]);
    try {
      await app.api.request('PATCH','/api/preferences',{theme,hapticFeedback:true,notifyOnResponse:false});
      await enter(page, app.baseUrl, true);
      const viewer = await open(page, 'viewer.pdf');
      const navigation = viewer.getByRole('button',{name:'ナビゲーション',exact:true});
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('1 / 2');
      await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
      // DOM visibility alone cannot detect glyphs covered by the button's own surface.
      // With every other pixel held constant, hiding only the text ink must change the image.
      for (const name of ['前','次','ナビゲーション']) {
        const button = viewer.locator('.pdf-viewer-toolbar').getByRole('button',{name,exact:true});
        const ink = await button.screenshot({animations:'disabled'});
        const withoutInk = await button.screenshot({animations:'disabled',style:'.pdf-viewer-toolbar button, .pdf-viewer-toolbar button * {-webkit-text-fill-color:transparent !important;}'});
        expect(ink.equals(withoutInk), name+' must paint visible label text').toBe(false);
      }
      await navigation.click();
      await expect(navigation).toHaveAttribute('aria-expanded','true');
      const panel=viewer.locator('.pdf-navigation-panel');
      await expect(panel).toBeVisible();
      await expect(navigation).toHaveAttribute('aria-controls',await panel.getAttribute('id')||'missing');
      await expect.poll(()=>panel.evaluate(el=>el.getAnimations().length)).toBe(0);
      await expect(panel.getByRole('radiogroup')).toHaveCount(0);
      await expect(panel.getByRole('searchbox')).toHaveCount(0);
      await expect(panel.getByRole('textbox',{name:'ページ本文'})).toHaveCount(0);
      await expect(panel.getByText('目次',{exact:true})).toHaveCount(0);
      await expect(panel.getByRole('button',{name:'閉じる',exact:true})).toHaveCount(0);
      await expect(panel.locator('.pdf-nav-thumbnail')).toHaveCount(2);
      await expect(panel.getByRole('button',{name:'ページ 1',exact:true})).toHaveAttribute('aria-pressed','true');
      await expect.poll(()=>panel.locator('canvas').evaluateAll(els=>els.every(el=>el.width===48&&el.height===64))).toBe(true);
      const dimensions=await panel.evaluate(el=>{
        const r=el.getBoundingClientRect();
        const thumbs=Array.from(el.querySelectorAll('.pdf-nav-thumbnail')).map(b=>{
          const rect=b.getBoundingClientRect(),c=b.querySelector('canvas')!.getBoundingClientRect();
          return {width:rect.width,height:rect.height,canvasWidth:c.width,canvasHeight:c.height,font:getComputedStyle(b.querySelector('span')!).fontSize};
        });
        return {height:r.height,thumbs};
      });
      expect(dimensions.height).toBeLessThanOrEqual(106);
      for(const thumb of dimensions.thumbs){
        expect(thumb.width).toBeGreaterThanOrEqual(44);
        expect(thumb.height).toBeGreaterThanOrEqual(44);
        expect(thumb.canvasWidth).toBeLessThanOrEqual(48);
        expect(thumb.canvasHeight).toBeLessThanOrEqual(64);
        expect(thumb.canvasWidth/thumb.canvasHeight).toBeCloseTo(.75,2);
        expect(thumb.font).toBe('12px');
      }
      await panel.screenshot({path:testInfo.outputPath('pdf-navigation.png')});
      await viewer.screenshot({path:testInfo.outputPath('pdf-viewer.png')});
      const jump=panel.getByRole('spinbutton',{name:'移動先ページ'});
      const move=panel.getByRole('button',{name:'移動',exact:true});
      await jump.fill('3');await expect(move).toBeDisabled();
      await jump.fill('2');await move.click();
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');
      await panel.getByRole('button',{name:'ページ 1',exact:true}).click();
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('1 / 2');
      await expect(jump).toBeVisible();
      await jump.fill('2');await jump.press('Enter');
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');
      await panel.getByRole('button',{name:'ページ 1',exact:true}).click();
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('1 / 2');
      await navigation.click();
      await expect(panel).toHaveCount(0);
      const pin=viewer.getByRole('button',{name:'位置指定',exact:true});
      await pin.click();
      await expect(viewer.getByRole('group',{name:'PDF の対象指定'})).toBeVisible();
      await viewer.getByRole('button',{name:'指定を終了',exact:true}).click();
      await expect(viewer.getByRole('group',{name:'PDF の対象指定'})).toHaveCount(0);
      await viewer.getByRole('button',{name:'次',exact:true}).click();
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');
      await viewer.getByRole('button',{name:'前',exact:true}).click();
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('1 / 2');
    } finally { await app.cleanup(); }
  });
}

test('PDF navigation keeps the real reading position throughout layout motion', async ({page},testInfo)=>{
  test.setTimeout(120_000);
  const app=await setup([['long.pdf',buildSyntheticPdf([
    {width:600,height:1200},{width:600,height:800},{width:600,height:1200},
    {width:600,height:800},{width:1200,height:600},{width:600,height:1200},
  ])]]);
  try{
    await enter(page,app.baseUrl,true);
    const viewer=await open(page,'long.pdf');
    const surface=viewer.locator('.pdf-canvas-scroll');
    const nav=viewer.getByRole('button',{name:'ナビゲーション',exact:true});
    const indicator=viewer.locator('.pdf-page-indicator');
    const panel=viewer.locator('.pdf-navigation-panel');
    await expect(indicator).toHaveText('1 / 6');
    await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
    const read=(num:number)=>surface.evaluate((sc,n)=>{
      const rect=sc.getBoundingClientRect(),slot=sc.querySelector('.pdf-page-slot[data-page-number="'+n+'"]')!.getBoundingClientRect();
      const padding=parseFloat(getComputedStyle(sc).paddingTop)||0;
      return {ratio:(rect.top+padding-slot.top)/slot.height,x:(rect.left+rect.width/2-slot.left)/slot.width,top:sc.scrollTop,left:sc.scrollLeft,height:sc.clientHeight,pageHeight:slot.height};
    },num);
    const position=async(num:number,ratio:number,x=.5)=>{
      await surface.evaluate((sc,{num,ratio,x})=>{
        sc.dispatchEvent(new WheelEvent('wheel',{deltaY:1,bubbles:true,cancelable:true}));
        const rect=sc.getBoundingClientRect(),slot=sc.querySelector('.pdf-page-slot[data-page-number="'+num+'"]')!.getBoundingClientRect();
        const padding=parseFloat(getComputedStyle(sc).paddingTop)||0;
        sc.scrollTo({top:sc.scrollTop+slot.top-rect.top-padding+ratio*slot.height,
          left:sc.scrollLeft+slot.left+x*slot.width-(rect.left+rect.width/2),behavior:'instant'});
      },{num,ratio,x});
      await expect(indicator).toHaveText(num+' / 6');
      await expect.poll(async()=>Math.abs((await read(num)).ratio-ratio)).toBeLessThanOrEqual(.02);
    };
    const transitions=[];
    const toggleTrace=async(num:number,atBottom=false,stallMs=0)=>{
      const data=await viewer.evaluate(async(root,{n,stallMs})=>{
        const sc=root.querySelector<HTMLElement>('.pdf-canvas-scroll')!,slot=sc.querySelector<HTMLElement>('.pdf-page-slot[data-page-number="'+n+'"]')!;
        const button=Array.from(root.querySelectorAll('button')).find(b=>b.textContent?.trim()==='ナビゲーション')!;
        const sample=()=>{
          const rect=sc.getBoundingClientRect(),s=slot.getBoundingClientRect(),p=root.querySelector('.pdf-navigation-panel');
          const padding=parseFloat(getComputedStyle(sc).paddingTop)||0;
          return {ratio:(rect.top+padding-s.top)/s.height,x:(rect.left+rect.width/2-s.left)/s.width,
            top:sc.scrollTop,left:sc.scrollLeft,height:sc.clientHeight,pageHeight:s.height,bottom:sc.scrollHeight-sc.clientHeight-sc.scrollTop,
            panel:p?.getBoundingClientRect().height??0,indicator:root.querySelector('.pdf-page-indicator')?.textContent,
            animating:!!p?.getAnimations().some(a=>a.playState==='running'||a.pending)};
        };
        const before=sample();button.click();
        if(stallMs){
          // Wait for the real flow animation to exist, then simulate a slow
          // frame without altering animation state, time, or rendering.
          const ready=performance.now();
          const running=()=>root.querySelector('.pdf-navigation-panel')?.getAnimations().some(a=>a.playState==='running'&&!a.pending);
          while(!running()&&performance.now()-ready<2000)
            await new Promise<void>(r=>requestAnimationFrame(()=>r()));
          if(!running())throw Error('Layout motion did not start');
          const stallStart=performance.now();
          while(performance.now()-stallStart<stallMs){/* simulate renderer pressure */}
        }
        const frames=[];let stable=0;
        const started=performance.now();
        while(performance.now()-started<5000&&stable<3){
          await new Promise<void>(r=>requestAnimationFrame(()=>r()));
          const curr=sample(),prev=frames.at(-1);
          stable=!curr.animating&&prev&&curr.height===prev.height&&curr.pageHeight===prev.pageHeight?stable+1:0;
          frames.push(curr);
        }
        return {before,frames,after:sample()};
      },{n:num,stallMs});
      transitions.push({num,...data});
      expect(data.after.indicator).toBe(num+' / 6');
      expect(data.after.animating).toBe(false);
      expect(Math.abs(data.after.panel-(data.before.panel>0?0:101))).toBeLessThanOrEqual(1);
      const delta=Math.max(...data.frames.map(f=>Math.abs(f.ratio-data.before.ratio)));
      console.log('PDF_ANCHOR_TRACE',JSON.stringify({num,atBottom,before:data.before,after:data.after,delta,panels:data.frames.map(f=>f.panel)}));
      if(atBottom)expect(Math.abs(data.after.bottom)).toBeLessThanOrEqual(2);
      else{
        expect(Math.abs(data.after.ratio-data.before.ratio)).toBeLessThanOrEqual(.02);
        expect(delta).toBeLessThanOrEqual(.04);
      }
      const full=Math.max(data.before.panel,data.after.panel);
      expect(data.frames.some(f=>f.panel>1&&f.panel<full-1)).toBe(true);
      const sizes=[data.before,...data.frames,data.after];
      const direction=data.after.panel>data.before.panel?1:-1;
      for(let i=1;i<sizes.length;i++){
        expect(direction*(sizes[i].panel-sizes[i-1].panel)).toBeGreaterThanOrEqual(-1);
        // The panel's own collapsing dimensions own the entire viewer layout,
        // including the end. A flex gap must not suddenly disappear.
        expect(Math.abs(sizes[i].height+sizes[i].panel-(data.before.height+data.before.panel))).toBeLessThanOrEqual(2);
      }
      expect(data.frames.every(f=>f.indicator===num+' / 6')).toBe(true);
      expect(data.frames.some(f=>f.height!==data.before.height)).toBe(true);
      return data;
    };
    for(const num of [1,3]){
      await position(num,.25);
      const before=await read(num);
      await toggleTrace(num,false,num===3?260:0);await toggleTrace(num);
      const after=await read(num);
      expect(Math.abs(after.top-before.top)).toBeLessThanOrEqual(2);
      expect(Math.abs(after.height-before.height)).toBeLessThanOrEqual(2);
    }
    // A new page selection must win if the panel closes during its smooth jump.
    await nav.click();await expect(panel).toBeVisible();
    await panel.getByRole('button',{name:'ページ 4',exact:true}).click();
    await nav.click();
    await expect(panel).toHaveCount(0);
    await expect(indicator).toHaveText('4 / 6');
    await expect.poll(async()=>Math.abs((await read(4)).ratio)).toBeLessThanOrEqual(.02);
    // Manual zoom on a landscape page makes both axes scrollable.
    await viewer.getByRole('button',{name:'次',exact:true}).click();
    await expect(indicator).toHaveText('5 / 6');
    await expect.poll(async()=>Math.abs((await read(5)).ratio)).toBeLessThanOrEqual(.02);
    await surface.evaluate(sc=>{
      const r=sc.getBoundingClientRect();
      sc.dispatchEvent(new WheelEvent('wheel',{clientX:r.left+r.width/2,clientY:r.top+r.height/2,ctrlKey:true,deltaY:-700,deltaMode:0,bubbles:true,cancelable:true}));
    });
    await expect(surface).toHaveAttribute('data-fit-mode','manual');
    await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
    await position(5,.25,.65);
    const manual=await read(5);
    await toggleTrace(5);await toggleTrace(5);
    const afterManual=await read(5);
    expect(Math.abs(afterManual.x-manual.x)).toBeLessThanOrEqual(.02);
    expect(Math.abs(afterManual.left-manual.left)).toBeLessThanOrEqual(2);
    expect(Math.abs(afterManual.top-manual.top)).toBeLessThanOrEqual(2);
    // Rapid reversal and explicit reading input must invalidate the old anchor.
    await nav.click();await nav.click();await nav.click();
    await position(3,.25);
    await expect(panel).toBeVisible();
    await expect.poll(()=>panel.evaluate(el=>el.getAnimations().length)).toBe(0);
    await toggleTrace(3);
    await expect(indicator).toHaveText('3 / 6');
    await surface.evaluate(sc=>{
      sc.dispatchEvent(new WheelEvent('wheel',{deltaY:1,bubbles:true,cancelable:true}));
      sc.scrollTop=sc.scrollHeight-sc.clientHeight;
    });
    await expect(indicator).toHaveText('6 / 6');
    await toggleTrace(6,true);await toggleTrace(6,true);
    await testInfo.attach('pdf-reading-position' ,{body:JSON.stringify(transitions),contentType:'application/json'});
  }finally{await app.cleanup();}
});

test('PDF navigation paced collapse yields to pinch and respects immediate motion completion',async({page})=>{
  const app=await setup([['motion.pdf',buildSyntheticPdf([{width:600,height:1200},{width:600,height:1200}])]]);
  try{
    await enter(page,app.baseUrl,true);
    const viewer=await open(page,'motion.pdf');
    const surface=viewer.locator('.pdf-canvas-scroll'),panel=viewer.locator('.pdf-navigation-panel');
    const nav=viewer.getByRole('button',{name:'ナビゲーション',exact:true});
    await expect(viewer.locator('.pdf-page-indicator')).toHaveText('1 / 2');
    await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
    const held=await surface.evaluate(async(target)=>{
      const root=target.closest('dialog')!;
      const button=Array.from(root.querySelectorAll('button')).find(b=>b.textContent?.trim()==='ナビゲーション')!;
      const frame=()=>new Promise<void>(r=>requestAnimationFrame(()=>r()));
      button.click();
      const began=performance.now();
      let panel=root.querySelector<HTMLElement>('.pdf-navigation-panel');
      while(!panel?.getAnimations().length&&performance.now()-began<1200){await frame();panel=root.querySelector<HTMLElement>('.pdf-navigation-panel');}
      const a=panel?.getAnimations()[0];
      if(!panel||!a)throw Error('Expected real open navigation motion');
      const r=target.getBoundingClientRect(),cx=r.x+r.width/2,cy=r.y+r.height/2;
      const gesture=(type:string,half:number)=>{
        const event=new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(event,'touches',{value:type==='touchend'?[]:[
          {identifier:1,target,clientX:cx-half,clientY:cy},
          {identifier:2,target,clientX:cx+half,clientY:cy}
        ]});
        target.dispatchEvent(event);
      };
      gesture('touchstart',80);gesture('touchmove',96);
      await frame();
      const paused=a.playState, before=panel.getBoundingClientRect().height;
      const samples=[];
      for(let i=0;i<3;i++){await frame();samples.push(panel.getBoundingClientRect().height);}
      const pausedTime=a.currentTime;
      gesture('touchend',0);
      await frame();
      return {paused,before,samples,pausedTime,resumed:a.playState};
    });
    expect(held.paused).toBe('paused');
    expect(held.samples.every(height=>Math.abs(height-held.before)<=1)).toBe(true);
    expect(held.resumed).not.toBe('paused');
    await expect.poll(()=>panel.evaluate(el=>el.getAnimations().length)).toBe(0);
    await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
    // The document visibility event is simulated in the headless browser;
    // it must complete the actual in-flight motion without seeking it.
    await viewer.evaluate(async(root)=>{
      const button=Array.from(root.querySelectorAll('button')).find(b=>b.textContent?.trim()==='ナビゲーション')!;
      button.click();
      const start=performance.now();
      while(!root.querySelector('.pdf-navigation-panel')?.getAnimations().length&&performance.now()-start<1000)
        await new Promise<void>(r=>requestAnimationFrame(()=>r()));
      if(!root.querySelector('.pdf-navigation-panel')?.getAnimations().length)throw Error('Expected real close navigation motion');
      const previous=Object.getOwnPropertyDescriptor(document,'hidden');
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      try{document.dispatchEvent(new Event('visibilitychange'));}
      finally{if(previous)Object.defineProperty(document,'hidden',previous);else Reflect.deleteProperty(document,'hidden');}
    });
    await expect(panel).toHaveCount(0);
    await page.emulateMedia({reducedMotion:'reduce'});
    await nav.click();await expect(panel).toBeVisible();
    await expect.poll(()=>panel.evaluate(el=>el.getAnimations().length)).toBe(0);
    await nav.click();await expect(panel).toHaveCount(0);
  }finally{await app.cleanup();}
});

for (const legacy of [false, true]) {
  test(`PDF without positional editing keeps its normal chat composer and draft (${legacy ? 'unversioned' : 'versioned'})`, async ({page}) => {
    const app = await setup([['no-pin.pdf',buildSyntheticPdf([{width:600,height:800}])]]);
    try {
      // Same capability contract as the deployed demonstration's PDFs.
      await page.route('**/api/files/*/capabilities',route=>route.fulfill({json:{
        format:'pdf',directEditUiSupported:false,targetPinSupported:false,operations:[]
      }}));
      // Simulate opening an older REST record without a newer v1 WebSocket
      // replay replacing it. The versioned case exercises the live socket.
      if (legacy) await page.routeWebSocket('**/api/ws*',()=>{});
      if (legacy) await page.route('**/api/chats/'+app.chatId,async route=>{
        const response = await route.fetch();
        const detail = await response.json();
        for (const artifact of detail.artifacts) delete artifact.revision;
        await route.fulfill({response,json:detail});
      });
      await enter(page,app.baseUrl,true);
      const viewer = await open(page,'no-pin.pdf');
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('1 / 1');
      const composer = viewer.getByRole('textbox',{name:'依頼内容'});
      await expect(composer).toBeVisible();
      await expect(viewer.getByRole('button',{name:'位置指定'})).toHaveCount(0);
      await composer.fill('このPDFの要点は？');
      const surface = viewer.locator('.pdf-page-slot').first();
      await surface.click({position:{x:40,y:40}});
      await expect(composer).toBeHidden();
      await expect(viewer.getByRole('button',{name:'ナビゲーション',exact:true})).toBeVisible();
      await surface.click({position:{x:40,y:40}});
      await expect(composer).toHaveValue('このPDFの要点は？');
      await viewer.getByRole('button',{name:'下書きへ',exact:true}).click();
      await expect(viewer).toHaveCount(0);
      await expect(page.locator('.chat-view textarea').first()).toHaveValue(`【no-pin.pdf${legacy ? '' : ' / v1'}】 このPDFの要点は？`);
    } finally { await app.cleanup(); }
  });
}
