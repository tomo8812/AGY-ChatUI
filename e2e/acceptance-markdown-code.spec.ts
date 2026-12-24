import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('Markdown code keeps a compact header and all source actions', async ({ page }) => {
  const server = await createTestServer({installDocRuntime:'off'});
  try {
    const username = 'markdown_code';
    const { client, userId } = await registerAndSeedAgy(server, username);
    const created = await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Code'});
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id, now = Date.now();
    const code = Array.from({length:16}, (_, i) => `print("${i}: ${'long line '.repeat(14)}")`).join('\n');
    server.ctx.db.createMessage({id:'markdown-code-answer',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'```python\n'+code+'\n```',thoughtsText:'',toolCalls:[],attachments:[],
      artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable:true,
        value:{ writeText:async (value:string) => { document.documentElement.dataset.copiedCode = value; } } });
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();

    const card = page.locator('.code-card');
    await expect(card).toHaveCount(1);
    const head = card.locator('.code-card-head');
    const actions = head.getByRole('group',{name:'コードの操作'});
    const copy = actions.getByRole('button',{name:'コピー',exact:true});
    const menu = actions.getByRole('button',{name:'コードのその他の操作'});
    await expect(head.locator('.code-card-language')).toHaveText('Python');
    await expect(actions.getByRole('button')).toHaveCount(2);
    const metrics = await head.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const label = node.querySelector('.code-card-language')!.getBoundingClientRect();
      const controls = node.querySelector('.code-card-actions')!.getBoundingClientRect();
      return {height:bounds.height,dy:Math.abs((label.top+label.height/2)-(controls.top+controls.height/2)),
        fits:label.right <= controls.left && controls.right <= bounds.right};
    });
    expect(metrics.height).toBeLessThanOrEqual(48);
    expect(metrics.dy).toBeLessThanOrEqual(1);
    expect(metrics.fits).toBe(true);
    await copy.click();
    await expect(page.locator('html')).toHaveAttribute('data-copied-code',code);
    await expect(actions.getByRole('button',{name:'コピー済',exact:true})).toBeVisible();

    await menu.click();
    await page.getByRole('menuitem',{name:'折り返し',exact:true}).click();
    await expect(card.locator('pre')).toHaveClass(/wrapped/);
    await menu.click();
    await page.getByRole('menuitem',{name:'折り返しを解除',exact:true}).click();
    await expect(card.locator('pre')).not.toHaveClass(/wrapped/);
    await menu.click();
    await page.getByRole('menuitem',{name:'畳む',exact:true}).click();
    await expect(card.locator('pre')).toHaveCount(0);
    await menu.click();
    await page.getByRole('menuitem',{name:'展開',exact:true}).click();
    await expect(card.locator('pre code')).toHaveText(code);
    await menu.click();
    const [file] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('menuitem',{name:'ファイルとして保存',exact:true}).click()]);
    expect(file.suggestedFilename()).toBe('snippet.py');
    expect(await readFile((await file.path())!, 'utf8')).toBe(code+'\n');
  } finally { await server.cleanup(); }
});
