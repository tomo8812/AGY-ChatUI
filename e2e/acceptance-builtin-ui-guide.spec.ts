import { expect, test } from '@playwright/test';
import { buildBuiltinUiRulesMarkdown } from '../server/src/rich/builtin-ui-rules.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('the built-in authoring guide examples render through the real answer surface', async ({ page }, testInfo) => {
  const server = await createTestServer({installDocRuntime:'off'});
  try {
    const username='guide_example';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Guide example'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id,now=Date.now();
    // Render the current generated guidance, not an independently maintained
    // fixture or a user's private answer. Its example content is the contract.
    const contentText=buildBuiltinUiRulesMarkdown().split('## 記述例')[1]!;
    server.ctx.db.createMessage({
      id:'guide-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText,thoughtsText:'',
      toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now,
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const answer=page.locator('.assistant-markdown');
    await expect(answer.locator('strong').filter({hasText:'同じ条件で比較すること'})).toBeVisible();
    await expect(answer.locator('.answer-inline [data-d-component=badge]').getByText('確認済み',{exact:true})).toBeVisible();
    await expect(answer.locator('li').filter({hasText:'未確認の項目は比較に含めない。'})).toBeVisible();
    const grid=answer.locator('[data-d-component=grid]');
    const cards=grid.locator('[data-oi-card]');
    await expect(cards).toHaveCount(2);
    await expect(grid).toHaveCSS('row-gap','12px');
    await expect(cards.first()).toHaveCSS('padding','16px');
    await expect(cards.first()).toHaveCSS('gap','8px');
    const boxes=await cards.evaluateAll(nodes=>nodes.map(node=>{
      const rect=node.getBoundingClientRect();return {x:rect.x,y:rect.y,right:rect.right};
    }));
    if(testInfo.project.name==='iphone-webkit') {
      expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
      expect(boxes[1].right).toBeLessThanOrEqual(390);
    }
    const slider=answer.getByRole('slider');
    await expect(answer.getByText('9000円',{exact:true})).toBeVisible();
    await slider.focus();
    await slider.press('ArrowRight');
    await expect(answer.getByText('10800円',{exact:true})).toBeVisible();
    const timeline=answer.locator('[data-d-component=list][data-d-connector=solid]');
    await expect(timeline.locator('[data-d-component=list-item]')).toHaveCount(3);
    await expect(timeline).toHaveCSS('gap','12px');
    await expect(answer.locator('.answer-inline').getByText('「結果だけでなく条件も確認する」',{exact:true})).toBeVisible();
    await expect(answer).not.toContainText('**');
  } finally {await server.cleanup();}
});
