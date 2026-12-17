import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures/mockApi';

test('settings is the only configuration entry; compact catalogs search and return without exposing details', async ({ page, isMobile }, info) => {
  await installMockApi(page, { authenticated: true });
  await page.goto('/');
  await expect(page.locator('.header-bar')).toBeVisible();
  if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  const sidebar = page.locator('.sidebar');
  await expect(sidebar.locator('.brand-title')).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: /スキル|MCP/ })).toHaveCount(0);
  await expect(page.locator('.header-bar').getByRole('button', { name: /スキル|MCP/ })).toHaveCount(0);
  await sidebar.getByRole('button', { name: '設定を開く' }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  const button = (name: string) => settings.getByRole('button', { name, exact: true });
  const snap = async (name: string) => {
    await expect(settings.locator('details')).toHaveCount(0);
    await expect(settings.getByText(/グローバル|このチャットの|個人用|スキル管理/)).toHaveCount(0);
    const scroll = await settings.locator('.settings-content').evaluate(el => el.scrollWidth - el.clientWidth);
    expect(scroll, name).toBeLessThanOrEqual(1);
    await settings.locator('.settings-window').screenshot({ path: info.outputPath(name + '.png'), scale: 'css' });
  };
  const back = async (name: string) => {
    if (!isMobile) return;
    await button('設定に戻る').click();
    await expect(button(name)).toBeFocused();
  };
  await expect(button('スキル')).toBeVisible();
  await snap('settings');
  for (const name of ['一般','アカウント','Antigravity','情報']) {
    await button(name).click();
    await expect(settings.getByRole('region', { name, exact: true })).toBeVisible();
    await snap(name);
    await back(name);
  }

  await button('スキル').click();
  const custom = button('Custom Code Review Checklist');
  const builtin = button('PDF Document Analysis & Layout Verification');
  await expect(custom).toBeVisible();
  await expect(builtin).toBeVisible();
  await expect(settings).not.toContainText('チーム標準のレビュー観点');
  await snap('skills');
  const search = settings.getByRole('searchbox', { name: 'スキルを検索' });
  await search.fill('pdf-analysis');
  await expect(custom).toHaveCount(0);
  await builtin.click();
  await expect(settings.getByLabel('指示内容')).not.toBeEditable();
  await expect(settings.getByRole('button', { name: '変更を保存' })).toHaveCount(0);
  await snap('builtin-detail');
  await button('一覧に戻る').click();
  await expect(search).toHaveValue('pdf-analysis');
  await search.clear();
  await expect(custom).toBeVisible();
  await button('新規スキルを作成').click();
  await expect(settings.getByLabel(/コマンド名/)).toBeEditable();
  await snap('new-skill');
  await button('一覧に戻る').click();
  await back('スキル');

  await button('MCP').click();
  const server = button('github-mcp-server');
  await expect(server).toBeVisible();
  await expect(settings).not.toContainText('Example MCP server for UI checks');
  await snap('mcp');
  const serverSearch = settings.getByRole('searchbox', { name: 'MCP を検索' });
  await serverSearch.fill('no-match');
  await expect(server).toHaveCount(0);
  await serverSearch.clear();
  await expect(server).toBeVisible();
  await button('サーバーを追加').click();
  await expect(settings.getByLabel('認証方法')).toBeVisible();
  await snap('mcp-connect');
  await button('一覧に戻る').click();
  await button('JSON 取込').click();
  await expect(settings.getByLabel('JSON 設定')).toBeVisible();
  await snap('mcp-import');
  await button('一覧に戻る').click();
  await button('閉じる').click();
  await expect(settings).toHaveCount(0);
});

test('keeps the unsubmitted skill and MCP forms while changing settings pages', async ({ page, isMobile }) => {
  await installMockApi(page, { authenticated: true });
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
  if (isMobile) await menu.click();
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  const click = (name: string) => settings.getByRole('button', { name, exact: true }).click();
  const select = async (name: string) => {
    if (isMobile) await click('設定に戻る');
    await click(name);
  };
  await click('スキル');
  await click('新規スキルを作成');
  await settings.getByLabel(/コマンド名/).fill('unsent-draft');
  await select('MCP');
  await click('JSON 取込');
  await settings.getByLabel('JSON 設定').fill('{"unsaved": true}');
  await select('スキル');
  await expect(settings.getByLabel(/コマンド名/)).toHaveValue('unsent-draft');
  await select('MCP');
  await expect(settings.getByLabel('JSON 設定')).toHaveValue('{"unsaved": true}');
});

test('edits a skill with comments and nested frontmatter without rewriting its source', async ({ page, isMobile }) => {
  await installMockApi(page, { authenticated: true });
  const rawSource = [
    '---', 'name: Custom Code Review Checklist', 'description: Review fixtures',
    '# maintainer notes', 'metadata:', '  fixture: retained', 'license: MIT', '---',
    '', 'Original instructions', '',
  ].join('\n');
  const skill = {
    slug: 'custom-code-review', name: 'Custom Code Review Checklist', description: 'Review fixtures',
    scope: 'global', origin: 'custom', enabled: true, disableModelInvocation: false,
    instructions: 'Original instructions', rawSkillMd: rawSource, resources: [], revision: 'fixture-v1',
  };
  const expected = rawSource.replace('Original instructions', 'Updated instructions');
  let persisted: unknown;
  await page.route('**/api/skills/global/custom-code-review*', route => {
    if (route.request().method() === 'PUT') {
      persisted = route.request().postDataJSON();
      return route.fulfill({ json: { skill: { ...skill, revision: 'fixture-v2', rawSkillMd: expected, instructions: 'Updated instructions' } } });
    }
    return route.fulfill({ json: { skill } });
  });
  await page.goto('/');
  if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  await settings.getByRole('button', { name: 'スキル', exact: true }).click();
  await settings.getByRole('button', { name: 'Custom Code Review Checklist', exact: true }).click();
  const textarea = settings.getByLabel('スキル定義');
  await expect(textarea).toHaveValue(rawSource);
  await expect(settings.getByRole('button', { name: 'フォーム編集へ', exact: true })).toHaveCount(0);
  await textarea.fill(expected);
  await settings.getByRole('button', { name: '変更を保存', exact: true }).click();
  await expect(settings.getByText(/を保存しました/)).toBeVisible();
  expect(persisted).toEqual({ origin: 'custom', expectedRevision: 'fixture-v1', rawSkillMd: expected });
});

test('a stale MCP editor cannot regrant a tool and manual addition keeps the existing allow-list', async ({ page, isMobile }) => {
  const version1 = 'a'.repeat(64);
  const version2 = 'b'.repeat(64);
  const version3 = 'c'.repeat(64);
  let server = {
    revision: version1, id: 'mcp_policy_fixture', name: 'policy-fixture', description: 'fixture',
    scope: 'shared', transport: 'http', enabled: true, allowedTools: ['read', 'report'],
    disabledTools: [], alwaysAllowTools: ['read'], args: [], env: [], headers: [], oauth: null,
    authType: 'none', url: 'https://mcp.example.test/policy', createdAt: 1, updatedAt: 1,
    discoveredTools: ['read', 'report', 'write'].map(name => ({ name })),
  };
  await installMockApi(page, { authenticated: true });
  await page.route('**/api/mcp/servers', route => route.fulfill({ json: { servers: [server] } }));
  const writes: Array<{ expectedRevision: string; allowedTools: string[]; disabledTools: string[]; alwaysAllowTools: string[] }> = [];
  await page.route('**/api/mcp/servers/' + server.id, route => {
    const body = route.request().postDataJSON() as typeof writes[number];
    writes.push(body);
    if (body.expectedRevision !== server.revision) {
      return route.fulfill({ status: 409, json: { error: 'MCP_CHANGED', message: '別の画面で変更されています。' } });
    }
    server = {
      ...server, ...body, revision: version3,
      allowedTools: body.allowedTools, alwaysAllowTools: body.alwaysAllowTools, disabledTools: body.disabledTools,
    };
    return route.fulfill({ json: { server } });
  });
  await page.goto('/');
  if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  await settings.getByRole('button', { name: 'MCP', exact: true }).click();
  const item = settings.getByRole('button', { name: 'policy-fixture', exact: true });
  await item.click();
  const always = (tool: string) => settings.getByRole('group', { name: tool + ' の許可設定', exact: true })
    .getByRole('button', { name: '常に許可', exact: true });
  await expect(always('read')).toHaveAttribute('aria-pressed', 'true');
  server = { ...server, revision: version2, alwaysAllowTools: [] };
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/mcp/servers');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('agy:mcp-updated', { detail: { scope: 'shared' } })));
  await refreshed;
  await always('report').click();
  await expect(settings.getByRole('alert')).toContainText('別の画面で変更されています');
  expect(writes[0]?.expectedRevision).toBe(version1);
  expect(server.alwaysAllowTools).toEqual([]);
  await settings.getByRole('button', { name: '一覧に戻る' }).click();
  await item.click();
  await expect(always('read')).toHaveAttribute('aria-pressed', 'false');
  const add = settings.getByRole('textbox', { name: '追加するツール名' });
  await add.fill('manual');
  await settings.getByRole('button', { name: '追加', exact: true }).click();
  await expect(add).toHaveValue('');
  expect(writes[1]).toMatchObject({ expectedRevision: version2, allowedTools: ['read', 'report', 'manual'] });
  await expect(settings.getByRole('switch', { name: 'write を有効にする' })).not.toBeChecked();
  await settings.getByRole('button', { name: '一覧に戻る' }).click();
  await item.click();
  await expect(settings.getByRole('switch', { name: 'manual を有効にする' })).toBeChecked();
});
