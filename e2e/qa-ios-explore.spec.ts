import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function signIn(page: Page, baseUrl: string, username: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(baseUrl);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-device-class', 'mobile-touch');
}

function navigation(page: Page) {
  const drawer = page.locator('#main-sidebar');
  const explore = drawer.getByRole('button', { name: '機能を探す', exact: true });
  const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
  return { drawer, explore, menu };
}

test('iPhoneの「機能を探す」はキーボードで操作でき、プロジェクト・スキル・管理者MCPの実画面を開く', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'iPhone相当WebKitのドロワーを検証');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_ios_explore_admin';
    const { client } = await registerAndSeedAgy(app, username);
    expect((await client.request('POST', '/api/projects', { name: '導線確認プロジェクト' })).status).toBe(201);
    expect((await client.request('POST', '/api/skills', {
      scope: 'global', slug: 'explore-skill', name: '導線確認スキル', description: '検索用の説明', instructions: 'ローカル確認用',
    })).status).toBe(201);
    expect((await client.request('POST', '/api/mcp/servers', {
      name: 'explore-mcp', scope: 'shared', transport: 'stdio', command: 'node', args: ['--version'], enabled: false,
    })).status).toBe(201);
    await signIn(page, app.baseUrl, username);

    const { drawer, explore, menu } = navigation(page);
    await menu.tap();
    await expect(explore).toHaveAttribute('aria-expanded', 'false');
    await explore.focus();
    await page.keyboard.press('Enter');
    await expect(explore).toHaveAttribute('aria-expanded', 'true');
    const projects = drawer.getByRole('button', { name: 'プロジェクト', exact: true });
    await page.keyboard.press('Tab');
    await expect(projects).toBeFocused();
    await page.keyboard.press('Enter');
    const projectDialog = page.getByRole('dialog', { name: 'プロジェクト', exact: true });
    await expect(projectDialog).toBeVisible();
    await expect(projectDialog.getByRole('button', { name: '導線確認プロジェクトで新規チャット', exact: true })).toBeVisible();
    await expect(drawer).not.toHaveClass(/\bopen\b/);

    // タッチ端末判定からWebレイアウトに切り替わっても、見えないモーダルを残さない。
    await page.evaluate(() => {
      document.documentElement.dataset.deviceClass = 'desktop';
      document.documentElement.dataset.layoutMode = 'desktop';
    });
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(drawer.locator('.sidebar-explore-content')).toHaveCount(0);
    await page.evaluate(() => {
      document.documentElement.dataset.deviceClass = 'mobile-touch';
      document.documentElement.dataset.layoutMode = 'mobile';
    });

    await menu.tap();
    await expect(explore).toHaveAttribute('aria-expanded', 'false');
    await explore.tap();
    await drawer.getByRole('button', { name: 'スキル管理', exact: true }).tap();
    const skillsDialog = page.getByRole('dialog', { name: 'スキル管理（グローバル）', exact: true });
    await expect(skillsDialog.getByText('導線確認スキル', { exact: true })).toBeVisible();
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);

    await menu.tap();
    await explore.tap();
    await drawer.getByRole('button', { name: 'MCP管理', exact: true }).tap();
    const mcpDialog = page.getByRole('dialog', { name: 'MCP サーバー（グローバル）', exact: true });
    await expect(mcpDialog.getByText('explore-mcp', { exact: true })).toBeVisible();
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeEnabled();
  } finally {
    await app.cleanup();
  }
});

test('iPhoneの一般アカウントにMCP管理は出ず、DotはComing soonの表示だけ', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'iPhone相当WebKitのドロワーを検証');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, 'qa_ios_explore_owner');
    const username = 'qa_ios_explore_member';
    const { client, userId } = await registerAndSeedAgy(app, username);
    expect(app.ctx.db.findUserById(userId)?.role).toBe('user');
    expect((await client.request('GET', '/api/mcp/servers')).status).toBe(403);
    await signIn(page, app.baseUrl, username);

    const { drawer, explore, menu } = navigation(page);
    await menu.tap();
    const dot = drawer.locator('.sidebar-dot-preview');
    await expect(dot.getByText('Your dot', { exact: true })).toBeVisible();
    await expect(dot.getByText('Coming soon', { exact: true })).toBeVisible();
    await expect(dot.locator('button, a, input, [tabindex], [role="button"], [role="link"]')).toHaveCount(0);
    await dot.getByText('Your dot', { exact: true }).tap();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await explore.tap();
    await expect(drawer.getByRole('button', { name: 'プロジェクト', exact: true })).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'スキル管理', exact: true })).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'MCP管理', exact: true })).toHaveCount(0);
    await explore.press('Enter');
    await expect(explore).toHaveAttribute('aria-expanded', 'false');
    await expect(drawer.locator('.sidebar-explore-content')).toHaveCount(0);
  } finally {
    await app.cleanup();
  }
});
