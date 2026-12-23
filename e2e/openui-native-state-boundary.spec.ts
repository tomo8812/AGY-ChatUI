import { expect,test } from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
test('native store accepts a bounded list edit and declines an over-budget view before committing',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const user=await registerAndSeedAgy(server,'native_state');
    const chat=(await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Native state'})).data.chat.id;
    const source=[
      'root = Col([Text("件数: " + @Count($items)), Col(@Each(@Range(0,$rows), "i", Text(i + ""))), Button("項目を追加", @Set($items,@Append($items,"B"))), Button("上限を確認", @Set($rows,10001))])',
      '$items = ["A"]',
      '$rows = 2',
    ].join('\n');
    server.ctx.db.createMessage({id:'native-state-source',userId:user.userId,chatId:chat,role:'assistant',status:'completed',contentText:source,createdAt:Date.now()});
    const errors:string[]=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.goto(server.baseUrl+'/?chatId='+chat);
    await page.getByLabel('ユーザー名').fill('native_state');await page.getByLabel('パスワード').fill('password123');await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const view=page.locator('[data-native-openui]');
    await expect(view.getByText('件数: 1',{exact:true})).toBeVisible();
    await view.getByRole('button',{name:'項目を追加'}).click();await expect(view.getByText('件数: 2',{exact:true})).toBeVisible();
    await view.getByRole('button',{name:'上限を確認'}).click();await expect(view.getByText('この操作は UI の処理量上限を超えるため、状態を変更しませんでした。')).toBeVisible();
    await expect(view.getByRole('button',{name:'項目を追加'})).toHaveCount(0);
    await page.reload();await expect(view.getByText('件数: 1',{exact:true})).toBeVisible();
    expect(server.ctx.db.getMessage(user.userId,'native-state-source')?.contentText).toBe(source);
    expect(errors).toEqual([]);
  }finally{await server.cleanup();}
});
