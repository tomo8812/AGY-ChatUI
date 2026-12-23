import { expect, test } from '@playwright/test';
import { DECLARATIVE_UI_NODE_TYPES, parseDeclarativeUiBlock } from '../shared/rich-declarative-parser.js';
import { richCatalogChildren, richCatalogMarkdown } from './fixtures/richComponentCatalog';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('the saved assistant Markdown entry preserves and renders the complete V1 catalog', async ({ page }, info) => {
  test.setTimeout(90_000);
  const parsed = parseDeclarativeUiBlock(richCatalogMarkdown);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  const types = new Set<string>();
  function visit(value: unknown) {
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (DECLARATIVE_UI_NODE_TYPES.has(record.type as never)) types.add(String(record.type));
    for (const child of Object.values(record)) visit(child);
  }
  visit(parsed.document);
  expect([...types].sort()).toEqual([...DECLARATIVE_UI_NODE_TYPES].sort());
  expect(types.size).toBe(56);

  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'openui_legacy_catalog';
    const user = await registerAndSeedAgy(server, username);
    const chat = await user.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '旧UIの全種類' });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    const {artifact}=await server.ctx.artifactService.createArtifact({userId:user.userId,scopeKind:'chat',chatId,relPath:'catalog.md',content:Buffer.from('catalog fixture'),actorKind:'user',actorId:user.userId});
    const catalogMarkdown=richCatalogMarkdown.replaceAll('fixture-artifact',artifact.id);
    const source = '56種の前の本文\n\n' + catalogMarkdown + '\n\n56種の後ろの本文';
    const messageId = 'legacy-all-types';
    server.ctx.db.createMessage({ id: messageId, chatId, userId: user.userId, role: 'assistant', contentText: source, status: 'completed' });
    const external: string[] = [];
    const writes: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => {
      const { pathname } = new URL(req.url());
      if (req.method() === 'POST' && ['/api/chats/' + chatId + '/messages', '/api/chats/' + chatId + '/artifacts'].includes(pathname)) writes.push(pathname);
    });
    await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== server.baseUrl, route => {
      external.push(route.request().url());
      return route.abort();
    });
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();

    const view = page.locator('[data-rich-inline="true"] .agy-openui-surface');
    async function checkCatalog() {
      await expect(page.getByText('56種の前の本文', { exact: true })).toBeVisible();
      await expect(page.getByText('56種の後ろの本文', { exact: true })).toBeVisible();
      await expect(view).toHaveCount(1);
      await expect(page.locator('[data-rich-fallback]')).toHaveCount(0);
      for (const part of richCatalogChildren) {
        await expect(view.locator('[data-rich-node-id="' + part.id + '"]'), part.type).toBeVisible();
      }
      for (const id of ['mermaid', 'svg', 'network', 'chart', 'media']) {
        await expect(view.locator('[data-rich-node-id="' + id + '"] svg').first()).toBeVisible();
      }
      await expect(view.locator('[data-rich-node-id="math"] .katex')).toBeVisible();
    }
    await checkCatalog();
    const mobile=info.project.use.hasTouch;
    // Test the actual saved answer, not an isolated story or date-based checklist.
    const count=await view.locator('[data-v1-konsta]').count();
    if(mobile){expect(count).toBeGreaterThan(12);await expect(view.locator('[data-rich-node-id="table"] table')).toBeVisible();}
    else expect(count).toBe(0);
    const check=view.getByRole('checkbox',{name:'Check entry',exact:true});
    await check.click();await expect(view.getByRole('switch',{name:'Toggle entry'})).toBeChecked();
    await view.getByRole('switch',{name:'Toggle entry'}).press('Space');await expect(check).not.toBeChecked();
    const chart=view.locator('[data-rich-node-id="chart"]');await chart.locator('svg').press('Home');
    await expect(chart.getByLabel('グラフの値')).toContainText('2.0 kg');
    await view.getByRole('button',{name:'Open details'}).click();await expect(view.getByText('Detail body')).toBeVisible();
    await view.locator('[data-rich-node-id="network"]').getByRole('button',{name:'拡大',exact:true}).click();
    await expect.poll(async()=>Number(await view.locator('[data-rich-node-id="network"] [data-viewer-zoom-surface]').getAttribute('data-zoom-scale'))).toBeGreaterThan(1);
    const range = view.getByRole('slider', { name: 'Level' });
    await expect(range).toHaveValue('2');
    await view.getByRole('spinbutton', { name: 'Quantity' }).fill('7');
    await expect(range).toHaveValue('7');
    const lastTab = view.getByRole('tab', { name: 'Tab two' });
    if (info.project.use.hasTouch) await lastTab.tap(); else await lastTab.click();
    await expect(view.getByText('Second tab body', { exact: true })).toBeVisible();
    await view.getByRole('combobox', { name: 'Pick choice' }).selectOption({ label: 'Second' });
    await expect(view.getByRole('group', { name: 'Segment choice' }).getByRole('radio', { name: 'Second' })).toBeChecked();

    const dialog = page.waitForEvent('dialog');
    const send = view.getByRole('button', { name: 'Send result', exact: true }).click();
    const confirmation = await dialog;
    expect(confirmation.message()).toContain('Original memo');
    await confirmation.dismiss();
    await send;
    await page.reload();
    await checkCatalog();
    await expect(range).toHaveValue('2');
    expect(server.ctx.db.getMessage(user.userId, messageId)?.contentText).toBe(source);
    expect(server.ctx.db.listArtifactsForChat(user.userId, chatId).map(x=>x.id)).toEqual([artifact.id]);
    expect(writes).toEqual([]);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
    if (process.env.AGY_QA_SCREENSHOTS === '1') {
      await view.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('legacy-v1-catalog-reloaded.png') });
    }
  } finally {
    await server.cleanup();
  }
});
