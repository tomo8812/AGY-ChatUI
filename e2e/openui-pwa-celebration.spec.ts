import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

// Play/Celebration.swift and Play/Celebration/CelebrationHost.swift, ddaec487.
// A saved true is not a rising edge; two mounted answers do not share an input clock.
test('PWA celebration follows answer-local intent, lifetime and reduced motion', async ({page}, info) => {
  test.skip(info.project.name !== 'iphone-webkit','The Konsta presentation is mobile-only.');
  const server=await createTestServer({installDocRuntime:'off'});
  try {
    await page.emulateMedia({reducedMotion:'no-preference'});
    const username='swift_celebration';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const result=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'演出検証'});
    const chatId=result.data.chat.id;
    const answer = (n: number) => [
      '<col><define name="$n" value="' + n + '" /><text :text="&quot;演出 &quot; + $n" />',
      '<button :action="Action([@Set($n, $n + 1)])">進める</button><celebration :when="$n % 2 == 1" /></col>',
    ].join('\n');
    for (const n of [0,1]) server.ctx.db.createMessage({id:'celebration-'+n,userId,chatId,role:'assistant',status:'completed',contentText:answer(n)});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const surfaces=page.locator('[data-native-openui] .agy-pwa-program');
    await expect(surfaces).toHaveCount(2);
    const target=surfaces.filter({has:page.getByText('演出 0',{exact:true})});
    // Capture the message's stable root before the text changes.
    const position=await surfaces.evaluateAll(nodes=>nodes.findIndex(n=>n.textContent?.includes('演出 0')));
    expect(position).toBeGreaterThanOrEqual(0);
    await expect(target.getByText('演出 0',{exact:true})).toBeVisible();
    const local=surfaces.nth(position), other=surfaces.nth(1-position);
    const pieces=local.locator('.agy-pwa-confetti > i');
    await expect(surfaces.locator('.agy-pwa-confetti')).toHaveCount(0);
    await local.getByRole('button',{name:'進める'}).click();
    await expect(local.getByText('演出 1',{exact:true})).toBeVisible();
    await expect(pieces).toHaveCount(70);
    await expect(other.locator('.agy-pwa-confetti')).toHaveCount(0);
    await expect(local.locator('.agy-pwa-confetti-clip')).toHaveCSS('pointer-events','none');
    await expect(pieces).toHaveCount(0,{timeout:4000});
    await page.emulateMedia({reducedMotion:'reduce'});
    await local.getByRole('button',{name:'進める'}).press('Enter');
    await expect(local.getByText('演出 2',{exact:true})).toBeVisible();
    await local.getByRole('button',{name:'進める'}).press('Enter');
    await expect(local.getByText('演出 3',{exact:true})).toBeVisible();
    await expect(pieces).toHaveCount(0);
    for(const n of [0,1]) expect(server.ctx.db.getMessage(userId,'celebration-'+n)?.contentText).toBe(answer(n));
  } finally { await server.cleanup(); }
});
