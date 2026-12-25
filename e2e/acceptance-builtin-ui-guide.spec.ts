import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('composed Markdown and UI examples render through the real answer surface', async ({ page }, testInfo) => {
  const server = await createTestServer({installDocRuntime:'off'});
  try {
    const username='guide_example';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Guide example'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id,now=Date.now();
    // Rendering is an independent contract from the replaceable authoring
    // policy (whose verbatim content is tested by builtin-ui-rules.test.ts).
    // Keep the complete prior rendering case, not a policy-dependent slice.
    const contentText=`### 1. 説明文・要点と本当に比較するカード
結論は「**同じ条件で比較すること**」が重要です。確認状況は <badge color="success">確認済み</badge> です。

理由：
- 条件がそろうと結果を比較しやすい。
- 未確認の項目は比較に含めない。

例えば次の二つのプランは、同じ利用条件で比較できます。

<grid minChildWidth="220" gap="12px">
  <card variant="outline" padding="16px" gap="8px">
    <row align="center" justify="between">
      <title size="md">ライト</title>
      <badge color="secondary">入門向け</badge>
    </row>
    <text size="sm" color="secondary">月間の利用が少ない個人利用向け。</text>
  </card>
  <card variant="outline" padding="16px" gap="8px">
    <row align="center" justify="between">
      <title size="md">スタンダード</title>
      <badge color="success">おすすめ</badge>
    </row>
    <text size="sm" color="secondary">日常的な業務利用に十分な容量と速度。</text>
  </card>
</grid>

### 2. 手元で試せるインタラクティブ試算

<card variant="soft" padding="16px" gap="12px">
  <define name="$count" value="50" />
  <title size="md">印刷費シミュレーター</title>
  <slider :value="$count" min="10" max="200" step="10" label="部数" unit="部" />
  <row align="center" justify="between">
    <text color="secondary">概算合計</text>
    <title size="lg" :text="$count * 180 + &quot;円&quot;" />
  </row>
</card>

### 3. 順序に意味がある手順

<list timeline gap="12px">
  <list-item title="準備" description="条件を確認する。" />
  <list-item title="実行" description="同じ条件で測定する。" />
  <list-item title="確認" description="結果を確認する。" />
</list>

<bold>「結果だけでなく条件も確認する」</bold>と覚えておきましょう。
`;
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
