import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const answer = [
  '<ui state={{ done:["bags"], section:"plan", cardSelected:false }}>',
  '<ui:selectable_card id="prep-card" selectedWhen="$state.cardSelected" onClick={[{type:"toggle_state",key:"cardSelected"}]}>',
  '<ui:checklist id="prep" bindKey="done" items={[{ id:"bags", title:"荷物をまとめる" }, { id:"tickets", title:"チケットを準備", description:"二人分の控えを保存します" }]} />',
  '</ui:selectable_card>',
  '<ui:checklist id="static" items={[{ id:"confirmed", title:"予約を確定", checked:true }, {id:"pending",title:"天気を確認"}]} />',
  '<ui:tabs id="sections" bind="section">',
  '<ui:tab id="plan" label="旅程"><ui:text>旅程の説明</ui:text></ui:tab>',
  '<ui:tab id="budget" label="予算"><ui:text>予算の説明</ui:text></ui:tab>',
  '<ui:tab id="notes" label="補足"><ui:text>補足の説明</ui:text></ui:tab>',
  '</ui:tabs>',
  '<ui:carousel id="stops" itemMinWidthPx={340}>',
  ...Array.from({length:7},(_,i)=>'<ui:text>候補 '+(i+1)+'</ui:text>'),
  '</ui:carousel>',
  '<ui:carousel id="quiet" itemMinWidthPx={340} showIndicators={false}>',
  ...Array.from({length:5},(_,i)=>'<ui:text>別候補 '+(i+1)+'</ui:text>'),
  '</ui:carousel>',
  '<ui:carousel id="short" itemMinWidthPx={120}><ui:text>一枚だけ</ui:text></ui:carousel>',
  '</ui>',
].join('\n');

test('checklist feedback and inline navigation stay in the answer', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_inline_navigation', 'user:qa-inline-navigation');
    const created = await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'旅の準備'});
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    app.ctx.db.createMessage({userId,chatId,id:'qa-inline-nav-answer',role:'assistant',contentText:answer,status:'completed'});
    await page.goto(new URL('/?chatId='+chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill('qa_inline_navigation');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const node=(id:string)=>page.locator('[data-rich-node-id="'+id+'"]');
    const prep=node('prep');
    const ticket=prep.getByRole('checkbox',{name:'チケットを準備',exact:true});
    await expect(prep.getByRole('status')).toHaveText('2件中 1件完了');
    await expect(ticket).toHaveAccessibleDescription('二人分の控えを保存します');
    await expect(ticket).not.toBeChecked();
    const description=prep.getByText('二人分の控えを保存します',{exact:true});
    if(info.project.name==='iphone-webkit')await description.tap();else await description.click();
    await expect(ticket).toBeChecked();
    await expect(node('prep-card').locator('.rich-selectable').first()).toHaveAttribute('aria-pressed','false');
    await expect(prep.getByRole('status')).toHaveText('2件中 2件完了');
    await ticket.press('Space');
    await expect(ticket).not.toBeChecked();
    await expect(node('static').getByRole('checkbox')).toHaveCount(0);
    await expect(node('static').getByText('完了',{exact:true})).toHaveCount(1);

    const tabs=node('sections');
    const plan=tabs.getByRole('tab',{name:'旅程',exact:true});
    await plan.focus();
    await plan.press('ArrowRight');
    const budget=tabs.getByRole('tab',{name:'予算',exact:true});
    await expect(budget).toBeFocused();
    await expect(budget).toHaveAttribute('aria-selected','true');
    await budget.press('Tab');
    await expect(tabs.getByRole('tabpanel',{name:'予算',exact:true})).toBeFocused();
    await expect(tabs.getByRole('tabpanel',{name:'旅程',exact:true})).toHaveCount(0);

    const stops=node('stops');
    const track=stops.getByRole('group',{name:'横に移動できる項目'});
    const start=stops.getByRole('button',{name:'前の項目',exact:true});
    const next=stops.getByRole('button',{name:'次の項目',exact:true});
    const count=stops.getByRole('status',{name:'表示位置'});
    await expect(count).toHaveText(/^1 \/ \d+$/);
    await expect(start).toHaveAttribute('aria-disabled','true');
    if(info.project.name==='iphone-webkit')await next.tap();else await next.click();
    await expect(count).toHaveText(/^2 \/ \d+$/);
    await track.focus();
    await track.press('End');
    await expect(next).toHaveAttribute('aria-disabled','true');
    await expect.poll(()=>track.evaluate(el=>el.scrollWidth-el.clientWidth-el.scrollLeft)).toBeLessThan(2);
    await track.press('Home');
    await expect(count).toHaveText(/^1 \/ \d+$/);
    await expect(node('quiet').getByRole('status')).toHaveCount(0);
    await expect(node('quiet').getByRole('group',{name:'横に移動できる項目'})).toHaveAttribute('tabindex','0');
    await expect(node('short').getByRole('status')).toHaveCount(0);
    await page.screenshot({path:info.outputPath('inline-navigation.png'),animations:'disabled'});
  } finally { await app.cleanup(); }
});

test('phone dark checklist paints completion without changing its hit target or metadata', async ({ page, hasTouch }, info) => {
  test.skip(!hasTouch, 'Native-inspired phone checklist presentation');
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  const app=await createTestServer({ installDocRuntime:'off' });
  try {
    const {client,userId}=await registerAndSeedAgy(app,'qa_dark_check_finish');
    const made=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'準備を確認'});
    const chatId=made.data.chat.id;
    const content=[
      '<ui state={{ done:[], option:false }}>',
      '<ui:checklist id="proof" bindKey="done" items={[{id:"papers", title:"資料を確認", description:"原稿と照らし合わせる", meta:"提出前"}]} />',
      '<ui:checkbox bind="option" label="別の設定" />',
      '<ui:button label="リセット" onClick={[{type:"reset_state",keys:["done"]}]} />',
      '</ui>',
    ].join('\n');
    app.ctx.db.createMessage({userId,chatId,id:'qa-phone-list',role:'assistant',contentText:content,status:'completed'});
    await page.goto(new URL('/?chatId='+chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill('qa_dark_check_finish');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const list=page.locator('[data-rich-node-id="proof"]');
    const check=list.getByRole('checkbox',{name:'資料を確認'});
    const title=list.getByText('資料を確認',{exact:true});
    const detail=list.getByText('原稿と照らし合わせる');
    const meta=list.getByText('提出前');
    const separate=page.getByRole('checkbox',{name:'別の設定'});
    await expect(check).not.toBeChecked();
    await expect(check).toHaveCSS('width','20px');
    await expect(check).toHaveCSS('border-top-color','rgb(112, 112, 112)');
    await expect(separate).toHaveCSS('width','18px');
    await expect(list.getByRole('status')).toHaveText('1件中 0件完了');
    const row=check.locator('xpath=..');
    const size=(await row.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(44);
    // Press the end of the native label, outside the painted disc.
    await row.tap({position:{x:size.width-8,y:size.height/2}});
    await expect(check).toBeChecked();
    await expect(check).toHaveCSS('background-color','rgb(234, 234, 234)');
    await expect(title).toHaveCSS('text-decoration-line','line-through');
    await expect(detail).toHaveCSS('text-decoration-line','none');
    await expect(meta).toHaveCSS('text-decoration-line','none');
    await expect(check).toHaveAccessibleDescription('原稿と照らし合わせる');
    await expect(list.getByRole('status')).toHaveText('1件中 1件完了');
    await expect(list.getByRole('progressbar')).toHaveCount(0);
    expect((await row.boundingBox())!.height).toBeCloseTo(size.height,0);
    await list.screenshot({path:info.outputPath('phone-checklist-completion.png'),scale:'device'});
    await page.getByRole('button',{name:'リセット',exact:true}).tap();
    await expect(check).not.toBeChecked();
    await expect(title).toHaveCSS('text-decoration-line','none');
    await expect(list.getByRole('status')).toHaveText('1件中 0件完了');
    await check.press('Space');
    await expect(check).toBeChecked();
    await page.emulateMedia({colorScheme:'light'});
    await expect(title).toHaveCSS('text-decoration-line','none');
    await expect(check).toHaveCSS('width','18px');
  } finally { await app.cleanup(); }
});

test('an invalid nested form does not block the independent outer submission', async ({page}) => {
  const app = await createTestServer({installDocRuntime:'off'});
  try {
    const {client,userId}=await registerAndSeedAgy(app,'qa_separate_form_scopes','user:qa-separate-form-scopes');
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'フォームの境界'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id;
    const content=[
      '<ui state={{ base:3, quantity:3, outerSent:0, innerSent:0 }}>',
      '<ui:text id="submission-status" content={"外: " + $state.outerSent + " / 内: " + $state.innerSent} />',
      '<ui:form id="outer" onSubmit={[{type:"set_state",key:"outerSent",valueExpr:"$state.base"}]}>',
      '<ui:number_input id="base" label="基本数" min={1} max={9} bind="base" />',
      '<ui:form id="inner" onSubmit={[{type:"set_state",key:"innerSent",valueExpr:"$state.quantity"}]}>',
      '<ui:number_input id="quantity" label="追加数" min={1} max={9} bind="quantity" />',
      '</ui:form>',
      '</ui:form>',
      '</ui>',
    ].join('\n');
    app.ctx.db.createMessage({userId,chatId,id:'qa-two-forms',role:'assistant',contentText:content,status:'completed'});
    await page.goto(new URL('/?chatId='+chatId,app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill('qa_separate_form_scopes');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const inner=page.getByRole('spinbutton',{name:'追加数',exact:true});
    const status=page.locator('[data-rich-node-id="submission-status"]');
    await expect(status).toHaveText('外: 0 / 内: 0');
    await inner.fill('21');
    await page.locator('[data-rich-node-id="outer"] > form > button[type="submit"]').click();
    await expect(status).toHaveText('外: 3 / 内: 0');
    await inner.press('Enter');
    await expect(status).toHaveText('外: 3 / 内: 0');
    await inner.fill('6');
    await inner.press('Enter');
    await expect(status).toHaveText('外: 3 / 内: 6');
  } finally { await app.cleanup(); }
});
