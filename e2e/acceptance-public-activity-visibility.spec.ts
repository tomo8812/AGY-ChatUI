import {expect,test} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

test('public thoughts and commentary stay visible as tools arrive and after reload',async({page},testInfo)=>{
  test.setTimeout(90000);
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='activity_visibility_actor',{client,userId}=await registerAndSeedAgy(app,username);
    const chat=await client.request<{chat:{id:string;workspaceDir:string}}>('POST','/api/chats',{title:'Activity visibility'});
    const {id:chatId,workspaceDir}=chat.data.chat;
    const gate=(name:string)=>writeFile(join(workspaceDir,name),'');
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.locator('.composer-inner textarea').fill('[ACCEPTANCE_ACTIVITY_VISIBILITY]');
    await page.getByRole('button',{name:'送信',exact:true}).click();
    const response=page.locator('.msg-row.assistant').last();
    const history=response.locator('.message-activity');
    const timeline=history.locator('.activity-timeline');
    const one=response.getByText('公開進捗一。',{exact:true}),two=response.getByText('公開進捗二。',{exact:true});
    const thoughtOne=response.getByText('公開思考甲。'),thoughtTwo=response.getByText('公開思考乙。',{exact:true});
    const tool1=timeline.locator('.owui-tool-item').filter({hasText:'確認ツール一'}),tool2=timeline.locator('.owui-tool-item').filter({hasText:'確認ツール二'});
    await expect(one).toBeVisible();await expect(thoughtOne).toBeVisible();
    await expect(history).toHaveAttribute('open','');
    await expect(response.locator('.assistant-markdown')).toHaveText('公開進捗一。');
    await gate('.activity-tool-start');
    await expect(tool1).toContainText('実行中: 確認ツール一');
    // The same visible progress is reclassified as commentary, not deleted or
    // hidden by a closed disclosure. Ordinary tool rows have no card surface.
    await expect(timeline.getByText('公開進捗一。',{exact:true})).toBeVisible();
    await expect(thoughtOne).toBeVisible();
    await expect(one).toHaveCount(1);
    await expect(tool1).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
    await expect(tool1).toHaveCSS('border-radius','0px');
    await expect(tool1).toHaveCSS('padding','0px');
    await gate('.activity-tool-complete');
    await expect(thoughtTwo).toBeVisible();await expect(two).toBeVisible();
    await expect(tool1).not.toContainText('実行中:');
    await expect(one).toBeVisible();
    await gate('.activity-second-tool');
    await expect(tool2).toContainText('実行中: 確認ツール二');
    await expect(timeline.getByText('公開進捗二。',{exact:true})).toBeVisible();
    await expect(thoughtOne).toBeVisible();await expect(thoughtTwo).toBeVisible();await expect(one).toBeVisible();
    await gate('.activity-finish');
    await expect(response.locator('.assistant-markdown')).toHaveText('最終回答。');
    await expect.poll(()=>app.ctx.db.listMessages(userId,chatId).find(m=>m.role==='assistant')?.status).toBe('completed');
    const stored=app.ctx.db.listMessages(userId,chatId).find(m=>m.role==='assistant')!;
    expect(stored.activity?.map(entry=>entry.kind)).toEqual(['thoughts','content','tool','thoughts','content','tool','content','answer_end']);
    expect(stored.thoughtsText).toContain('公開思考甲。');expect(stored.thoughtsText).toContain('公開思考乙。');
    expect(stored.contentText).toContain('公開進捗一。');expect(stored.contentText).toContain('公開進捗二。');
    const assertFinal=async()=>{
      await expect(history).toHaveAttribute('open','');
      await expect(thoughtOne).toBeVisible();await expect(one).toBeVisible();await expect(thoughtTwo).toBeVisible();await expect(two).toBeVisible();
      await expect(timeline.locator('.owui-tool-item')).toHaveCount(2);
      const order=await timeline.locator(':scope > *').evaluateAll(nodes=>nodes.map(el=>el.textContent));
      expect(order).toHaveLength(6);
      for(const [i,text] of ['公開思考甲。','公開進捗一。','確認ツール一','公開思考乙。','公開進捗二。','確認ツール二'].entries())expect(order[i]).toContain(text);
      await expect(response.locator('.assistant-markdown')).toHaveText('最終回答。');
    };
    await assertFinal();
    await page.reload();await assertFinal();
    const head=tool1.getByRole('button',{name:'確認ツール一',exact:true});
    await head.click();await expect(head).toHaveAttribute('aria-expanded','true');await expect(tool1.locator('.owui-tool-body')).toContainText('fixture output');
    await head.click();await expect(head).toHaveAttribute('aria-expanded','false');
    const summary=history.locator('summary');await summary.click();await expect(one).toBeHidden();await summary.click();await expect(one).toBeVisible();
    await response.screenshot({path:testInfo.outputPath('ordered-unframed-activity.png')});
  }finally{await app.cleanup();}
});
