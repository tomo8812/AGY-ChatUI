import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('Markdown code keeps a compact header and direct wrap/copy actions', async ({ page }) => {
  const server = await createTestServer({installDocRuntime:'off'});
  try {
    const username = 'markdown_code';
    const { client, userId } = await registerAndSeedAgy(server, username);
    const created = await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Code'});
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id, now = Date.now();
    const code = Array.from({length:16}, (_, i) => `print("${i}: ${'long line '.repeat(14)}")`).join('\n');
    server.ctx.db.createMessage({id:'markdown-code-answer',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'```python\n'+code+'\n```\n\n<code-block language="python" title="not a displayed title">print(1)</code-block>\n\n<code language="python">print(2)</code>',thoughtsText:'',toolCalls:[],attachments:[],
      artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable:true,
        value:{ writeText:async (value:string) => { document.documentElement.dataset.copiedCode = value; } } });
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();

    const cards = page.locator('.code-card');
    await expect(cards).toHaveCount(3);
    for(const block of await cards.all()){
      await expect(block.locator('.code-card-language')).toHaveText('Python');
      await expect(block.locator('.code-card-actions button')).toHaveCount(2);
      await expect(block.locator('.code-card-actions button').first()).toHaveAttribute('aria-label','折り返し');
      await expect(block.locator('.code-card-actions button').last()).toHaveAttribute('aria-label','コピー');
      await expect(block).not.toContainText('not a displayed title');
      const controls = block.locator('.code-card-actions button');
      await expect(controls.locator('span')).toHaveCount(0);
      for (const button of await controls.all()) {
        const paint = await button.evaluate(el => ({border:getComputedStyle(el).borderWidth,before:getComputedStyle(el,'::before').content,after:getComputedStyle(el,'::after').content}));
        expect(paint).toEqual({border:'0px',before:'none',after:'none'});
      }
    }
    const card=cards.first();
    const head = card.locator('.code-card-head');
    const actions = head.getByRole('group',{name:'コードの操作'});
    const copy = actions.getByRole('button',{name:'コピー',exact:true});
    const wrap = actions.getByRole('button',{name:'折り返し',exact:true});
    const pre = card.locator('pre');
    await expect(head.locator('.code-card-language')).toHaveText('Python');
    await expect(actions.getByRole('button')).toHaveCount(2);
    await expect(actions.getByRole('button').first()).toHaveAttribute('aria-label','折り返し');
    await expect(actions.getByRole('button').last()).toHaveAttribute('aria-label','コピー');
    await expect(actions.getByRole('button',{name:'コードのその他の操作'})).toHaveCount(0);
    await expect(wrap).toHaveAttribute('aria-pressed','false');
    await expect(wrap).toHaveAttribute('title','折り返し');
    const metrics = await head.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const label = node.querySelector('.code-card-language')!.getBoundingClientRect();
      const controls = node.querySelector('.code-card-actions')!.getBoundingClientRect();
      const [wrap,copy]=Array.from(node.querySelectorAll('.code-card-actions button'),button=>button.getBoundingClientRect());
      return {height:bounds.height,dy:Math.abs((label.top+label.height/2)-(controls.top+controls.height/2)),
        fits:label.right <= wrap.left && wrap.right <= copy.left && copy.right <= bounds.right,
        wrapWidth:wrap.width,wrapHeight:wrap.height,copyWidth:copy.width,copyHeight:copy.height};
    });
    expect(metrics.height).toBeLessThanOrEqual(48);
    expect(metrics.dy).toBeLessThanOrEqual(1);
    expect(metrics.fits).toBe(true);
    const mobile = await page.locator('html').getAttribute('data-device-class') === 'mobile-touch';
    for(const size of [metrics.wrapWidth,metrics.wrapHeight,metrics.copyWidth,metrics.copyHeight]){
      expect(size).toBeGreaterThanOrEqual(mobile?44:34);
    }
    // Wrapping changes only layout, not the code itself or its clipboard bytes.
    await expect.poll(()=>pre.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(true);
    await wrap.click();
    await expect(wrap).toHaveAttribute('aria-pressed','true');
    await expect(wrap).toHaveAttribute('title','折り返しを解除');
    await expect(pre).toHaveClass(/wrapped/);
    await expect.poll(()=>pre.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
    await expect(pre.locator('code')).toHaveText(code);
    await copy.click();
    await expect(page.locator('html')).toHaveAttribute('data-copied-code',code);
    await expect(actions.getByRole('button',{name:'コピー済',exact:true})).toBeVisible();

    // The same native button toggles off with the keyboard; no popup is opened.
    await wrap.focus();
    await wrap.press('Space');
    await expect(wrap).toHaveAttribute('aria-pressed','false');
    await expect(pre).not.toHaveClass(/wrapped/);
    await expect.poll(()=>pre.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(true);
    await expect(pre.locator('code')).toHaveText(code);
    await expect(page.getByRole('menuitem',{name:'折り返し',exact:true})).toHaveCount(0);
  } finally { await server.cleanup(); }
});
