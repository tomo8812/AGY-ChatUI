import {expect,test,type Locator} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

async function expectOneLine(line:Locator,before:string,after:string){
  await expect(line).toBeVisible();
  await expect(line.locator('.katex')).toHaveCount(1);
  await expect(line.locator('.katex-display')).toHaveCount(0);
  await expect.poll(()=>line.evaluate((el,{before,after})=>{
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    let a:DOMRect|undefined,b:DOMRect|undefined;
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      const text=node.textContent??'';
      for(const [word,assign] of [[before,(r:DOMRect)=>a=r],[after,(r:DOMRect)=>b=r]] as const){
        const i=text.indexOf(word);if(i<0)continue;
        const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+word.length);assign(range.getBoundingClientRect());
      }
    }
    const math=el.querySelector('.katex')!.getBoundingClientRect();
    return Boolean(a&&b&&Math.abs(a.top-b.top)<2&&math.right<=b.right+2&&math.left>=a.left+1&&math.bottom>b.top&&math.top<b.bottom);
  },{before,after})).toBe(true);
}

test('inline math and strong punctuation stay in ordinary and native answer prose',async({page},testInfo)=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='math_emphasis_actor',{client,userId}=await registerAndSeedAgy(app,username);
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Math and strong'});
    const chatId=chat.data.chat.id,now=Date.now();
    const content=[
      '数式前 $x^2$ 数式後',
      'タグ前 <math inline="true">y^2</math> タグ後',
      '省略前 <math inline>z^2</math> 省略後',
      '値は**「重要」**です。次は**(必要)**です。最後は**成功。**でした。',
      '標準の***強調***と`**コード**`、\\*\\*文字\\*\\*、_斜体_。',
      'リンクは[許可済み](https://example.test)と[無効](javascript:alert(1))。',
      '$$\n\\frac{1}{2}\n$$',
      '<math>u=7</math>',
      '<text>UI前 $w^2$ UI後</text>',
      '<text>混在前 <math inline="true">v^2</math> 混在後</text>',
      '<text>UIは**「重要UI」**です。**(確認UI)**です。***重ねUI***。\\*\\*原文UI\\*\\*</text>',
      '<markdown>文書前 $q^2$ 文書後\n\n$$\nq=3\n$$</markdown>',
      '```text\n<math inline="true">no</math> **literal**\n```',
    ].join('\n\n');
    app.ctx.db.createMessage({id:'math-emphasis-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:content,
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const answer=page.locator('.assistant-markdown');
    await expect(answer).toBeVisible();
    for(const [before,after] of [['数式前','数式後'],['タグ前','タグ後'],['省略前','省略後']] as const){
      const p=answer.locator('p').filter({hasText:before}).filter({hasText:after});
      await expect(p).toHaveCount(1);
      await expectOneLine(p,before,after);
    }
    for(const text of ['「重要」','(必要)','成功。','「重要UI」','(確認UI)'])await expect(answer.locator('strong').filter({hasText:text})).toHaveCount(1);
    await expect(answer.locator('em strong').filter({hasText:'強調'})).toHaveCount(1);
    await expect(answer.locator('em strong').filter({hasText:'重ねUI'})).toHaveCount(1);
    await expect(answer.locator('code').filter({hasText:'**コード**'})).toBeVisible();
    await expect(answer.locator('p').filter({hasText:'**文字**'})).toHaveCount(1);
    await expect(answer.locator('[data-oi-flow="text"]').filter({hasText:'**原文UI**'})).toHaveCount(1);
    const link=answer.getByRole('link',{name:'許可済み'});await expect(link).toHaveAttribute('href','https://example.test');
    await expect(answer.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(answer.locator('.katex-display')).toHaveCount(3);
    for(const [before,after] of [['UI前','UI後'],['混在前','混在後']] as const){
      const line=answer.locator('[data-oi-flow="text"]').filter({hasText:before}).filter({hasText:after});
      await expectOneLine(line,before,after);
    }
    await expectOneLine(answer.locator('.agy-openui-surface p').filter({hasText:'文書前'}),'文書前','文書後');
    await expect(answer.locator('pre').filter({hasText:'**literal**'})).toBeVisible();
    await answer.screenshot({path:testInfo.outputPath('inline-math-and-strong.png')});
  }finally{await app.cleanup();}
});
