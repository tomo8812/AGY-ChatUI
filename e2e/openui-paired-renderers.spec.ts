import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

const ui=[
  '// title: Shared renderer contract',
  'root = Row([Card([Title("共同計測", "md"), Text("記録 " + $n + " / " + $tag), actions, field])])',
  'actions = Row([Button("1増やす", @Set($n,$n+1)), Button("次へ", @ToAssistant("結果を説明して"))])',
  'field = Input($tag, "記録名")',
  '$n = 1','$tag = "開始"',
].join('\n');
const markdown=['回答の前文。','','```openui',ui,'```','','回答の後文。'].join('\n');

test('same saved assistant answer: upstream desktop and Konsta PWA preserve state, source and the action boundary',async({page},info)=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try {
    const user=await registerAndSeedAgy(server,'paircontract');
    const {chat}=(await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'共通契約'})).data;
    server.ctx.db.createMessage({id:'paired-renderer',userId:user.userId,chatId:chat.id,role:'assistant',status:'completed',contentText:markdown});
    const posts:string[]=[],external:string[]=[];
    await page.route('**/*',route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.protocol.startsWith('http')&&u.origin!==server.baseUrl){external.push(u.origin);return route.abort();}
      if(req.method()==='POST'&&u.pathname==='/api/chats/'+chat.id+'/messages'){posts.push(req.url());return route.abort();}
      return route.continue();
    });
    await page.goto(server.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill('paircontract');await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const host=page.locator('[data-native-openui]'),answer=host.locator('.agy-openui-surface');
    await expect(answer.getByRole('heading',{name:'共同計測'})).toBeVisible({timeout:45000});
    if(info.project.name==='pc-chromium'){
      await expect(answer.locator('.agy-openui-ios')).toHaveCount(0);
      await expect(answer.locator('.agy-openui-desktop-pass-through')).toHaveCount(1);
    }else{
      await expect(answer.locator('.agy-openui-ios.k-ios')).toHaveCount(1);
    }
    await expect(answer.getByText('記録 1 / 開始',{exact:true})).toBeVisible();
    await answer.getByRole('button',{name:'1増やす'}).click();
    await answer.getByRole('textbox',{name:'記録名'}).fill('更新');
    await expect(answer.getByText('記録 2 / 更新',{exact:true})).toBeVisible();
    await answer.getByRole('button',{name:'次へ'}).click();
    const confirm=host.getByRole('group',{name:'操作の確認'});await expect(confirm.locator('pre')).toHaveText('結果を説明して');
    await confirm.getByRole('button',{name:'キャンセル'}).click();await expect(confirm).toHaveCount(0);
    await expect(host.getByText('UI の原文',{exact:true})).toHaveCount(0);
    await expect(page.getByText('回答の前文。',{exact:true})).toBeVisible();
    await expect(page.getByText('回答の後文。',{exact:true})).toBeVisible();
    expect(server.ctx.db.getMessage(user.userId,'paired-renderer')?.contentText).toBe(markdown);
    expect(posts).toEqual([]);expect(external).toEqual([]);
    await page.screenshot({path:info.outputPath('paired-renderer.png')});
  }finally{await server.cleanup();}
});
