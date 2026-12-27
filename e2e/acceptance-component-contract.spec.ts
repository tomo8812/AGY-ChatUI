import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { COMPONENT_EXAMPLES } from '../server/src/rich/intelligent-ui-components.js';
import { buildSyntheticPng } from './fixtures/syntheticAssets';

test('the published UI contract renders and connects local operations using actual chat resources', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'ui_contract_examples';
    const { client, userId } = await registerAndSeedAgy(server, username);
    const chat = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'UI contract' });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    const { artifact } = await server.ctx.artifactService.createArtifact({
      userId, chatId, scopeKind:'chat', relPath:'ui-contract-image.png',
      content:buildSyntheticPng(120, 80), actorKind:'ai',
    });

    // Exercise the exact shipped examples, substituting only the real
    // chat-owned image ID required by the documented Image contract.
    const contentText = COMPONENT_EXAMPLES.map(([label, markup]) =>
      '### ' + label + '\n\n' + markup.replace('/api/files/FILE_ID/content', '/api/files/' + artifact.id + '/content')
    ).join('\n\n');
    const now = Date.now();
    server.ctx.db.createMessage({
      id:'ui-contract-examples', chatId, userId, clientMessageId:null, role:'assistant',
      contentText, thoughtsText:'', toolCalls:[], attachments:[], artifactIds:[artifact.id],
      status:'completed', runId:null, errorMessage:null, createdAt:now, updatedAt:now,
    });
    // Neither map tiles nor any other third-party service may be fetched by
    // this deterministic CI case. Image bytes must come from the real host.
    await page.route(/^https?:\/\//, route =>
      new URL(route.request().url()).origin === new URL(server.baseUrl).origin ? route.continue() : route.abort()
    );
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name:'ログイン', exact:true }).click();
    const answer = page.locator('.assistant-markdown');
    // The prose example has two inline components; the other examples have
    // one root each. The renderer should mount every documented example.
    await expect(answer.locator('[data-native-openui]')).toHaveCount(COMPONENT_EXAMPLES.length + 1);
    // Wait for all lazy answer surfaces, not just their loading wrappers.
    await expect(answer.locator('[data-native-openui] .agy-openui-surface')).toHaveCount(COMPONENT_EXAMPLES.length + 1);
    await expect(answer.getByRole('row', { name:'ノート 7' })).toBeVisible();
    await expect(answer.locator('.recharts-responsive-container')).toBeVisible();
    await expect(answer.getByRole('img', { name:'円の位置' })).toBeVisible();
    const image = answer.locator('img[alt="会話に添付された比較写真"]');
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(120);
    await expect(answer.getByText('240円', { exact:true })).toBeVisible();
    const slider = answer.getByRole('slider');
    await slider.focus();
    await slider.press('ArrowRight');
    await expect(answer.getByText('360円', { exact:true })).toBeVisible();
    await answer.getByText('B', { exact:true }).click();
    await expect(answer.getByText('詳細', { exact:true })).toBeVisible();
    const form = answer.locator('form');
    await form.getByRole('textbox', { name:/冊数/ }).fill('4');
    expect(server.ctx.db.listMessages(userId, chatId).filter(m => m.role === 'user')).toHaveLength(0);
    await expect(answer.locator('.agy-openui-diagnostic')).toHaveCount(0);
    const submitted=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/chats/'+chatId+'/messages'&&res.request().method()==='POST');
    await form.getByRole('button', { name:'入力内容を送信' }).click();
    expect((await submitted).ok()).toBe(true);
    await expect(answer.getByRole('group', { name:'操作の確認' })).toHaveCount(0);
    expect(server.ctx.db.listMessages(userId, chatId).filter(m=>m.role==='user').map(m=>m.contentText)).toEqual(['冊数: 4']);
  } finally {
    await page.close();
    await server.cleanup();
  }
});
