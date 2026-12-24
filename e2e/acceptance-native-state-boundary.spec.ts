import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

test('the real guarded native store rejects a proposed state that makes an action exceed its budget',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const username='guarded_source',{client,userId}=await registerAndSeedAgy(server,username);
    const result=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Native store boundary'});
    const chatId=result.data.chat.id,now=Date.now();
    const source='<col><define name="$name" value="&quot;&quot;"/><input :value="$name" label="名前"/><text :text="$name"/><button :action="Action([@Set($name, $name + $name)])">倍にする</button></col>';
    server.ctx.db.createMessage({id:'native-store-source',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:source,thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    const writes:string[]=[];
    page.on('request',req=>{if(req.method()==='POST'&&new URL(req.url()).pathname==='/api/chats/'+chatId+'/messages')writes.push(req.url())});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const native=page.locator('[data-native-openui]');
    const field=native.getByRole('textbox',{name:'名前'});
    await field.fill('ok');
    await expect(native.getByText('ok',{exact:true})).toBeVisible();
    await native.getByRole('button',{name:'倍にする'}).click();
    await expect(field).toHaveValue('okok');
    // The raw edit is under the field's UTF-16 limit, but the proposed
    // state would make its dependent Set expression exceed 4096. The
    // actual decorated renderer store must stop before committing.
    await field.fill('a'.repeat(3000));
    await expect(native.getByRole('status')).toContainText('UI の処理量上限を超えるため、状態を変更しませんでした。');
    await expect(field).toHaveCount(0);
    expect(writes).toHaveLength(0);
    expect(server.ctx.db.listMessages(userId,chatId).map(m=>m.contentText)).toEqual([source]);
  }finally{await server.cleanup()}
});
