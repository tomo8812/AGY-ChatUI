import { chooseComposerAction } from './helpers/chatShellActions.js';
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

test('[K01] scopes a skill to its chat, updates its definition, invokes the native slash command and deletes it explicitly', async ({ page }) => {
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
    const openSkills = async () => {
      const chatTools = page.getByRole('button', { name: 'チャット操作', exact: true });
      if (await chatTools.isVisible()) await chatTools.click();
      await page.getByRole('button', { name: 'このチャットのスキル', exact: true }).click();
      const modal = page.getByRole('dialog', { name: 'このチャットのスキル', exact: true });
      await expect(modal).toBeVisible();
      return modal;
    };
    const slug = 'proposal-review';
    let modal = await openSkills();
    await modal.getByRole('button', { name: '新規スキルを作成' }).click();
    await modal.getByLabel(/コマンド名/).fill(slug);
    await modal.getByLabel('説明（必須）').fill('Review a local proposal');
    await modal.getByLabel('指示内容', { exact: true }).fill('Initial acceptance instruction');
    await modal.getByRole('button', { name: 'スキルを作成', exact: true }).click();
    await expect(modal.getByText(/スキル .* を作成しました。/)).toBeVisible();

    // Use the actual raw-definition editor, not the skill write API.
    await modal.getByRole('button', { name: '直接編集', exact: true }).click();
    await modal.getByLabel('スキル定義').fill([
      '---', 'name: Proposal reviewer', 'description: Updated review of a local proposal', '---',
      'Updated acceptance instruction',
    ].join('\n'));
    await modal.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(modal.locator('.skill-list-card-btn').filter({ hasText: '/'+slug })).toContainText('Updated review of a local proposal');
    await modal.getByRole('button', { name: '閉じる', exact: true }).click();

    await openChat(other);
    modal = await openSkills();
    await expect(modal.getByText('このスコープにスキルはまだありません')).toBeVisible();
    await expect(modal.getByText('テンプレートから追加', { exact: true })).toHaveCount(0);
    await expect(modal.getByText('/'+slug, { exact: true })).toHaveCount(0);

    await openChat(selected);
    const composer = page.getByRole('textbox', { name: 'メッセージ' });
    await composer.fill('/' + slug);
    const command = page.getByRole('option', { name: /proposal-review/ });
    await expect(command).toContainText('このチャット');

    // A native notification can overtake the separately loaded skill list.
    // A genuine collision retains its native badge and content.
    const options = app.ctx.acp.peekSessionOptions(userId, selected)!;
    const reportNative = (description: string) => app.ctx.hub.emitDurable({
      userId, chatId: selected, type: 'chat.commands_updated',
      payload: { sessionOptions: { ...options, availableCommands: [
        ...(options.availableCommands ?? []).filter(item => item.name !== slug),
        { name: slug, description, source: 'acp', inputHint: 'Native argument hint' },
      ] } },
    });
    reportNative('A different native command with the same name');
    await expect(command).toContainText('A different native command with the same name');
    await expect(command.locator('.slash-item-badge')).toHaveText('ACP');
    reportNative('Updated review of a local proposal');
    await expect(command).toContainText('Updated review of a local proposal');
    await expect(command.locator('.slash-item-badge')).toHaveText('このチャット');
    await command.click();
    await expect(composer).toHaveValue('/' + slug + ' ');
    await composer.fill('/' + slug + ' Verify this proposal');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const messages = () => app.ctx.db.listMessages(userId, selected);
    await expect.poll(() => messages().find((msg) => msg.role === 'assistant')?.status).toBe('completed');
    expect(messages().find((msg) => msg.role === 'assistant')?.thoughtsText).toContain('Updated acceptance instruction');
    expect(messages().find((msg) => msg.role === 'assistant')?.contentText).toContain('受信メッセージ: "/' + slug + ' Verify this proposal"');

    modal = await openSkills();
    const listed = modal.locator('.skill-list-card-btn').filter({ hasText: '/'+slug });
    await listed.click();
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), false);
    await expect(modal.getByLabel('説明（必須）')).toHaveValue('Updated review of a local proposal');
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), true);
    await expect(listed).toHaveCount(0);
    await openChat(selected);
    modal = await openSkills();
    await expect(modal.getByText('このスコープにスキルはまだありません')).toBeVisible();
    await modal.getByRole('button', { name: '閉じる', exact: true }).click();

    await chooseComposerAction(page,'スキル・コマンド一覧');
    await page.locator('.slash-palette').getByRole('button', { name: 'スキル管理', exact: true }).click();
    const global = page.getByRole('dialog', { name: 'スキル管理（グローバル）', exact: true });
    const builtin = global.locator('.skill-list-card').filter({ has: page.getByText('/docx', { exact: true }) });
    await expect(builtin).toBeVisible();
    await expect(global.getByText('テンプレートから追加', { exact: true })).toHaveCount(0);
    await expect(builtin.getByRole('switch')).toHaveCount(0);
    await builtin.getByRole('button').click();
    await expect(global.getByRole('note')).toContainText('常に利用でき');
    await expect(global.getByRole('switch', { name: 'このスキルを有効にする' })).toHaveCount(0);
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

test('[K02] corrects invalid MCP import, discovers a real local tool, and persists an edit and disable in the selected chat only', async ({ page }) => {
  const server = await createTestServer();
  try {
    const { selected, other, openChat } = await setup(page, server, 'config_mcp');
    const openMcp = async () => {
      const chatTools = page.getByRole('button', { name: 'チャット操作', exact: true });
      if (await chatTools.isVisible()) await chatTools.click();
      await page.getByRole('button', { name: 'このチャットのMCP（管理者）', exact: true }).click();
      const modal = page.getByRole('dialog');
      await expect(modal.getByRole('button', { name: 'JSON 取込', exact: true })).toBeVisible();
      return modal;
    };
    const name = 'proposal-local';
    let modal = await openMcp();
    await expect(modal.getByText('内蔵の成果物ツールは常に提供されます。', { exact: false })).toBeVisible();
    await expect(modal.getByLabel('操作ごとの許可を設定')).toHaveCount(0);
    await modal.getByRole('button', { name: 'JSON 取込', exact: true }).click();
    const config = modal.getByLabel('JSON 設定', { exact: true });
    await config.fill('{ invalid');
    await modal.getByRole('button', { name: '取り込む', exact: true }).click();
    await expect(modal.getByRole('alert')).toBeVisible();
    await expect(config).toHaveValue('{ invalid');
    await config.fill(JSON.stringify({ mcpServers: { [name]: { command: 'node', args: ['-e', localTool] } } }));
    await modal.getByRole('button', { name: '取り込む', exact: true }).click();
    await expect(modal.getByRole('heading', { name, exact: true })).toBeVisible();
    await modal.getByRole('button', { name: 'ツール一覧を更新', exact: true }).click();
    await expect(modal.getByText('proposal_read', { exact: true })).toBeVisible();
    await modal.getByText('接続・認証設定を編集', { exact: true }).click();
    await modal.getByLabel('メモ（任意）').fill('Only in the selected chat');
    await modal.getByRole('button', { name: '接続設定を保存', exact: true }).click();
    await expect(modal.locator('.mcp-config-header-card')).toContainText('Only in the selected chat');
    const enabled = modal.getByRole('switch', { name: name + ' の有効・無効を切り替え' });
    await expect(enabled).toBeChecked();
    await enabled.click();
    await expect(enabled).not.toBeChecked();

    await openChat(other);
    modal = await openMcp();
    await expect(modal.getByText('登録されたサーバーはありません。')).toBeVisible();

    await openChat(selected);
    modal = await openMcp();
    const listed = modal.locator('.skill-list-item-btn').filter({ hasText: name });
    await listed.click();
    await expect(modal.locator('.mcp-config-header-card')).toContainText('Only in the selected chat');
    await expect(modal.getByRole('switch', { name: name + ' の有効・無効を切り替え' })).not.toBeChecked();
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), false);
    await expect(modal.locator('.mcp-config-header-card')).toContainText(name);
    await decide(page, () => modal.getByRole('button', { name: '削除', exact: true }).click(), true);
    await expect(listed).toHaveCount(0);
    await openChat(selected);
    modal = await openMcp();
    await expect(modal.getByText('登録されたサーバーはありません。')).toBeVisible();
  } finally {
    await server.cleanup();
  }
});
