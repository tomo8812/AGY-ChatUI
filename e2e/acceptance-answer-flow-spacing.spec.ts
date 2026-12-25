import {expect,test,type Locator} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

async function expectGap(a:Locator,b:Locator,gap:number){
  await expect(a).toHaveCount(1);await expect(b).toHaveCount(1);
  await expect.poll(async()=>{
    const first=await a.boundingBox(),second=await b.boundingBox();
    return first&&second?Math.round((second.y-first.y-first.height)*100)/100:null;
  }).toBe(gap);
}

test('the common answer flow separates consecutive blocks without changing explicit nested gaps',async({page},testInfo)=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='answer_flow_actor',{client,userId}=await registerAndSeedAgy(app,username);
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Answer flow spacing'});
    const chatId=chat.data.chat.id,now=Date.now();
    const card=(text:string)=>`<card variant="soft"><text>${text}</text></card>`;
    const content=[
      card('単独の一枚目'),card('単独の二枚目'),
      '<text>異なるコンポーネント</text>',
      '<col>'+card('既定間隔一')+card('既定間隔二')+'</col>',
      '<col gap="0">'+card('間隔なし一')+card('間隔なし二')+'</col>',
      '<col gap="12px">'+card('指定間隔一')+card('指定間隔二')+'</col>',
      '<grid columns="1" gap="0">'+card('グリッド一')+card('グリッド二')+'</grid>',
      'インライン前 <badge color="success">表示</badge> インライン後',
    ].join('\n\n');
    app.ctx.db.createMessage({id:'answer-flow-message',chatId,userId,clientMessageId:null,role:'assistant',contentText:content,thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);await page.getByLabel('パスワード').fill('password123');await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const body=page.locator('.assistant-markdown .md-body');
    const root=(text:string)=>body.locator(':scope > [data-native-openui]').filter({hasText:text});
    const displayedCard=(text:string)=>body.locator('[data-oi-card]').filter({hasText:text});
    await expectGap(root('単独の一枚目'),root('単独の二枚目'),8);
    await expect(root('異なるコンポーネント')).toHaveCSS('margin-top','8px');
    await expectGap(displayedCard('既定間隔一'),displayedCard('既定間隔二'),8);
    await expectGap(displayedCard('間隔なし一'),displayedCard('間隔なし二'),0);
    await expectGap(displayedCard('指定間隔一'),displayedCard('指定間隔二'),12);
    await expectGap(displayedCard('グリッド一'),displayedCard('グリッド二'),0);
    await expect(body.locator('p').filter({hasText:'インライン前'}).locator('.answer-inline')).toHaveCount(1);
    await body.screenshot({path:testInfo.outputPath('answer-flow.png')});
  }finally{await app.cleanup();}
});
