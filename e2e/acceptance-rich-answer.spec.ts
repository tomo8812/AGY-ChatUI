import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';

test('[R01] renders streamed ACP declarations, requires confirmation for effects, and reopens the saved answer', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const client = new TestApiClient(server.baseUrl);
    const username = 'r01_acceptance';
    const password = 'password123';
    const title = 'Proposal acceptance';
    const registration = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', { username, displayName: 'Acceptance User', password });
    expect(registration.status).toBe(201);
    const userId = registration.data.user.id;
    seedAuthenticatedMockProfile(server.ctx, userId);
    const creation = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    expect(creation.status).toBe(201);
    const chatId = creation.data.chat.id;
    const chat = server.ctx.db.getChat(userId, chatId)!;

    const messagePath = '/api/chats/' + chatId + '/messages';
    const artifactPath = '/api/chats/' + chatId + '/artifacts';
    const writes: string[] = [];
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname;
      if (req.method() === 'POST' && (pathname === messagePath || pathname === artifactPath)) writes.push(pathname);
    });

    let noteChildArrived!: () => void;
    const childArrived = new Promise<void>((resolve) => { noteChildArrived = resolve; });
    page.on('websocket', (ws) => {
      ws.on('framereceived', ({ payload }) => {
        if (String(payload).includes('r01-draft')) noteChildArrived();
      });
    });

    const chatUrl = new URL(server.baseUrl);
    chatUrl.searchParams.set('chatId', chatId);
    await page.goto(chatUrl.href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill(password);
    const loaded = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chats/' + chatId && res.request().method() === 'GET');
    await page.getByRole('button', { name: 'ログイン' }).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    await expect(page).toHaveURL(chatUrl.href);
    expect((await loaded).ok()).toBe(true);

    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill('[ACCEPTANCE_RICH_STREAM]');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const rich = page.locator('[data-rich-inline="true"]');
    await expect(page.getByText('Review the proposed note.', { exact: true })).toBeVisible();
    await expect(page.locator('[data-rich-pending="true"]')).toBeAttached();
    await expect(rich).toHaveCount(0);

    await fs.writeFile(path.join(chat.workspaceDir, '.r01-continue'), '');
    await childArrived;
    // The WebSocket has handed the finished child to the browser. Let that
    // update paint while the mock keeps its parent scope open.
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    await expect(page.locator('[data-rich-pending="true"]')).toBeAttached();
    await expect(page.locator('[data-rich-fallback]')).toHaveCount(0);
    await expect(rich).toHaveCount(0);
    await expect(page.getByLabel('Proposal', { exact: true })).toHaveCount(0);

    await fs.writeFile(path.join(chat.workspaceDir, '.r01-close-scope'), '');
    const proposal = rich.getByLabel('Proposal', { exact: true });
    await expect(proposal).toHaveValue('Initial proposal');
    await expect(page.getByText('End of proposal.', { exact: true })).toHaveCount(0);
    await expect(page.getByText('<ui:button label="Escaped example" />', { exact: true })).toBeVisible();
    await expect(page.locator('pre code').filter({ hasText: '<ui:button label="Fenced example" />' })).toBeVisible();
    await expect(rich).toHaveCount(1);
    await expect(page.getByRole('button', { name: /Escaped example|Fenced example/ })).toHaveCount(0);

    await fs.writeFile(path.join(chat.workspaceDir, '.r01-finish'), '');
    await expect(page.getByText('End of proposal.', { exact: true })).toBeVisible();
    const messages = () => server.ctx.db.listMessages(userId, chatId);
    await expect.poll(() => messages().find((m) => m.role === 'assistant')?.status).toBe('completed');
    const answer = messages().find((m) => m.role === 'assistant')!;
    expect(answer.contentText).toContain('<ui state=');
    expect(answer.contentText).toContain('End of proposal.');
    const corrected = 'Proposal revised locally';
    await proposal.fill(corrected);
    await expect(proposal).toHaveValue(corrected);

    async function decide(button: string, accept: boolean, expected: string) {
      const confirmation = page.waitForEvent('dialog');
      const click = rich.getByRole('button', { name: button, exact: true }).click();
      const dialog = await confirmation;
      const shown = dialog.message();
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      await click;
      expect(shown).toContain(expected);
    }
    await decide('Send proposal', false, corrected);
    await decide('Save proposal', false, 'proposal.md');
    expect(writes).toEqual([messagePath]);
    expect(messages().filter((m) => m.role === 'user')).toHaveLength(1);
    expect(server.ctx.db.listArtifactsForChat(userId, chatId)).toHaveLength(0);

    const sent = page.waitForResponse((res) => new URL(res.url()).pathname === messagePath && res.request().method() === 'POST');
    await decide('Send proposal', true, corrected);
    expect((await sent).ok()).toBe(true);
    await expect.poll(() => messages().filter((m) => m.role === 'user').map((m) => m.contentText)).toEqual(['[ACCEPTANCE_RICH_STREAM]', corrected]);
    expect(writes).toEqual([messagePath, messagePath]);

    await page.reload();
    await expect(page.locator('.header-bar')).toBeVisible();
    await expect(page.getByText('Review the proposed note.', { exact: true })).toBeVisible();
    await expect(proposal).toHaveValue('Initial proposal');
    expect(messages().find((m) => m.id === answer.id)?.contentText).toBe(answer.contentText);
    expect(writes).toEqual([messagePath, messagePath]);
    await proposal.fill(corrected);
    const saved = page.waitForResponse((res) => new URL(res.url()).pathname === artifactPath && res.request().method() === 'POST');
    await decide('Save proposal', true, 'proposal.md');
    expect((await saved).status()).toBe(201);
    const artifacts = server.ctx.db.listArtifactsForChat(userId, chatId);
    expect(artifacts.map((a) => a.filename)).toEqual(['proposal.md']);
    const readback = await client.request<string>('GET', '/api/files/' + artifacts[0].id + '/content');
    expect(readback.status).toBe(200);
    expect(readback.data).toBe(corrected);
    expect(writes).toEqual([messagePath, messagePath, artifactPath]);

  } finally {
    await server.cleanup();
  }
});

test('[R01] progressively updates bar and pie charts without exposing ACP declarations', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const client = new TestApiClient(server.baseUrl);
    const username = 'r01_charts';
    const password = 'password123';
    const registration = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username, displayName: 'Chart QA', password,
    });
    expect(registration.status).toBe(201);
    const { id: userId } = registration.data.user;
    seedAuthenticatedMockProfile(server.ctx, userId);
    const creation = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Chart generation QA' });
    expect(creation.status).toBe(201);
    const chatId = creation.data.chat.id;
    const { workspaceDir } = server.ctx.db.getChat(userId, chatId)!;
    const gate = (stage: string) => fs.writeFile(path.join(workspaceDir, '.chart-' + stage), '');
    const chatUrl = new URL(server.baseUrl);
    chatUrl.searchParams.set('chatId', chatId);
    await page.goto(chatUrl.href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill(password);
    await page.getByRole('button', { name: 'ログイン' }).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill('[ACCEPTANCE_CHART_STREAM]');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const answer = page.locator('.assistant-markdown');
    const charts = answer.locator('figure.rich-chart');
    const pending = '#root [data-rich-pending="true"]';
    const streamButton = page.getByRole('button', { name: /^(生成を停止|待機を取り消す)$/ });
    await expect(page.locator(pending)).toBeAttached();
    await expect(answer).not.toContainText('<');
    await gate('first');
    await expect(charts).toHaveCount(2);
    await expect(charts.first().locator('svg')).toContainText('火');
    const chartBefore = await charts.first().elementHandle();
    await gate('partial');
    await expect(page.locator(pending)).toBeAttached();
    await expect(answer).not.toContainText('streamKey');
    await expect(charts.first().locator('svg')).not.toContainText('水');
    await gate('revise');
    await expect(charts.first().locator('svg')).toContainText('水');
    // An off-screen heavy chart preserves its last rendered frame and
    // stops subscribing. Bringing it into view must reveal the new slice
    // while generation is still paused at the next gate.
    const pie = charts.last();
    await pie.scrollIntoViewIfNeeded();
    await expect(pie.locator('[data-rich-chart-mark="slice"]')).toHaveCount(3);
    await expect(pie).toContainText('水');
    await expect(charts).toHaveCount(2);
    expect(await charts.first().evaluate((figure, old) => figure === old, chartBefore)).toBe(true);
    await expect(streamButton).toBeVisible();
    await gate('finish');
    await expect(answer).toContainText('確認できた分は以上です。');
    await expect.poll(() => server.ctx.db.listMessages(userId, chatId).find(message => message.role === 'assistant')?.status).toBe('completed');
    await page.reload();
    await expect(charts).toHaveCount(2);
    await expect(charts.first().locator('svg')).toContainText('水');
    await expect(answer).not.toContainText('streamKey');
  } finally {
    await server.cleanup();
  }
});

test('[R01] keeps a streamed time-series line in place through an invalid revision and reload', async ({ page, hasTouch }, info) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const client = new TestApiClient(server.baseUrl);
    const username = 'r01_line';
    const password = 'password123';
    const registration = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username, displayName: 'Line QA', password,
    });
    expect(registration.status).toBe(201);
    const { id: userId } = registration.data.user;
    seedAuthenticatedMockProfile(server.ctx, userId);
    const creation = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Line acceptance' });
    expect(creation.status).toBe(201);
    const { id: chatId } = creation.data.chat;
    const { workspaceDir } = server.ctx.db.getChat(userId, chatId)!;
    const gate = (stage: 'first' | 'partial' | 'revise' | 'invalid' | 'finish') =>
      fs.writeFile(path.join(workspaceDir, '.line-' + stage), '');
    const chatUrl = new URL(server.baseUrl);
    const messagePath = '/api/chats/' + chatId + '/messages';
    const prompt = '[ACCEPTANCE_LINE_STREAM]';
    chatUrl.searchParams.set('chatId', chatId);
    await page.goto(chatUrl.href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill(password);
    const loaded = page.waitForResponse(response => response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/chats/' + chatId);
    await page.getByRole('button', { name: 'ログイン' }).click();
    expect((await loaded).ok()).toBe(true);

    // Track browser-initiated writes after setup, including the one user send.
    const writes: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      const method = request.method();
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return;
      // Account startup may refresh its independent quota cache on reload.
      if (url.origin === chatUrl.origin && method === 'POST' && url.pathname === '/api/quota/refresh') return;
      writes.push(method + ' ' + url.pathname);
    });
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(prompt);
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const answer = page.locator('.assistant-markdown');
    const figure = answer.locator('figure.rich-chart');
    const plot = figure.locator('svg');
    const points = plot.locator('[data-rich-chart-mark="dot"]');
    const pathForCount = plot.locator('[data-chart-series-line="count"]');
    const pending = answer.locator('[data-rich-pending="true"]');
    const readout = figure.getByLabel('グラフの値');
    const axes = figure.getByLabel('軸と単位');
    const fallback = answer.getByText('グラフを更新できなかったため、直前の表示を残しています。');
    const expectTitleAndAxes = async () => {
      await expect(figure).toHaveAccessibleName('日別の観測数');
      await expect(axes).toContainText('横軸 観測日');
      await expect(axes).toContainText('縦軸 観測数 (件)');
    };
    const expectNoSource = async () => {
      await expect(answer).not.toContainText(/<ui:chart|streamKey|series=|xAxis=/);
    };
    const tapSecondPoint = async () => {
      // An edge point may share its pixel with a grid line. A real tap
      // still reaches the SVG's nearby-point handler even if the grid wins.
      const bounds = await points.nth(1).boundingBox();
      expect(bounds).not.toBeNull();
      await page.touchscreen.tap(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    };

    await expect(answer.getByText('途中までに確認できた観測数です。', { exact: true })).toBeVisible();
    await expect(figure).toHaveCount(0);
    await gate('first');
    await expect(figure).toHaveCount(1);
    await figure.scrollIntoViewIfNeeded();
    await expectTitleAndAxes();
    await expect(points).toHaveCount(2);
    await expect(pathForCount).toHaveCount(1);
    const initialFigure = await figure.elementHandle();
    if (hasTouch) await tapSecondPoint(); else await plot.press('End');
    await expect(readout).toContainText('件数 · 12/14');
    await expect(readout).toContainText('20 件');
    await expectNoSource();

    await gate('partial');
    await expect(pending).toBeAttached();
    await expect(figure).toHaveCount(1);
    await expect(points).toHaveCount(2);
    await expect(readout).toContainText('20 件');
    await expectNoSource();

    await gate('revise');
    await expect(pending).toHaveCount(0);
    await expect(figure).toHaveCount(1);
    await expect(points).toHaveCount(3);
    expect(await figure.evaluate((element, initial) => element === initial, initialFigure)).toBe(true);
    await expect(pathForCount).toHaveCount(1);
    await expect(readout).toContainText('件数 · 12/14');
    await expect(readout).toContainText('22 件');
    await expectTitleAndAxes();
    await expectNoSource();

    await gate('invalid');
    await expect(fallback).toBeVisible();
    await expect(figure).toHaveCount(1);
    await expect(points).toHaveCount(3);
    expect(await figure.evaluate((element, initial) => element === initial, initialFigure)).toBe(true);
    await expect(readout).toContainText('22 件');
    await expect(answer).not.toContainText('採用しない観測値');
    await expectNoSource();

    await gate('finish');
    await expect(answer.getByText('確認できた観測は以上です。', { exact: true })).toBeVisible();
    const messages = () => server.ctx.db.listMessages(userId, chatId);
    await expect.poll(() => messages().find(message => message.role === 'assistant')?.status).toBe('completed');
    await expect(figure).toHaveCount(1);
    await expect(points).toHaveCount(3);
    await expect(readout).toContainText('22 件');
    await initialFigure.dispose();

    await page.reload();
    await expect(figure).toHaveCount(1);
    await figure.scrollIntoViewIfNeeded();
    await expectTitleAndAxes();
    await expect(points).toHaveCount(3);
    if (hasTouch) await tapSecondPoint();
    else {
      await plot.press('Home');
      await plot.press('ArrowRight');
    }
    await expect(readout).toContainText('件数 · 12/14');
    await expect(readout).toContainText('22 件');
    await expect(fallback).toBeVisible();
    await expectNoSource();
    expect(messages().filter(message => message.role === 'user').map(message => message.contentText)).toEqual([prompt]);
    expect(server.ctx.db.listArtifactsForChat(userId, chatId)).toHaveLength(0);
    expect(writes).toEqual(['POST ' + messagePath]);
    await figure.screenshot({ path: info.outputPath('streamed-time-series-line.png'), animations: 'disabled' });
  } finally {
    await server.cleanup();
  }
});
