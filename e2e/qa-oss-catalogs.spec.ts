import { expect, test, type Page } from '@playwright/test';
import { chooseComposerAction } from './helpers/chatShellActions.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function signIn(page: Page, url: string, username: string) {
  await page.goto(url);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
}

test('project sheet filters across fields, clears, opens the right editor and releases the modal', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, 'project_search');
    for (const [name, description] of [['卒業研究', 'Qwen 実験'], ['研究会', '発表資料']]) {
      expect((await client.request('POST', '/api/projects', { name, description })).status).toBe(201);
    }
    await signIn(page, app.baseUrl, 'project_search');
    const open = page.getByRole('button', { name: 'プロジェクトを開く' });
    await open.tap();
    const search = page.getByRole('searchbox', { name: 'プロジェクトを検索' });
    await search.fill('研究　ＱＷＥＮ');
    const other = page.getByRole('button', { name: '研究会を編集' });
    await expect(other).toHaveCount(0);
    const edit = page.getByRole('button', { name: '卒業研究を編集' });
    await expect(edit).toBeVisible();
    await page.screenshot({ path: info.outputPath('projects.png') });
    await search.fill('見つからない');
    await expect(page.getByText('一致するプロジェクトはありません')).toBeVisible();
    await page.getByRole('button', { name: '検索をクリア' }).tap();
    await expect(other).toBeVisible();
    await search.fill('発表');
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await search.fill('研究　ＱＷＥＮ');
    await edit.tap();
    await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveValue('卒業研究');
    const editor = page.getByRole('dialog', { name: 'プロジェクト設定' });
    await editor.getByRole('button', { name: '閉じる' }).tap();
    await expect(editor).toHaveCount(0);
    await expect(edit).toBeFocused();
    await expect(search).toHaveValue('研究　ＱＷＥＮ');
    await expect(other).toHaveCount(0);
    await page.getByRole('button', { name: '新しいプロジェクト', exact: true }).tap();
    const create = page.getByRole('dialog', { name: '新しいプロジェクト' });
    await expect(create).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(create).toHaveCount(0);
    await expect(search).toHaveValue('研究　ＱＷＥＮ');
    await edit.tap();
    await editor.getByRole('button', { name: '新規チャット', exact: true }).tap();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
    await open.tap();
    await search.fill('発表');
    await page.evaluate(() => { document.documentElement.dataset.deviceClass = 'desktop'; });
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  } finally {
    await app.cleanup();
  }
});

test('local skill and MCP search is scoped to visible metadata and clears on tab changes', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, 'tools_search');
    expect((await client.request('POST', '/api/skills', {
      scope: 'global', slug: 'report', description: '出張資料', instructions: 'hidden-keyword',
    })).status).toBe(201);
    for (const scope of ['shared', 'profile']) {
      expect((await client.request('POST', '/api/mcp/servers', {
        name: 'atlas-' + scope, description: '地図', scope, transport: 'stdio',
        command: 'node', args: ['hidden-keyword'], enabled: false,
      })).status).toBe(201);
    }
    await signIn(page, app.baseUrl, 'tools_search');
    const mobile = info.project.name === 'iphone-webkit';
    if (mobile) {
      await page.getByRole('button', { name: 'その他の操作' }).tap();
      await page.getByRole('button', { name: 'スキル', exact: true }).tap();
    } else {
      await chooseComposerAction(page, 'スキル・コマンド一覧');
      await page.locator('.slash-palette').getByRole('button', { name: 'スキル管理', exact: true }).click();
    }
    const skill = page.getByRole('searchbox', { name: 'スキルを検索' });
    await skill.fill('ＲＥＰＯＲＴ 出張');
    const row = page.locator('.skill-list-card').filter({ hasText: '/report' });
    await expect(row).toBeVisible();
    await skill.fill('hidden-keyword');
    await expect(page.getByText('一致するスキルはありません')).toBeVisible();
    await skill.press('Escape');
    await expect(row).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: '閉じる', exact: true }).click();
    if (mobile) {
      await page.getByRole('button', { name: 'MCP管理', exact: true }).tap();
    } else {
      await page.getByRole('button', { name: '設定を開く', exact: true }).click();
      await page.getByRole('button', { name: 'Antigravity 連携', exact: true }).click();
      await page.getByRole('button', { name: 'MCP 設定を開く', exact: true }).click();
    }
    const mcp = page.getByRole('searchbox', { name: 'MCPサーバーを検索' });
    await mcp.fill('地図 ATLAS');
    await expect(page.getByText('atlas-shared', { exact: true })).toBeVisible();
    await mcp.fill('hidden-keyword');
    await expect(page.getByText('一致するサーバーはありません')).toBeVisible();
    await page.getByRole('tab', { name: /個人/ }).click();
    await expect(mcp).toHaveValue('');
    await expect(page.getByText('atlas-profile', { exact: true })).toBeVisible();
    await expect(page.getByText('atlas-shared', { exact: true })).toHaveCount(0);
  } finally {
    await app.cleanup();
  }
});
