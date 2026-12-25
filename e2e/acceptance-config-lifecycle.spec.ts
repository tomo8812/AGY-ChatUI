import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BUILTIN_STATE_FILENAME, computeSkillDirectoryDigest } from '../server/src/skills/builtin-skills.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

type SetupServer = Awaited<ReturnType<typeof createTestServer>>;

async function setup(page: Page, server: SetupServer, username: string, prepareProfile?: (userId: string) => void) {
  const { userId, client } = await registerAndSeedAgy(server, username, 'user:' + username);
  prepareProfile?.(userId);
  const createChat = async (title: string) => {
    const response = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    expect(response.status).toBe(201);
    return response.data.chat.id;
  };
  const selected = await createChat('Settings scenario');
  const other = await createChat('Other chat');
  const openChat = async (id: string, signIn = false) => {
    const url = new URL(server.baseUrl);
    url.searchParams.set('chatId', id);
    const detail = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/chats/' + id
      && response.request().method() === 'GET');
    await page.goto(url.href);
    if (signIn) {
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン' }).click();
    }
    expect((await detail).ok()).toBeTruthy();
    await expect(page).toHaveURL(url.href);
  };
  await openChat(selected, true);
  return { userId, selected, other, openChat };
}

async function decide(page: Page, trigger: () => Promise<void>, accept: boolean) {
  const handled = page.waitForEvent('dialog').then(async (dialog) => {
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await Promise.all([trigger(), handled]);
}

async function openSettings(page: Page, section: 'スキル' | 'MCP') {
  await expect(page.getByRole('button', { name: /^このチャットの(?:スキル|MCP)/ })).toHaveCount(0);
  if ((page.viewportSize()?.width ?? 1280) < 700 && !await page.locator('.sidebar.open').isVisible()) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  }
  await expect(page.getByRole('button', { name: /^(?:スキル管理|MCP管理)/ })).toHaveCount(0);
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const modal = page.getByRole('dialog', { name: '設定', exact: true });
  await modal.getByRole('button', { name: section, exact: true }).click();
  return modal;
}

async function assertCatalogSearch(modal: ReturnType<Page['locator']>, name: string) {
  const search = modal.getByRole('searchbox', { name, exact: true });
  await expect(search).toBeVisible();
  const geometry = await search.evaluate(input => {
    const field = input.closest('.catalog-search')!;
    return { direct: input.parentElement === field, border: getComputedStyle(input).borderLeftWidth,
      fieldBorder: getComputedStyle(field).boxShadow, pill: field.hasAttribute('data-pill') };
  });
  expect(geometry).toMatchObject({ direct: true, border: '0px', pill: true });
  expect(geometry.fieldBorder).not.toBe('none');
}

async function assertCatalogRow(modal: ReturnType<Page['locator']>, name: string, actionName: string) {
  const track = modal.getByRole('switch', { name: actionName, exact: true });
  await expect(track).toBeVisible();
  const geometry = await track.evaluate(el => {
    const item = el.closest('.catalog-item')!;
    const link = item.querySelector('.agy-settings-list-button')!;
    const a = item.getBoundingClientRect(), b = el.getBoundingClientRect(), c = link.getBoundingClientRect();
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, width: b.width, height: b.height, right: a.right - b.right,
      rowCenterDelta: Math.abs((c.top + c.bottom - b.top - b.bottom) / 2), separation: b.left - c.right };
  });
  expect(geometry.background).not.toBe('rgba(0, 0, 0, 0)');
  expect(geometry.width).toBeGreaterThan(geometry.height);
  expect(geometry.right).toBeLessThan(16);
  expect(geometry.rowCenterDelta).toBeLessThan(2);
  expect(geometry.separation).toBeGreaterThanOrEqual(0);
  await expect(modal.getByRole('button', { name, exact: true })).toBeVisible();
}

async function assertCatalogBack(modal: ReturnType<Page['locator']>) {
  const back = modal.getByRole('button', { name: '一覧に戻る', exact: true });
  await expect(back).toBeVisible();
  await expect(modal.locator('[data-screen-back]')).toHaveCount(1);
  await expect(modal.locator('.catalog-back')).toHaveCount(0);
  const geometry = await back.evaluate(el=>{
    const icon=el.querySelector('svg')!.getBoundingClientRect(), button=el.getBoundingClientRect();
    return {centerX:Math.abs((icon.left+icon.right-button.left-button.right)/2),
      centerY:Math.abs((icon.top+icon.bottom-button.top-button.bottom)/2),
      header:!!el.closest('header'),width:button.width,height:button.height};
  });
  expect(geometry.header).toBe(true);
  expect(geometry.centerX).toBeLessThan(2);
  expect(geometry.centerY).toBeLessThan(2);
  expect(Math.min(geometry.width,geometry.height)).toBeGreaterThanOrEqual(32);

}

async function openPicker(page: Page) {
  await page.getByRole('button', { name: '追加', exact: true }).click();
  await page.locator('#composer-add-menu').getByRole('menuitem', { name: 'プラグイン', exact: true }).click();
  return page.getByRole('listbox', { name: 'プラグインとスキル' });
}

test('[K01] creates and updates a global skill, selects it from another chat and invokes it without changing ACP semantics', async ({ page }) => {
  const builtinSkillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-config-required-skills-'));
  let server: SetupServer | undefined;
  try {
    const skills: Record<string, { sha256: string | null }> = {};
    for (const slug of ['docx', 'pdf', 'pptx', 'xlsx']) {
      const dir = path.join(builtinSkillsDir, slug);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: Test ${slug} handling\n---\nFixture instruction\n`);
      skills[slug] = { sha256: computeSkillDirectoryDigest(dir) };
    }
    fs.writeFileSync(path.join(builtinSkillsDir, '.builtin-skills-manifest.json'), JSON.stringify({ skills }));
    const app = server = await createTestServer({ builtinSkillsDir });
    const { userId, selected, other, openChat } = await setup(page, app, 'config_skill', (id) => {
      const profile = app.ctx.db.getAgyProfile(id)!;
      fs.writeFileSync(path.join(profile.profileDir, '.gemini', 'config', BUILTIN_STATE_FILENAME), JSON.stringify({ disabled: ['docx'] }));
    });
    const openSkills = () => openSettings(page, 'スキル');
    const slug = 'proposal-review';
    let modal = await openSkills();
    await assertCatalogSearch(modal, 'スキルを検索');
    await modal.getByRole('button', { name: '新規スキルを作成' }).click();
    await modal.getByLabel(/コマンド名/).fill(slug);
    await modal.getByLabel('説明（必須）').fill('Review a local proposal');
    await modal.getByLabel('指示内容', { exact: true }).fill('Initial acceptance instruction');
    await modal.getByRole('button', { name: '全員用に作成', exact: true }).click();
    await expect(modal.getByText(/スキル .* を作成しました。/)).toBeVisible();

    // Use the actual raw-definition editor, not the skill write API.
    await modal.getByRole('button', { name: '直接編集', exact: true }).click();
    await modal.getByLabel('スキル定義').fill([
      '---', 'name: Proposal reviewer', 'description: Updated review of a local proposal', '---',
      'Updated acceptance instruction',
    ].join('\n'));
    await modal.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(modal.getByRole('status').filter({ hasText: '保存しました' })).toBeVisible();
    await assertCatalogBack(modal);
    await modal.getByRole('button', { name: '一覧に戻る' }).click();
    await expect(modal.getByRole('button', { name: 'Proposal reviewer' })).toBeVisible();
    await assertCatalogRow(modal, 'Proposal reviewer', 'スキル「Proposal reviewer」を有効にする');
    await expect(modal).not.toContainText('Updated review of a local proposal');

    await openChat(other);
    const composer = page.getByRole('textbox', { name: 'メッセージ' });
    const picker = await openPicker(page);
    await expect(picker.getByRole('option', { name: /proposal-review/ })).toBeVisible();
    await expect(picker).not.toContainText('Updated review of a local proposal');
    await picker.getByRole('option', { name: /proposal-review/ }).click();
    await expect(composer).toHaveValue('/' + slug + ' ');
    expect(app.ctx.db.listMessages(userId, other)).toHaveLength(0);
    await composer.fill('');

    await openChat(selected);
    await composer.fill('/' + slug);
    const command = page.getByRole('option', { name: /proposal-review/i });
    await expect(command).toBeVisible();

    // A native notification can overtake the separately loaded skill list.
    // A genuine collision retains its native badge and content.
    const options = app.ctx.acp.peekSessionOptions(userId, selected)!;
    const reportNative = (description: string, name = slug) => app.ctx.hub.emitDurable({
      userId, chatId: selected, type: 'chat.commands_updated',
      payload: { sessionOptions: { ...options, availableCommands: [
        ...(options.availableCommands ?? []).filter(item => item.name !== slug),
        { name, description, source: 'acp', inputHint: 'Native argument hint' },
      ] } },
    });
    reportNative('A different native command with the same name');
    await expect(command).toHaveAccessibleName('コマンド /' + slug);
    await expect(command).not.toContainText('A different native command with the same name');
    await composer.fill('');
    const filteredPicker = await openPicker(page);
    await expect(filteredPicker.getByRole('option', { name: /proposal-review/i })).toHaveCount(0);
    reportNative('A native command with a case-insensitive collision', slug.toUpperCase());
    await composer.fill('@' + slug);
    await expect(page.getByRole('option', { name: /proposal-review/i })).toHaveCount(0);
    await composer.fill('/' + slug);
    await expect(command).toHaveAccessibleName('コマンド /' + slug.toUpperCase());
    reportNative('Updated review of a local proposal');
    await expect(command).toHaveAccessibleName('スキル /' + slug);
    await expect(command).not.toContainText('Updated review of a local proposal');
    await command.click();
    await expect(composer).toHaveValue('/' + slug + ' ');
    await composer.fill('/' + slug + ' Verify this proposal');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const messages = () => app.ctx.db.listMessages(userId, selected);
    await expect.poll(() => messages().find((msg) => msg.role === 'assistant')?.status).toBe('completed');
    expect(messages().find((msg) => msg.role === 'assistant')?.thoughtsText).toContain('Updated acceptance instruction');
    expect(messages().find((msg) => msg.role === 'assistant')?.contentText).toContain('受信メッセージ: "/' + slug + ' Verify this proposal"');

    modal = await openSkills();
    const listed = modal.getByRole('button', { name: 'Proposal reviewer', exact: true });
    await listed.click();
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), false);
    await expect(modal.getByLabel('説明（必須）')).toHaveValue('Updated review of a local proposal');
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), true);
    await expect(modal.getByRole('status').filter({ hasText: '削除しました' })).toBeVisible();
    await expect(listed).toHaveCount(0);
    await openChat(other);
    modal = await openSkills();
    const builtin = modal.getByRole('button', { name: 'docx', exact: true });
    await expect(builtin).toBeVisible();
    await expect(listed).toHaveCount(0);
    await expect(modal.getByText('テンプレートから追加', { exact: true })).toHaveCount(0);
    await expect(modal.getByRole('region', { name: '内蔵スキル' }).getByRole('switch')).toHaveCount(0);
    await builtin.click();
    await expect(modal.getByLabel('指示内容')).toHaveAttribute('readonly', '');
    await expect(modal.getByRole('switch', { name: 'このスキルを有効にする' })).toHaveCount(0);
  } finally {
    try { await server?.cleanup(); }
    finally { fs.rmSync(builtinSkillsDir, { recursive: true, force: true }); }
  }
});

const localTool = [
  "const rl = require('node:readline').createInterface({ input: process.stdin });",
  "rl.on('line', (line) => { const request = JSON.parse(line);",
  "const result = request.method === 'initialize'",
  "? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'local-acceptance-mcp', version: '1.0' } }",
  ": request.method === 'tools/list' ? { tools: [{ name: 'proposal_read', description: 'Read a proposal', inputSchema: { type: 'object' } }] } : null;",
  "if (result) console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result })); });",
].join(' ');

test('[K02] corrects invalid MCP import, discovers a real local tool, and verifies the shared catalog in another chat', async ({ page }) => {
  const server = await createTestServer();
  try {
    const { selected, other, openChat } = await setup(page, server, 'config_mcp');
    const openMcp = () => openSettings(page, 'MCP');
    const name = 'proposal-local';
    let modal = await openMcp();
    await assertCatalogSearch(modal, 'MCP を検索');
    await expect(modal.getByLabel('操作ごとの許可を設定')).toHaveCount(0);
    await modal.getByRole('button', { name: 'JSON 取込', exact: true }).click();
    const config = modal.getByLabel('JSON 設定', { exact: true });
    await config.fill('{ invalid');
    await modal.getByRole('button', { name: '全員用に取り込む', exact: true }).click();
    await expect(modal.getByRole('alert')).toBeVisible();
    await expect(config).toHaveValue('{ invalid');
    await config.fill(JSON.stringify({ mcpServers: { [name]: { command: 'node', args: ['-e', localTool] } } }));
    await modal.getByRole('button', { name: '全員用に取り込む', exact: true }).click();
    await expect(modal.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(modal.locator('.mcp-config-title-row .mcp-badge')).toHaveText(['ローカル (stdio)']);
    await modal.getByRole('button', { name: 'ツール一覧を更新', exact: true }).click();
    await expect(modal.getByText('proposal_read', { exact: true })).toBeVisible();
    await modal.getByRole('radio', { name: '接続・認証', exact: true }).click();
    await modal.getByLabel('メモ（任意）').fill('Shared local tool');
    await modal.getByRole('button', { name: '共有接続を保存', exact: true }).click();
    await expect(modal.getByRole('status').filter({ hasText: '接続設定を保存しました' })).toBeVisible();
    await openChat(other);
    const picker = await openPicker(page);
    await expect(picker).not.toContainText('Shared local tool');
    await picker.getByRole('option', { name: 'プラグイン ' + name, exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'メッセージ' });
    await expect(composer).toHaveValue(name + ' を使用して ');
    await composer.fill('');
    modal = await openMcp();
    const listed = modal.getByRole('button', { name, exact: true });
    await assertCatalogRow(modal, name, name + ' を有効にする');
    await listed.click();
    await assertCatalogBack(modal);
    await modal.getByRole('radio', { name: '接続・認証', exact: true }).click();
    await expect(modal.getByLabel('メモ（任意）')).toHaveValue('Shared local tool');
    const enabled = modal.getByRole('switch', { name: name + ' の有効・無効を切り替え' });
    await expect(enabled).toBeChecked();
    await enabled.click();
    await expect(enabled).not.toBeChecked();

    await openChat(selected);
    modal = await openMcp();
    await listed.click();
    await expect(enabled).not.toBeChecked();
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), false);
    await expect(modal.getByRole('heading', { name, exact: true })).toBeVisible();
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), true);
    await expect(modal.getByRole('status').filter({ hasText: '削除しました' })).toBeVisible();
    await expect(listed).toHaveCount(0);
    await openChat(other);
    modal = await openMcp();
    await expect(modal.getByText('サーバーはありません', { exact: true })).toBeVisible();
  } finally {
    await server.cleanup();
  }
});
