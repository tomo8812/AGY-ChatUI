import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  OPENUI_ACP_STREAM_CHUNKS, OPENUI_ACP_STREAM_GATES, OPENUI_ACP_STREAM_PROMPT,
  OPENUI_HEAVY_STREAM_CHUNKS, OPENUI_HEAVY_STREAM_CODE, OPENUI_HEAVY_STREAM_GATES, OPENUI_HEAVY_STREAM_PROMPT,
} from '../server/tests/fixtures/openui-acp-stream.js';
import { nativeProgramBudget } from '../web/src/components/openui/nativeProgramBudget';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

for (const outcome of ['completed', 'cancelled'] as const) {
  test(`OpenUI Lang from ACP: ${outcome} stream keeps source and scopes actions`, async ({ page, browser }, info) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const username = `openui_lang_${outcome}`;
      const user = await registerAndSeedAgy(server, username);
      const created = await user.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'OpenUI ACP stream' });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      const { workspaceDir } = server.ctx.db.getChat(user.userId, chatId)!;
      const assistant = () => server.ctx.db.listMessages(user.userId, chatId).find(message => message.role === 'assistant');
      const writes: string[] = [];
      const external: string[] = [];
      const pageErrors: string[] = [];
      const wireFrames: string[] = [];
      page.on('websocket', socket => socket.on('framereceived', frame => wireFrames.push(String(frame.payload))));
      const userAgent = await page.evaluate(() => navigator.userAgent);
      const messageEndpoint = '/api/chats/' + chatId + '/messages';
      const artifactEndpoint = '/api/chats/' + chatId + '/artifacts';
      const chatUrl = server.baseUrl + '/?chatId=' + chatId;
      const view = (p: Page) => p.locator('[data-native-openui]');
      const action = (p: Page) => view(p).getByRole('button', { name: '確認に進む', exact: true });

      async function open(p: Page) {
        p.on('pageerror', error => pageErrors.push(error.message));
        p.on('request', req => {
          const url = new URL(req.url());
          if (req.method() === 'POST' && (url.pathname === messageEndpoint || url.pathname === artifactEndpoint)) {
            writes.push(url.pathname);
          }
        });
        await p.route(url => /^https?:$/.test(url.protocol) && url.origin !== server.baseUrl, route => {
          external.push(route.request().url());
          return route.abort();
        });
        await p.goto(chatUrl);
        await p.getByLabel('ユーザー名').fill(username);
        await p.getByLabel('パスワード').fill('password123');
        await p.getByRole('button', { name: 'ログイン', exact: true }).click();
        await expect(p.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
      }

      await open(page);
      await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(OPENUI_ACP_STREAM_PROMPT);
      await page.getByRole('button', { name: '送信', exact: true }).click();
      await expect.poll(() => wireFrames.some(frame => frame.includes('extra = Bu'))).toBe(true);
      await expect(page.getByText('OpenUI の前の段落 🧭', { exact: true })).toBeVisible();
      await expect(view(page).getByText('途中から見える内容', { exact: true })).toBeVisible();
      await expect(view(page).locator('[inert]')).toHaveCount(1);
      await expect(action(page)).toHaveCount(0);
      await expect(page.getByText('OpenUI の後の段落。', { exact: true })).toHaveCount(0);

      if (outcome === 'completed') {
        await fs.writeFile(path.join(workspaceDir, OPENUI_ACP_STREAM_GATES[0]), '');
        await expect.poll(() => wireFrames.some(frame => frame.includes('OpenUI の後の段落。'))).toBe(true);
        await expect(page.getByText('OpenUI の後の段落。', { exact: true })).toBeVisible();
        // A visually rendered control doesn't become operable before ACP ends the turn.
        const beforeCompletion = view(page).locator('[inert] button').filter({hasText: '確認に進む'});
        await expect(beforeCompletion).toBeVisible();
        expect(await beforeCompletion.evaluate((button: HTMLButtonElement) => {
          button.focus();
          return document.activeElement === button;
        })).toBe(false);
        await beforeCompletion.dispatchEvent('click');
        await expect(view(page).getByRole('group', { name: '操作の確認' })).toHaveCount(0);
        expect(writes).toEqual([messageEndpoint]);
        await fs.writeFile(path.join(workspaceDir, OPENUI_ACP_STREAM_GATES[1]), '');
        await expect.poll(() => assistant()?.status).toBe('completed');
      } else {
        await page.getByRole('button', { name: '生成を停止', exact: true }).click();
        await expect.poll(() => assistant()?.status).toBe('cancelled');
        expect(assistant()?.contentText).toBe(OPENUI_ACP_STREAM_CHUNKS[0]);
      }

      const fresh = await browser.newContext({
        viewport: page.viewportSize()!,
        userAgent,
        isMobile: info.project.name === 'iphone-webkit',
        hasTouch: info.project.name === 'iphone-webkit',
        serviceWorkers: 'block',
      });
      try {
        const reopened = await fresh.newPage();
        await open(reopened);
        if (outcome === 'completed') {
          await expect(reopened.getByText('OpenUI の後の段落。', { exact: true })).toBeVisible();
          await expect(view(reopened).getByText('途中から見える内容', { exact: true })).toBeVisible();
          await expect(view(reopened).locator('[inert]')).toHaveCount(0);
          await action(reopened).click();
          const preview = view(reopened).getByRole('group', { name: '操作の確認' });
          await expect(preview.locator('pre')).toHaveText('確認専用の本文');
          await expect(preview).not.toContainText('送らない内部値');
          await preview.getByRole('button', { name: 'キャンセル', exact: true }).click();
          expect(assistant()?.contentText).toBe(OPENUI_ACP_STREAM_CHUNKS.join(''));
        } else {
          await expect(reopened.getByText('OpenUI の前の段落 🧭', { exact: true })).toBeVisible();
          await expect(reopened.getByText('OpenUI の後の段落。', { exact: true })).toHaveCount(0);
          await expect(action(reopened)).toHaveCount(0);
          expect(assistant()?.contentText).toBe(OPENUI_ACP_STREAM_CHUNKS[0]);
        }
        if (process.env.AGY_QA_SCREENSHOTS === '1') {
          await reopened.screenshot({ path: info.outputPath(`native-stream-${outcome}.png`) });
        }
      } finally {
        await fresh.close();
      }

      expect(writes).toEqual([messageEndpoint]);
      expect(server.ctx.db.listArtifactsForChat(user.userId, chatId)).toHaveLength(0);
      expect(external).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await server.cleanup();
    }
  });
}

for (const outcome of ['completed', 'cancelled'] as const) {
  test(`OpenUI Lang heavy suffix: fusing verified prefix stops when ${outcome}`, async ({ page }, info) => {
    // This fixed, pure expression exceeds only the streaming processing
    // budget. It is admissible at completion and never invokes a tool.
    expect(nativeProgramBudget(OPENUI_HEAVY_STREAM_CODE, true).ok).toBe(false);
    expect(nativeProgramBudget(OPENUI_HEAVY_STREAM_CODE, false, {snapshot:{}}).ok).toBe(true);
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const username = `openui_heavy_${outcome}`;
      const user = await registerAndSeedAgy(server, username);
      const created = await user.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'OpenUIの段階表示' });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      const { workspaceDir } = server.ctx.db.getChat(user.userId, chatId)!;
      const assistant = () => server.ctx.db.listMessages(user.userId, chatId).find(message => message.role === 'assistant');
      const view = page.locator('[data-native-openui] .agy-openui-surface');
      const beginning = view.getByText('検証済みの途中表示', { exact: true });
      const ending = view.getByText('平均: 174.5', { exact: true });
      const outside: string[] = [];
      const errors: string[] = [];
      await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== server.baseUrl, route => {
        outside.push(route.request().url());
        return route.abort();
      });
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(server.baseUrl + '/?chatId=' + chatId);
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(OPENUI_HEAVY_STREAM_PROMPT);
      await page.getByRole('button', { name: '送信', exact: true }).click();
      await expect(beginning).toBeVisible();
      await expect(view).toHaveAttribute('data-openui-streaming', 'true');
      await expect(ending).toHaveCount(0);

      await fs.writeFile(path.join(workspaceDir, OPENUI_HEAVY_STREAM_GATES[0]), '');
      // The following paragraph comes from the same ACP update as the
      // long declaration; its actual visibility synchronizes with React paint.
      await expect(page.getByText('後続文まで受信しました。', { exact: true })).toBeVisible();
      await expect(beginning).toBeVisible();
      await expect(view).toHaveAttribute('data-openui-streaming', 'true');
      await expect(ending).toHaveCount(0);
      if (process.env.AGY_QA_SCREENSHOTS === '1') await page.screenshot({ path: info.outputPath('confirmed-prefix-retained.png') });

      if (outcome === 'completed') {
        await fs.writeFile(path.join(workspaceDir, OPENUI_HEAVY_STREAM_GATES[1]), '');
        await expect.poll(() => assistant()?.status).toBe('completed');
        await expect(view).toHaveAttribute('data-openui-streaming', 'false');
        await expect(ending).toBeVisible();
        await page.reload();
        await expect(ending).toBeVisible();
      } else {
        await page.getByRole('button', { name: '生成を停止', exact: true }).click();
        await expect.poll(() => assistant()?.status).toBe('cancelled');
        await expect(view).toHaveCount(0);
        await expect(page.getByText('後続文まで受信しました。', { exact: true })).toBeVisible();
        await page.reload();
        await expect(view).toHaveCount(0);
        await expect(page.getByText('後続文まで受信しました。', { exact: true })).toBeVisible();
      }
      expect(assistant()?.contentText).toBe(OPENUI_HEAVY_STREAM_CHUNKS.join(''));
      expect(outside).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await server.cleanup();
    }
  });
}
