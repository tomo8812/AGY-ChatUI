import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

// Public component tags enter through the same saved-chat parser and guarded
// renderer used in production, not a fixture-only component catalog.
test('matrix and structured tables share the v87 frame and native table semantics',async({page})=>{
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='v87_table_actor';
    const {client,userId}=await registerAndSeedAgy(app,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Table acceptance'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id;
    const wide=['A','B','C','D'].map(letter=>'<table-cell><box width="360px"><text>'+letter+' wide cell</text></box></table-cell>').join('');
    app.ctx.db.createMessage({
      id:'v87-table-answer',userId,chatId,role:'assistant',status:'completed',contentText:[
        '<col>',
        '<table columns=\'["時間帯","参加人数","数値","通常"]\' rows=\'[["午前","3人",1234.5,"**項目**"],["午後","7人",42,"別項目"]]\' column-alignment=\'["auto","right","auto","auto"]\'/>',
        '<table columns=\'["Invalid","Default numeric"]\' rows=\'[["word",12]]\' column-alignment=\'["invalid","auto"]\' column-sizing="equal" dividers="false"/>',
        '<table column-sizing="equal" dividers="false">',
        '<table-section type="head"><table-row><table-cell header="true" col-span="2" align="center">Header span</table-cell></table-row></table-section>',
        '<table-section type="body"><table-row><table-cell row-span="2" align="end" valign="center">Rows span</table-cell><table-cell align="center" valign="end">Centered</table-cell></table-row><table-row><table-cell>Last row</table-cell></table-row></table-section>',
        '</table>',
        '<table><table-section type="head"><table-row><table-cell header="true" align="center">A</table-cell><table-cell header="true" align="center">B</table-cell><table-cell header="true" align="center">C</table-cell><table-cell header="true" align="center">D</table-cell></table-row></table-section><table-section type="body"><table-row>'+wide+'</table-row></table-section></table>',
        '</col>',
      ].join('\n')
    });
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const surface=page.locator('.agy-openui-surface');
    const frames=surface.locator('.agy-reference-table');
    await expect(frames).toHaveCount(4);
    await expect(surface.locator('.dil-table-wrapper,.agy-table-edges')).toHaveCount(0);
    const matrix=frames.nth(0);
    await expect(matrix.locator('thead th').nth(0)).toHaveCSS('text-align','start');
    await expect(matrix.locator('thead th').nth(1)).toHaveCSS('text-align','right');
    await expect(matrix.locator('tbody td').nth(1)).toHaveText('3人');
    await expect(matrix.locator('tbody td').nth(1)).toHaveCSS('text-align','right');
    await expect(matrix.locator('tbody td').nth(2)).toHaveCSS('text-align','right');
    await expect(matrix.locator('tbody td').nth(2)).toHaveText('1,234.5');
    await expect(matrix.locator('tbody td').nth(3)).toHaveCSS('text-align','start');
    await expect(matrix.locator('tbody td').nth(3).locator('strong')).toHaveText('項目');
    const invalid=frames.nth(1);
    await expect(invalid.locator('tbody td').nth(0)).toHaveCSS('text-align','start');
    await expect(invalid.locator('tbody td').nth(1)).toHaveCSS('text-align','right');
    await expect(invalid.locator('table')).toHaveCSS('table-layout','fixed');
    await expect(invalid.locator('thead th').first()).toHaveCSS('border-bottom-width','0px');
    const structured=frames.nth(2);
    await expect(structured.locator('table')).toHaveCSS('table-layout','fixed');
    await expect(structured.locator('thead th')).toHaveAttribute('colspan','2');
    await expect(structured.locator('thead th')).toHaveCSS('text-align','center');
    await expect(structured.locator('thead th')).toHaveCSS('border-bottom-width','0px');
    await expect(structured.locator('tbody tr')).toHaveCount(2);
    await expect(structured.locator('tbody td').nth(0)).toHaveAttribute('rowspan','2');
    await expect(structured.locator('tbody td').nth(0)).toHaveCSS('text-align','end');
    await expect(structured.locator('tbody td').nth(0)).toHaveCSS('vertical-align','middle');
    await expect(structured.locator('tbody td').nth(1)).toHaveCSS('vertical-align','bottom');
    const overflow=frames.nth(3),port=overflow.locator('.agy-table-viewport');
    await expect(overflow.locator('thead th')).toHaveCount(4);
    await expect(overflow.locator('tbody td')).toHaveCount(4);
    await expect.poll(()=>port.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeGreaterThan(0);
    const edges=()=>overflow.evaluate(el=>({left:el.hasAttribute('data-d-overflow-left'),right:el.hasAttribute('data-d-overflow-right'),before:getComputedStyle(el,'::before').content,after:getComputedStyle(el,'::after').content}));
    await expect.poll(edges).toEqual({left:false,right:true,before:'none',after:'""'});
    await port.evaluate(el=>{el.scrollLeft=el.scrollWidth});
    await expect.poll(edges).toEqual({left:true,right:false,before:'""',after:'none'});
  }finally{await app.cleanup()}
});
