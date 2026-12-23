import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('saved native OpenUI: mobile iOS controls use the real store, accessible editing and explicit confirmation', async({page},info)=>{
  test.skip(!info.project.use.isMobile,'The desktop uses the unchanged original catalog.');
  test.setTimeout(110_000);
  const server=await createTestServer({installDocRuntime:'off'});
  try {
    const user=await registerAndSeedAgy(server,'konsta_controls');
    const {chat}= (await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'操作を検証'})).data;
    const source = `<col>
  <define name="$qty" value="1" /><define name="$note" value="&quot;&quot;" />
  <define name="$pick" value="&quot;A&quot;" /><define name="$date" value="&quot;2026-04-16&quot;" />
  <define name="$level" value="0.25" /><define name="$agreed" value="false" />
  <define name="$radio" value="&quot;L&quot;" /><define name="$seconds" value="6" />
  <define name="$count" value="0" /><define name="$part" value="&quot;One&quot;" />
  <form>
    <input :value="$qty" label="数量" type="number" placeholder="" rules='{"required":true}' />
    <text-area :value="$note" label="メモ" placeholder="内容" rows="4" />
    <select :value="$pick" options='["A","B"]' label="候補" />
    <date-picker :value="$date" label="日付" min="2026-04-05" max="2026-04-28" />
    <slider :value="$level" min="0" max="1" step="0.125" label="強度" unit="%" marks='[{"value":1,"label":"最大"}]' />
    <checkbox :checked="$agreed" label="承諾" lineThrough="true" rules='{"required":true}' />
    <radio-group :value="$radio" options='[{"value":"L","label":"左","description":"左側"},{"value":"R","label":"右","description":"右側"}]' label="方向" variant="cards" />
    <button :action="Action([@ToAssistant(&quot;確認した本文&quot;)])">入力確認</button>
  </form>
  <timer :seconds="$seconds" label="残り時間" />
  <flashcard front="表面" back="裏面" hint="反転する" />
  <popover>
    <slot name="trigger"><button :action="Action([@ToAssistant(&quot;誤送信&quot;)])">詳細</button></slot>
    <slot name="content"><button :action="Action([@Set($count,$count+1)])">詳細内</button></slot>
  </popover>
  <pressable :action="Action([@Set($count,$count+10)])" selected="false" padding="2" background="surface" radius="md">
    <text>タイル</text><button :action="Action([@Set($count,$count+1)])">内側</button>
  </pressable>
  <text :text="&quot;回数: &quot; + $count" />
  <segmented-control :value="$part" options='["One","Two"]' />
  <text :text="&quot;選択: &quot; + $part" />
  <icon-button icon="plus" :action="Action([@Set($count,$count+1)])" label="追加" />
  <button variant="solid" color="danger">明示赤</button>
  <button variant="solid" color="success">明示緑</button>
</col>`;
    server.ctx.db.createMessage({id:'controls',chatId:chat.id,userId:user.userId,role:'assistant',status:'completed',contentText:source});
    let posts=0;
    await page.route('**/api/chats/'+chat.id+'/messages',r=>{if(r.request().method()==='POST'){posts++;return r.abort();}return r.continue();});
    await page.goto(server.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill('konsta_controls');await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const host=page.locator('[data-native-openui]'),ui=host.locator('.agy-openui-surface'), form=ui.locator('form').filter({has:ui.getByRole('textbox',{name:'数量'})});
    await expect(form).toBeVisible({timeout:45000});
    const n=form.getByRole('textbox',{name:'数量'});await n.fill('1,250.25');await n.blur();await expect(n).toHaveValue('1250.25');
    const memo=form.getByRole('textbox',{name:'メモ'});await memo.fill('一行目\n二行目');await expect(memo).toHaveAttribute('rows','4');
    const pick=form.getByRole('button',{name:'候補',exact:true});await pick.click();
    const menu=page.getByRole('dialog',{name:'候補'});await expect(menu.getByRole('option',{name:'A'})).toHaveAttribute('aria-selected','true');
    await page.keyboard.press('Escape');await expect(pick).toContainText('A');await expect(pick).toBeFocused();
    await pick.click();await menu.getByRole('option',{name:'B'}).click();await expect(pick).toContainText('B');await expect(menu).toHaveCount(0);
    const date=form.getByRole('button',{name:'日付',exact:true}),calendar=page.getByRole('dialog',{name:'日付'});
    await date.click();await expect(calendar.getByRole('button',{name:'Next month'})).toBeDisabled();
    await expect(calendar.getByRole('button',{name:'2026-04-04'})).toBeDisabled();
    await expect(calendar.getByRole('button',{name:'2026-04-29'})).toBeDisabled();
    await expect(calendar.getByRole('button',{name:'2026-04-16'})).toHaveAttribute('aria-pressed','true');
    await page.keyboard.press('Escape');await expect(date).toContainText('26/04/16');
    await date.click();await calendar.getByRole('button',{name:'2026-04-27'}).click();await expect(date).toContainText('26/04/27');
    const s=form.getByRole('slider',{name:'強度'});await s.focus();await s.press('ArrowRight');await expect(s).toHaveValue('0.375');await expect(s).toHaveAttribute('aria-valuetext','0.38%');await expect(form.getByText('最大')).toBeVisible();
    const check=form.getByRole('checkbox',{name:'承諾'});await expect(check).toHaveAttribute('aria-required','true');
    const confirm=form.getByRole('button',{name:'入力確認'}),intent=host.getByRole('group',{name:'操作の確認'});
    // Filled and clear Konsta buttons rely on Tailwind Preflight, not the native WebKit outset border.
    for (const control of [pick,date,confirm]) {
      await expect(control).toHaveCSS('border-top-width','0px');
      await expect(control).not.toHaveCSS('border-bottom-style','outset');
    }
    // Both an empty numeric binding and unchecked required checkbox prevent sending.
    await n.fill('');await n.blur();await confirm.click();await expect(n).toHaveAttribute('aria-invalid','true');await expect(intent).toHaveCount(0);
    await n.fill('1,250.25');await n.blur();
    await confirm.click();await expect(check).toHaveAttribute('aria-invalid','true');await expect(intent).toHaveCount(0);
    await check.focus();await check.press('Space');await expect(check).toBeChecked();await expect(check).not.toHaveAttribute('aria-invalid','true');
    const r=form.getByRole('radiogroup',{name:'方向'}),left=r.getByRole('radio',{name:'左',exact:true}),right=r.getByRole('radio',{name:'右',exact:true});
    await expect(left).toHaveAccessibleDescription('左側');await expect(right).toHaveAccessibleDescription('右側');
    await left.focus();await left.press('ArrowRight');await expect(right).toBeChecked();
    await confirm.click();await expect(intent.locator('pre')).toHaveText('確認した本文');
    await intent.getByRole('button',{name:'キャンセル'}).click();expect(posts).toBe(0);
    const timer=ui.getByRole('timer',{name:'残り時間'});await timer.getByRole('button',{name:'Start'}).click();await expect(timer).toContainText('0:05');
    await timer.getByRole('button',{name:'Pause'}).click();await expect(timer.getByRole('button',{name:'Resume'})).toBeVisible();
    await timer.getByRole('button',{name:'Reset'}).click();await expect(timer).toContainText('0:06');
    const flash=ui.getByRole('button',{name:/表面/});await flash.press('Enter');await expect(ui.getByRole('button',{name:'裏面'})).toHaveAttribute('aria-pressed','true');
    const trigger=ui.getByRole('button',{name:'詳細',exact:true});await trigger.press('Enter');
    const dialog=page.getByRole('dialog',{name:'詳細'});await expect(dialog).toBeFocused();await expect(intent).toHaveCount(0);
    await dialog.getByRole('button',{name:'詳細内'}).press('Enter');await expect(ui.getByText('回数: 1',{exact:true})).toBeVisible();
    await page.keyboard.press('Escape');await expect(trigger).toBeFocused();await expect(dialog).toHaveCount(0);
    await ui.getByRole('button',{name:'内側',exact:true}).click();await expect(ui.getByText('回数: 2',{exact:true})).toBeVisible();
    await ui.getByRole('button',{name:/タイル/}).press('Enter');await expect(ui.getByText('回数: 12',{exact:true})).toBeVisible();
    await ui.getByRole('radio',{name:'Two'}).click();await expect(ui.getByText('選択: Two',{exact:true})).toBeVisible();
    await ui.getByRole('button',{name:'追加',exact:true}).click();await expect(ui.getByText('回数: 13',{exact:true})).toBeVisible();
    const reds=ui.getByRole('button',{name:'明示赤'}),greens=ui.getByRole('button',{name:'明示緑'});
    const renderedBg=(node:Element)=>getComputedStyle(node).backgroundColor;
    expect(await reds.evaluate(renderedBg)).not.toBe(await greens.evaluate(renderedBg));
    expect(await reds.evaluate(renderedBg)).not.toBe('rgba(0, 0, 0, 0)');
    expect(await greens.evaluate(renderedBg)).not.toBe('rgba(0, 0, 0, 0)');
    expect(posts).toBe(0);expect(server.ctx.db.getMessage(user.userId,'controls')?.contentText).toBe(source);
  }finally{await server.cleanup();}
});
