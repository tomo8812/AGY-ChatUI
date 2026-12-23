import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const source = `<col>
  <title>スマホ操作検証</title>
  <define name="$text" value="&quot;入力前&quot;" /><define name="$memo" value="&quot;編集前&quot;" />
  <define name="$volume" value="4" /><define name="$checked" value="true" />
  <define name="$choice" value="&quot;甲&quot;" /><define name="$radio" value="&quot;赤&quot;" />
  <define name="$day" value="&quot;2027-01-15&quot;" /><define name="$n" value="0" />
  <define name="$segment" value="&quot;一段目&quot;" /><define name="$seconds" value="3" />
  <form>
    <input :value="$text" label="短文" /><text-area :value="$memo" label="長文" />
    <slider :value="$volume" min="0" max="10" step="2" label="音量" unit="%" marks='[{"value":0,"label":"最小"},{"value":10,"label":"最大"}]' />
    <checkbox :checked="$checked" label="状態切替" lineThrough="true" rules='{"required":true}' />
    <select :value="$choice" options='["甲","乙"]' label="選択" />
    <radio-group :value="$radio" options='["赤","青"]' label="色" />
    <date-picker :value="$day" label="日付" min="2027-01-01" max="2027-01-31" rules='{"required":true}' />
    <popover trigger="詳細を開く" content="詳細本文" />
    <flashcard front="カードの表" back="カードの裏" />
    <button :action="Action([@ToAssistant(&quot;公開用試験文&quot;, {extra:&quot;非公開試験値&quot;})])">送信の準備</button>
  </form>
  <row>
    <pressable :action="Action([@Set($n, $n + 1)])"><text>値を変える</text></pressable>
    <text :text="&quot;操作回数: &quot; + $n" />
    <segmented-control :value="$segment" options='["一段目","二段目"]' />
    <timer :seconds="$seconds" label="計測" />
  </row>
  <table columns='["識別子","第2列ヘッダー","第3列ヘッダー","第4列ヘッダー","第5列ヘッダー","第6列ヘッダー"]' rows='[["AA11111111","BB22222222","CC33333333","DD44444444","EE55555555","FF66666666"]]' />
  <text :text="&quot;操作結果: &quot; + $volume" />
</col>`;

async function verifyNativeContent(page: Page, fn: (surface: ReturnType<Page['locator']>, writes: string[]) => Promise<void>) {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'openui_mobile_coverage';
    const user = await registerAndSeedAgy(server, username);
    const response = await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'モバイル独立検証'});
    expect(response.status).toBe(201);
    const chatId = response.data.chat.id;
    server.ctx.db.createMessage({id:'mobile-coverage-proof',chatId,userId:user.userId,role:'assistant',status:'completed',contentText:source});
    const writes: string[] = [];
    await page.route('**/api/chats/*/messages', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      writes.push(route.request().url());
      return route.fulfill({ status: 409, body: '{"error":"試験用: 送信しません"}' });
    });
    const external: string[] = [];
    await page.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin === new URL(server.baseUrl).origin || ['data:','blob:'].includes(u.protocol)) return route.fallback();
      external.push(u.origin);
      return route.abort();
    });
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const surface = page.locator('[data-native-openui] .agy-openui-surface');
    await expect(surface.getByText('スマホ操作検証',{exact:true})).toBeVisible();
    await fn(surface,writes);
    expect(server.ctx.db.getMessage(user.userId,'mobile-coverage-proof')?.contentText).toBe(source);
    expect(writes).toEqual([]);
    expect(external).toEqual([]);
  } finally {
    await server.cleanup();
  }
}

test('OpenUI mobile: native keyboard range, state, form preview, local-only actions and saved raw answer', async ({page}, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'This test inspects the mobile Konsta controls.');
  await verifyNativeContent(page, async (surface, writes) => {
    const input=surface.getByRole('textbox',{name:'短文',exact:true});
    await input.fill('あ'.repeat(4097));
    await expect(input).toHaveValue('入力前');
    await expect(surface.getByRole('alert').filter({hasText:'変更を適用していません'})).toBeVisible();
    await input.fill('日本語の入力');
    await expect(input).toHaveValue('日本語の入力');
    const range = surface.getByRole('slider',{name:'音量'});
    await expect(range).toHaveAttribute('min','0');
    await expect(range).toHaveAttribute('max','10');
    await expect(range).toHaveAttribute('step','2');
    await expect(range).toHaveAttribute('aria-valuetext','4%');
    await range.focus();
    await expect(range).toBeFocused();
    await range.press('ArrowRight');
    await expect(range).toHaveAttribute('aria-valuetext','6%');
    await expect(surface.getByText('操作結果: 6',{exact:true})).toBeVisible();
    const checked = surface.getByRole('checkbox',{name:'状態切替'});
    await expect(checked).toBeChecked();
    await expect(checked).toHaveAttribute('aria-required','true');
    await checked.press('Space');
    await expect(checked).not.toBeChecked();
    await surface.getByRole('button',{name:'送信の準備'}).click();
    await expect(surface.locator('[aria-invalid=true][aria-describedby]')).toHaveCount(1);
    await expect(page.getByRole('group',{name:'操作の確認'})).toHaveCount(0);
    expect(writes).toEqual([]);
    await checked.press('Space');
    const select=surface.getByRole('button',{name:'選択',exact:true});
    await select.click();await page.getByRole('option',{name:'乙'}).click();await expect(select).toContainText('乙');
    const radios=surface.getByRole('radiogroup',{name:'色'});
    const previous=radios.getByRole('radio',{name:'赤'});
    await previous.focus();
    await previous.press('ArrowRight');
    await expect(radios.getByRole('radio',{name:'青'})).toBeChecked();
    const day=surface.getByRole('button',{name:'日付',exact:true});
    await expect(day).toHaveAttribute('aria-required','true');await day.click();
    const cal=page.getByRole('dialog',{name:'日付'});
    await expect(cal.getByRole('button',{name:'Previous month'})).toBeDisabled();
    await expect(cal.getByRole('button',{name:'Next month'})).toBeDisabled();
    await cal.getByRole('button',{name:'2027-01-30'}).click();await expect(day).toContainText('Jan 30, 2027');
    await surface.getByRole('button',{name:'送信の準備'}).click();
    const intent=page.getByRole('group',{name:'操作の確認'});
    await expect(intent).toBeVisible();
    await expect(intent.locator('pre')).toHaveText('公開用試験文');
    await expect(intent).not.toContainText('非公開試験値');
    await intent.getByRole('button',{name:'キャンセル'}).click();
    await page.screenshot({path:info.outputPath('mobile-constrained-inputs.png')});
    expect(writes).toEqual([]);
  });
});

test('OpenUI mobile: focus-return, flashcard and accessible wide-table scrolling', async ({page}, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'This test inspects the mobile Konsta presentations.');
  await verifyNativeContent(page, async surface => {
    const trigger=surface.getByRole('button',{name:'詳細を開く'});
    await trigger.focus();
    await trigger.press('Enter');
    const detail=page.getByRole('dialog',{name:'詳細を開く'});
    await expect(detail.getByText('詳細本文',{exact:true})).toBeVisible();
    await expect(detail).toBeFocused();
    // A pending scroll notification without actual anchor movement must not
    // discard the open keyboard panel (observed on iPhone-equivalent WebKit).
    await trigger.evaluate(el=>el.closest('.messages-scroll')!.dispatchEvent(new Event('scroll')));
    await expect(detail).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(detail).not.toBeVisible();
    await expect(trigger).toBeFocused();
    const flash=surface.getByRole('button',{name:/カードの表/});
    await flash.press('Enter');
    await expect(surface.getByRole('button',{name:'カードの裏'})).toHaveAttribute('aria-pressed','true');
    const pressable=surface.getByRole('button',{name:'値を変える'});
    await pressable.press('Space');
    await expect(surface.getByText('操作回数: 1',{exact:true})).toBeVisible();
    const segment=surface.getByRole('radio',{name:'二段目'});
    await segment.press('Space');
    await expect(segment).toHaveAttribute('aria-checked','true');
    const timer=surface.getByRole('timer',{name:'計測'});
    await timer.getByRole('button',{name:'Start'}).click();
    await timer.getByRole('button',{name:'Pause'}).click();
    await timer.getByRole('button',{name:'Reset'}).click();
    await expect(timer.getByText('0:03',{exact:true})).toBeVisible();
    const table=surface.getByRole('region',{name:'表'});
    await expect(table.getByRole('columnheader')).toHaveCount(6);
    expect(await table.evaluate(x=>x.scrollWidth>x.clientWidth)).toBe(true);
    await table.focus();
    await expect(table).toBeFocused();
    await table.press('ArrowRight');
    await expect.poll(()=>table.evaluate(x=>x.scrollLeft)).toBeGreaterThan(0);
    await page.screenshot({path:info.outputPath('mobile-wide-table.png')});
  });
});

test('OpenUI required rules: shared upstream React checkbox validation on mobile and desktop', async ({page}) => {
  await verifyNativeContent(page, async (surface,writes) => {
    const check=surface.getByRole('checkbox',{name:'状態切替'});
    const preview=page.getByRole('group',{name:'操作の確認'});
    const submit=surface.getByRole('button',{name:'送信の準備'});
    await expect(check).toHaveAttribute('aria-required','true');
    await expect(check).toBeChecked();
    await check.press('Space');
    await expect(check).not.toBeChecked();
    await submit.click();
    await expect(check).toHaveAttribute('aria-invalid','true');
    await expect(preview).toHaveCount(0);
    expect(writes).toEqual([]);
    await check.press('Space');
    await expect(check).toBeChecked();
    await submit.click();
    await expect(preview.locator('pre')).toHaveText('公開用試験文');
    await expect(preview).not.toContainText('非公開試験値');
    await preview.getByRole('button',{name:'キャンセル'}).click();
    expect(writes).toEqual([]);
  });
});
