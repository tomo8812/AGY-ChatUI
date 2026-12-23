import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('Query and Mutation replay explicit answer-local responses without writes or network', async ({ page }, info) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'openui_local_record';
    const user = await registerAndSeedAgy(server, username);
    const chat = await user.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '端末内の応答再生' });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    const source = [
      'root = Col([Text(readback.label), Text(effect.status), Button("記録を再生", Action([@Run(effect)]))])',
      'readback = Query("task.read", {name:"local"}, {label:"未接続の値"})',
      'effect = Mutation("task.update", {done:true})',
    ].join('\n');
    const messageId = 'native-local-record';
    server.ctx.db.createMessage({ id: messageId, chatId, userId: user.userId, role: 'assistant', contentText: source, status: 'completed' });

    const external: string[] = [];
    const writes: string[] = [];
    const errors: string[] = [];
    page.on('request', req => {
      const { pathname } = new URL(req.url());
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method()) || pathname === '/api/auth/login') return;
      // The ordinary chat shell refreshes quota on page load. Its measured
      // payload is independent of answer-local data and is not a UI write.
      if (req.method() === 'POST' && pathname === '/api/quota/refresh') {
        const body = req.postDataJSON() as { auto?: unknown; minAgeMs?: unknown };
        if (body.auto === true && body.minAgeMs === 10_000 && Object.keys(body).length === 2) return;
      }
      writes.push(req.method() + ' ' + pathname);
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== server.baseUrl, route => {
      external.push(route.request().url());
      return route.abort();
    });
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();

    const widget = page.locator('[data-native-openui]');
    const surface = widget.locator('.agy-openui-surface');
    const data = widget.locator('details.agy-openui-local-data');
    const detached = 'データ未接続（回答内の初期値を表示）';
    const ready = 'ローカルの応答データを使用中';
    await expect(surface.getByText('未接続の値', { exact: true })).toBeVisible();
    await expect(surface.getByText('idle', { exact: true })).toBeVisible();
    await expect(data.locator('summary')).toHaveText(detached);
    await data.locator('summary').click();
    const file = data.getByLabel('ローカルの応答 JSON');
    async function select(responses: {tool: string; arguments: object; result: unknown}[]) {
      await file.setInputFiles({ name: 'local-responses.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ responses })) });
    }
    await select([{ tool: 'a.different.tool', arguments: {}, result: { label: '表示しない値' } }]);
    await expect(data.getByRole('alert')).toBeVisible();
    await expect(data.locator('summary')).toHaveText(detached);
    await expect(surface.getByText('未接続の値', { exact: true })).toBeVisible();
    await select([
      { tool: 'task.read', arguments: { name: 'other' }, result: { label: '別の引数の値' } },
      { tool: 'task.read', arguments: { name: 'local' }, result: { label: '端末内の値' } },
      { tool: 'task.update', arguments: { done: true }, result: { updated: true } },
    ]);
    await expect(data.locator('summary')).toHaveText(ready);
    await expect(surface.getByText('端末内の値', { exact: true })).toBeVisible();
    await expect(surface.getByText('別の引数の値', { exact: true })).toHaveCount(0);
    await expect(surface.getByText('idle', { exact: true })).toBeVisible();
    const replay = surface.getByRole('button', { name: '記録を再生', exact: true });
    if (info.project.use.hasTouch) await replay.tap(); else await replay.click();
    await expect(surface.getByText('success', { exact: true })).toBeVisible();
    if (process.env.AGY_QA_SCREENSHOTS === '1') {
      await page.screenshot({ path: info.outputPath('local-query-and-mutation-success.png') });
    }
    await page.reload();
    await expect(data.locator('summary')).toHaveText(detached);
    await expect(surface.getByText('未接続の値', { exact: true })).toBeVisible();
    await expect(surface.getByText('idle', { exact: true })).toBeVisible();
    expect(server.ctx.db.getMessage(user.userId, messageId)?.contentText).toBe(source);
    expect(server.ctx.db.listArtifactsForChat(user.userId, chatId)).toEqual([]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally {
    await server.cleanup();
  }
});
