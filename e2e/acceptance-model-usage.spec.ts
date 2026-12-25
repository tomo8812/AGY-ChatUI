import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test as base } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

type Account = Awaited<ReturnType<typeof createTestServer>> & Awaited<ReturnType<typeof registerAndSeedAgy>>;
const test = base.extend<{ account: Account }>({
  account: async ({ page }, use) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const username = 'actor_model_usage';
      const account = await registerAndSeedAgy(server, username, 'user:actor-model-usage@gmail.com');
      await page.goto(server.baseUrl);
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
      await use({ ...server, ...account });
    } finally {
      await server.cleanup();
    }
  },
});

test('[M02] select a model and compatible effort before the first send, then reopen that same chat', async ({ page, account }, testInfo) => {
  const selector = page.locator('.effort-trigger-btn');
  await expect(selector).toContainText('2.5 Pro');
  await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
  await selector.click();
  const effort = page.getByRole('dialog', { name: '思考レベル' });
  await expect(effort.locator('.reasoning-model svg')).toBeVisible();
  await effort.locator('.reasoning-model').click();
  const details = page.getByRole('dialog', { name: '詳細設定' });
  const title = details.getByRole('heading', { name: '詳細設定', exact: true });
  await expect(title).toHaveText('詳細設定');
  await expect(title.locator('svg')).toHaveCount(0);
  await expect(details.getByRole('button', { name: '閉じる', exact: true })).toHaveCount(0);
  const nav=details.locator('[data-screen-navigation]');
  await expect(nav).toHaveCount(1);
  await expect(nav).toHaveAttribute('aria-label','詳細設定から戻る');
  await expect(nav).toHaveCSS('width','44px');
  await expect(nav).toHaveCSS('height','44px');
  await details.screenshot({path:testInfo.outputPath('model-detail-title.png')});
  await details.getByRole('button', { name: /^モデル/ }).click();
  await details.getByRole('listbox').getByRole('option', { name: /Gemini 2\.5 Flash/ }).click();
  await expect(details.getByRole('status')).toHaveCount(0);
  await expect(details.getByRole('button', { name: /^モデル/ })).toContainText('Gemini 2.5 Flash');
  await details.getByRole('button', { name: '詳細設定から戻る' }).click();
  const slider = effort.getByRole('slider', { name: '思考レベル' });
  await expect(slider).toHaveAttribute('aria-valuemax', '1');
  // The Sites reference thumb is 40px; the SDK default is 14px when a
  // production CSS Modules build drops the reference style hooks.
  await expect(slider).toHaveCSS('width', '40px');
  await expect(slider).toHaveCSS('height', '40px');
  // v87 uses a canonical SDK CSS Modules slot, not a second alias class.
  await expect(slider).toHaveClass(/(?:^|\s)Slider_Thumb(?:\s|$)/);
  await expect(slider).not.toHaveClass(/(?:^|\s)_Thumb_[^\s]+/);
  const tray=effort.locator('.chat-effort');
  const box=await tray.boundingBox();
  if(!box) throw Error('missing detent tray');
  await expect(tray).toHaveCSS('height','72px');
  // Actual pointer path: continuous preview follows the finger, then
  // snaps and commits once on release. No input/label clone is mounted.
  await page.mouse.move(box.x+36,box.y+36);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width-36,box.y+36,{steps:6});
  await expect(tray).toHaveAttribute('data-tracking','');
  await page.mouse.up();
  await expect(tray).not.toHaveAttribute('data-tracking','');
  await expect(slider).toHaveAttribute('aria-valuenow','1');
  await slider.focus();
  await slider.press('Home');
  await expect(slider).toHaveAttribute('aria-valuenow', '0');
  await page.keyboard.press('Escape');
  await expect(effort).toBeHidden();
  await expect(selector).toContainText('2.5 Flash');

  const prompt = 'Use my chosen model for this conversation.';
  await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(prompt);
  await page.getByRole('button', { name: '送信', exact: true }).click();
  await expect(page.locator('.assistant-markdown').filter({ hasText: prompt })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeTruthy();
  const chatId = new URL(page.url()).searchParams.get('chatId')!;
  const { status, data } = await account.client.request<{
    chat: { modelId: string; effortValue: string };
    sessionOptions: { currentModelId: string; currentEffortValue: string };
  }>('GET', '/api/chats/' + chatId);
  expect(status).toBe(200);
  expect(data.chat).toMatchObject({ modelId: 'gemini-2.5-flash', effortValue: 'low' });
  expect(data.sessionOptions).toMatchObject({ currentModelId: 'gemini-2.5-flash', currentEffortValue: 'low' });
  await page.reload();
  await expect(selector).toContainText('2.5 Flash');
  await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
  await selector.click();
  await expect(effort.getByRole('slider', { name: '思考レベル' })).toHaveAttribute('aria-valuenow', '0');
});

test('[M03] manually refresh displayed usage without modifying the native profile', async ({ page, account }) => {
  const profile = account.ctx.db.getAgyProfile(account.userId);
  expect(profile).toBeTruthy();
  const settings = path.join(profile!.profileDir, '.gemini', 'antigravity-cli', 'settings.json');
  const before = await fs.readFile(settings, 'utf8');
  await page.getByTitle('アカウント別の利用枠を確認', { exact: true }).click();
  const popover = page.getByRole('dialog', { name: '利用枠とアカウント状態' });
  const refresh = popover.getByRole('button', { name: '利用枠を更新', exact: true });
  await expect(refresh).toBeEnabled();
  const manual = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/quota/refresh' &&
    response.request().method() === 'POST' && response.request().postDataJSON()?.auto !== true);
  await refresh.click();
  const result = await manual;
  expect(result.status()).toBe(200);
  expect(await result.json()).toMatchObject({ quota: { status: 'ok' } });
  await expect(popover.locator('.quota-group-card').first()).toBeVisible();
  expect(await fs.readFile(settings, 'utf8')).toBe(before);

  await popover.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(popover).toBeHidden();
  await page.reload();
  await page.getByTitle('アカウント別の利用枠を確認', { exact: true }).click();
  await expect(popover.locator('.quota-group-card').first()).toBeVisible();
  expect(await fs.readFile(settings, 'utf8')).toBe(before);
});

base('[M04] real agy acp catalog groups parenthesized effort variants and formats 5-hour/weekly quota windows', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'actor_real_acp_catalog';
    await registerAndSeedAgy(server, username, 'user:real-v2@gmail.com');
    await page.goto(server.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();

    const selector = page.locator('.effort-trigger-btn');
    await expect(selector).toContainText('Neon');
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await selector.click();
    const effort = page.getByRole('dialog', { name: '思考レベル' });
    await effort.locator('.reasoning-model').click();
    const details = page.getByRole('dialog', { name: '詳細設定' });
    await details.getByRole('button', { name: /^モデル/ }).click();
    const listbox = details.getByRole('listbox');
    for (const label of ['Gemini Neon', 'Gemini Carbon', 'Gemini Helium', 'Gemini Hydrogen', 'Orchestrator (Neon)', 'Orchestrator (Carbon)', 'Claude Opus 5.5', 'Claude Sonnet 5.5']) {
      await expect(listbox.getByRole('option', { name: label })).toBeVisible();
    }
    await listbox.getByRole('option', { name: 'Claude Opus 5.5' }).click();
    await expect(details.getByRole('button', { name: /^モデル/ })).toContainText('Claude Opus 5.5');
    await details.getByRole('button', { name: '詳細設定から戻る' }).click();
    const slider = effort.getByRole('slider', { name: '思考レベル' });
    await expect(slider).toHaveAttribute('aria-valuemax', '2');
    await page.keyboard.press('Escape');

    await page.getByTitle('アカウント別の利用枠を確認', { exact: true }).click();
    const popover = page.getByRole('dialog', { name: '利用枠とアカウント状態' });
    await popover.getByRole('button', { name: '利用枠を更新', exact: true }).click();
    await expect(popover).toContainText('Gemini models');
    await expect(popover).toContainText('Claude and GPT models');
    await expect(popover).toContainText('5時間の利用制限');
    await expect(popover).toContainText('週間利用上限');
    await expect(popover).toContainText('残り91%');
    await expect(popover).toContainText('残り64%');
    const rows = await popover.locator('.quota-bar-row').evaluateAll(items => items.flatMap(row => {
      const progress = row.querySelector('progress');
      if (!progress) return [];
      const bounds = row.getBoundingClientRect();
      const bar = progress.getBoundingClientRect();
      const head = row.querySelector('.quota-item-head')!.getBoundingClientRect();
      const label = row.querySelector('.quota-window-label')!.getBoundingClientRect();
      const pct = row.querySelector('.quota-pct')!.getBoundingClientRect();
      const recovery = row.querySelector('.quota-recovery')?.getBoundingClientRect();
      return [{
        left: Math.abs(label.left - bounds.left),
        right: Math.abs(pct.right - bounds.right),
        width: Math.abs(bar.width - bounds.width),
        barBelowHead: bar.top >= head.bottom,
        recoveryBelowBar: !recovery || recovery.top >= bar.bottom,
        progress: progress.value * 100,
      }];
    }));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(row.left).toBeLessThanOrEqual(1);
      expect(row.right).toBeLessThanOrEqual(1);
      expect(row.width).toBeLessThanOrEqual(1);
      expect(row.barBelowHead).toBe(true);
      expect(row.recoveryBelowBar).toBe(true);
    }
    expect(rows.map(row => row.progress)).toEqual(expect.arrayContaining([91,64]));

  } finally {
    await server.cleanup();
  }
});

base('model details only offer Back when an actually opened slider remains available',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const username='actor_model_parent';
    await registerAndSeedAgy(server,username,'user:real-v2@gmail.com');
    await page.goto(server.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const selector=page.locator('.effort-trigger-btn');
    await expect(selector).toContainText('Neon');
    await selector.click();
    const slider=page.getByRole('dialog',{name:'思考レベル'});
    const details=page.getByRole('dialog',{name:'詳細設定'});
    const nav=details.locator('[data-screen-navigation]');
    await slider.locator('.reasoning-model').click();
    await expect(nav).toHaveAttribute('data-screen-navigation','back');
    const choose=async(label:string)=>{
      await details.getByRole('button',{name:/^モデル/}).click();
      await details.getByRole('listbox').getByRole('option',{name:label}).click();
      await expect(details.getByRole('button',{name:/^モデル/})).toContainText(label);
      await expect(details.getByRole('status')).toHaveCount(0);
    };
    // Selecting a model without a slider removes the parent affordance.
    await choose('Orchestrator (Neon)');
    await expect(nav).toHaveCount(1);
    await expect(nav).toHaveAttribute('data-screen-navigation','close');
    await nav.click();
    await expect(details).toHaveCount(0);
    // Opening the single-mode model directly is a root, not a child.
    await selector.click();
    await expect(details).toBeVisible();
    await expect(nav).toHaveAttribute('data-screen-navigation','close');
    await choose('Claude Opus 5.5');
    await expect(nav).toHaveCount(1);
    await expect(nav).toHaveAttribute('data-screen-navigation','close');
    await nav.click();
    await expect(details).toHaveCount(0);
    await selector.click();
    await expect(slider.getByRole('slider')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(slider).toHaveCount(0);
  }finally{await server.cleanup();}
});
