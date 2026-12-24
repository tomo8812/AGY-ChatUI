import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { installMockApi } from './fixtures/mockApi';

test('a member receives global catalog changes live without getting management controls or credentials', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client: admin } = await registerAndSeedAgy(server, 'catalog_owner');
    const { client: member } = await registerAndSeedAgy(server, 'catalog_member');
    const adminRequests: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/mcp/') || path.startsWith('/api/skills/')) adminRequests.push(path);
    });
    const connected = page.waitForEvent('websocket', ws => new URL(ws.url()).pathname === '/api/ws');
    await page.goto(server.baseUrl);
    await page.getByLabel('ユーザー名').fill('catalog_member');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await connected;
    if ((page.viewportSize()?.width ?? 1280) < 700) {
      await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    }
    await page.getByRole('button', { name: '設定を開く', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    await expect(settings.getByRole('button', { name: '一般', exact: true })).toBeVisible();
    await expect(settings.getByRole('button', { name: /^(?:スキル|MCP)$/ })).toHaveCount(0);
    await settings.getByRole('button', { name: '閉じる' }).click();
    await expect(settings).toBeHidden();
    const closeSidebar = page.getByRole('button', { name: 'サイドバーを閉じる', exact: true });
    if ((page.viewportSize()?.width ?? 1280) < 700 && await closeSidebar.isVisible()) {
      await closeSidebar.click();
    }

    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await composer.fill('確認中の下書き');
    await page.getByRole('button', { name: '追加', exact: true }).click();
    await page.locator('#composer-add-menu').getByRole('menuitem', { name: 'プラグイン', exact: true }).click();
    const skill = page.getByRole('option', { name: /global-review/ });
    const plugin = page.getByRole('option', { name: /local-catalog/ });
    const skillWrite = await admin.request('POST', '/api/skills', {
      scope: 'global', slug: 'global-review', enabled: true,
      description: 'Do not render this text in the menu.', instructions: 'Review the given document.',
    });
    expect(skillWrite.status).toBe(201);
    await expect(skill).toBeVisible();
    const mcpWrite = await admin.request<{ server: { id: string } }>('POST', '/api/mcp/servers', {
      scope: 'shared', name: 'local-catalog', transport: 'stdio', command: 'node', args: ['--version'],
      env: [{ name: 'CATALOG_FIXTURE', value: 'synthetic-test-value' }], enabled: true,
    });
    expect(mcpWrite.status).toBe(201);
    await expect(plugin).toBeVisible();
    const publicList = await member.request('GET', '/api/plugins');
    expect(publicList.data).toEqual({ plugins: [{ name: 'local-catalog', displayName: 'local-catalog' }] });
    await expect(page.getByRole('listbox', { name: 'プラグインとスキル' })).not.toContainText('Do not render');
    expect((await admin.request('PATCH', '/api/mcp/servers/' + mcpWrite.data.server.id, { enabled: false })).status).toBe(200);
    await expect(plugin).toHaveCount(0);
    await expect(skill).toBeVisible();
    expect((await admin.request('DELETE', '/api/skills/global/global-review?origin=custom')).status).toBe(200);
    await expect(skill).toHaveCount(0);
    await expect(composer).toHaveValue('確認中の下書き');
    expect(adminRequests).toEqual([]);
  } finally {
    await server.cleanup();
  }
});

test('keeps the usable catalog while the other endpoint is loading or fails and can retry it', async ({ page }) => {
  await installMockApi(page, { authenticated: true });
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let nextPluginsFail = true;
  await page.route('**/api/skills', route => route.fulfill({ json: {
    global: [], templates: [], commands: [{ name: 'still-usable', description: '', source: 'skill', scope: 'global' }],
  } }));
  await page.route('**/api/plugins', async route => {
    await pending;
    return nextPluginsFail
      ? route.fulfill({ status: 503, json: { error: 'SYNTHETIC_UNAVAILABLE' } })
      : route.fulfill({ json: { plugins: [{ name: 'recovered', displayName: 'Recovered' }] } });
  });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: '追加', exact: true }).click();
    await page.locator('#composer-add-menu').getByRole('menuitem', { name: 'プラグイン', exact: true }).click();
    const data = page.getByRole('listbox', { name: 'プラグインとスキル' });
    const existing = data.getByRole('option', { name: 'スキル still-usable' });
    await expect(existing).toBeVisible();
    await expect(page.getByText('候補を読み込み中…')).toBeVisible();
    release();
    await expect(page.getByText('一部の候補を取得できませんでした')).toBeVisible();
    await expect(existing).toBeVisible();
    nextPluginsFail = false;
    await page.getByRole('button', { name: '再試行', exact: true }).click();
    await expect(data.getByRole('option', { name: 'プラグイン Recovered' })).toBeVisible();
    await expect(existing).toBeVisible();
    await expect(page.getByText('一部の候補を取得できませんでした')).toBeHidden();
  } finally { release(); }
});

for (const selection of ['default', 'arrow'] as const) {
  test('keeps the ' + selection + ' keyboard choice when the other catalog arrives', async ({ page }) => {
    await installMockApi(page, { authenticated: true });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/skills', route => route.fulfill({ json: {
      global: [], templates: [],
      commands: ['alpha', 'beta'].map(name => ({ name, description: '', source: 'skill', scope: 'global' })),
    } }));
    await page.route('**/api/plugins', async route => {
      await pending;
      return route.fulfill({ json: { plugins: [{ name: 'prepend', displayName: 'Prepended plugin' }] } });
    });
    try {
      await page.goto('/');
      const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
      await composer.fill('@');
      const expected = selection === 'arrow' ? 'beta' : 'alpha';
      const choice = page.getByRole('option', { name: 'スキル ' + expected, exact: true });
      await expect(choice).toBeVisible();
      if (selection === 'arrow') await composer.press('ArrowDown');
      await expect(choice).toHaveAttribute('aria-selected', 'true');
      release();
      await expect(page.getByRole('option', { name: 'プラグイン Prepended plugin' })).toBeVisible();
      await expect(choice).toHaveAttribute('aria-selected', 'true');
      await composer.press('Enter');
      await expect(composer).toHaveValue('/' + expected + ' ');
    } finally { release(); }
  });
}
