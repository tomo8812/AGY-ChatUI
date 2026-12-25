import {expect, test} from '@playwright/test';
import {createTestServer, seedAuthenticatedMockProfile, TestApiClient} from '../server/tests/helpers/test-harness.js';

// Use the public component tags, the chat Markdown renderer and the guarded
// production state store, not isolated React props or a demo-only catalog.
test('saved v87 answer preserves display slots and live input bindings', async ({page}, testInfo) => {
  const server = await createTestServer({installDocRuntime:'off'});
  try {
    const api = new TestApiClient(server.baseUrl);
    const username = 'v87_parity', password = 'password123';
    const reg = await api.request<{user:{id:string}}>('POST','/api/auth/register',{username,password,displayName:'v87'});
    expect(reg.status).toBe(201);
    const userId = reg.data.user.id;
    seedAuthenticatedMockProfile(server.ctx,userId);
    const created = await api.request<{chat:{id:string}}>('POST','/api/chats',{title:'v87 answer'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id;
    const now=Date.now();
    server.ctx.db.createMessage({
      id:'v87-answer', chatId, userId, clientMessageId:null, role:'assistant', thoughtsText:'',
      toolCalls:[], attachments:[], artifactIds:[], status:'completed', runId:null, errorMessage:null, createdAt:now, updatedAt:now,
      contentText:[
        '<col>',
        '<define name="$n" value="3"/><define name="$left" value="60"/><define name="$selection" value="&quot;First&quot;"/><define name="$day" value="&quot;2026-12-24&quot;"/><define name="$pick" value="&quot;A&quot;"/>',
        '<card variant="soft" options=\'{"width":"220px","shadow":true}\'>',
        '<box direction="row" options=\'{"maxWidth":"160px","clip":true}\'>',
        '<badge size="md" variant="outline" pill="false" weight="bold" padding="[1,2]" maxWidth="100px">**Ready**</badge>',
        '</box></card>',
        '<text size="xl" weight="bold" underline="true">Result</text>',
        '<math inline="true">x^2</math>',
        '<slider :value="$n" min="0" max="10" step="1" label="Level"/>',
        '<text :text=\'"Current " + $n\'/>',
        '<radiogroup :value="$pick" options=\'["A","B"]\' direction="col"/>',
        '<select :value="$selection" options=\'["First","Second"]\' label="Choice"/>',
        '<text :text=\'"Selected " + $selection\'/>',
        '<date-picker :value="$day" label="Date"/>',
        '<timer :seconds="$left" label="Clock"/>',
        '<text :text=\'"Remaining " + $left\'/>',
        '<button icon="check" loading="true">Loading</button>',
        '<iconbutton icon="check" label="Locked" size="lg" disabled="true"/>',
        '</col>',
      ].join('\n'),
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill(password);
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const view=page.locator('.agy-openui-surface');
    await expect(view.locator('[data-oi-card][data-card-shadow]')).toHaveCSS('width','220px');
    await expect(view.locator('[data-oi-box]')).toHaveCSS('max-width','160px');
    const badge=view.locator('[data-d-component="badge"]');
    await expect(badge).toHaveAttribute('data-variant','outline');
    await expect(badge).toHaveAttribute('data-size','md');
    await expect(badge).not.toHaveAttribute('data-pill', '');
    await expect(badge).toHaveCSS('max-width','100px');
    await expect(badge).toHaveText('Ready');
    await expect(view.getByText('Result',{exact:true})).toHaveCSS('text-decoration-line','underline');
    await expect(view.locator('[data-math-mode="inline"] .katex')).toBeVisible();
    await expect(view.locator('[data-d-component="radio-group"]')).toHaveCSS('flex-direction','column');
    await expect(view.getByRole('button',{name:'Locked'})).toBeDisabled();
    const loading=view.getByRole('button',{name:'Loading'});
    await expect(loading).toBeDisabled();
    await expect(loading).toHaveAttribute('aria-busy','true');
    const slider=view.getByRole('slider');
    await expect(view.getByText('Current 3',{exact:true})).toBeVisible();
    await slider.focus();
    await slider.press('ArrowRight');
    await expect(view.getByText('Current 4',{exact:true})).toBeVisible();
    // The SDK portals mount in the answer's v87 host; selections and date
    // controls use their source-level accessibility and touch activation.
    const select=view.locator('[data-d-component="select"]').getByRole('button');
    await select.click();
    const options=page.getByRole('listbox');
    await expect(options).toBeVisible();
    await expect(options.getByRole('option',{name:'First'})).toHaveAttribute('aria-selected','true');
    const second=options.getByRole('option',{name:'Second'});
    if(testInfo.project.name==='iphone-webkit') await second.tap(); else await second.click();
    await expect(view.getByText('Selected Second',{exact:true})).toBeVisible();
    const date=view.locator('[data-d-component="date-picker"]').getByRole('button');
    await date.click();
    const calendar=page.getByRole('dialog',{name:'日付を選択'});
    await expect(calendar).toBeVisible();
    await expect(calendar.getByRole('button',{name:'前の月'})).toBeVisible();
    await expect(calendar.getByRole('button',{name:'次の月'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(calendar).not.toBeVisible();

    // The original Timer store, tick, pause and reset remain in use. Its
    // two buttons are the v87 SDK ones, not legacy upstream controls.
    const timer=view.getByRole('timer',{name:'Clock'});
    const start=timer.getByRole('button',{name:'Start'});
    const reset=timer.getByRole('button',{name:'Reset'});
    await expect(start).toHaveAttribute('data-color','success');
    await expect(start).toHaveAttribute('data-variant','solid');
    await expect(start).toHaveAttribute('data-size','lg');
    await expect(reset).toHaveAttribute('data-variant','outline');
    await expect(reset).toHaveAttribute('data-size','lg');
    await expect(reset).toBeDisabled();
    await start.click();
    const pause=timer.getByRole('button',{name:'Pause'});
    await expect(pause).toHaveAttribute('data-color','danger');
    await expect(view.getByText(/^Remaining [1-5]?\d$/)).toBeVisible();
    await pause.click();
    await expect(timer.getByRole('button',{name:'Resume'})).toBeVisible();
    await reset.click();
    await expect(view.getByText('Remaining 60',{exact:true})).toBeVisible();
    await expect(start).toBeVisible();

  } finally {await server.cleanup();}
});
