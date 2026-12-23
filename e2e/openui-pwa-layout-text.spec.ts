import { expect, test } from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

// One persisted answer, rendered through login -> real chat -> native OpenUI.
// Distinguish the Swift source literal from Web KaTeX and exercise the iOS track.
test('Konsta PWA layout and text: real parts, layout and existing answer functionality',async ({page},info)=>{
  test.skip(info.project.name!=='iphone-webkit','Only the PWA mobile host selects Konsta presentations.');
  test.setTimeout(90000);
  const server=await createTestServer({installDocRuntime:'off'});
  const rawCode='a\tb\r\nc\n';
  const md='# H\n\nProse **B**.\n\n3. A\n4. B\n\n> quote\n\n```text\n<raw>\n```\n\n---\n\n| Head | H2 |\n| - | - |\n| R | S |';
  const answer=[
    'root = Col([panel, flow, responsive, gallery, marks, equation, q, ls, md, src, colors])',
    'panel = Card([Title("Opening","md"), Text("Subtitle"), Caption("Small")], "soft")',
    'flow = Box([Row([Label("**literal**"), Spacer(), Badge("Note", "info","check")]), Divider()], "col", 2, 3, "surface", "md", true)',
    'responsive = Grid([Text("g1"),Text("g2"),Text("g3")], 3, 119, 2)',
    'gallery = Carousel([Card([Text("First")]),Card([Text("Second")]),Card([Text("Third")])], 640,3)',
    'marks = Text(["**marked** ", Link("source","https://example.invalid/demo"), Math("x^2",true)], "sm", "ink", "medium", true, false, true, 2)',
    'equation = Math("x^{2} + y", false)',
    'q = Quote("Words","Origin")',
    'ls = List([ListItem("Title","Desc","09:00",[Caption("End")]),ListItem("Other","more","09:30")],"number",true)',
    'md = Markdown('+JSON.stringify(md)+')','src = Code('+JSON.stringify(rawCode)+',"ts")',
    'colors = Row([Badge("Default"),Badge("Neutral","neutral"),Badge("Info","info"),Badge("Success","success"),Badge("Warning","warning"),Badge("Danger","danger"),Badge("Purple","purple"),Badge("Pink","pink")], 1, "center", "start", true)',
  ].join('\n');
  try {
    const {client,userId}=await registerAndSeedAgy(server,'swift_layout');
    const r=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Swift layout'});
    const id=r.data.chat.id;
    server.ctx.db.createMessage({id:'swiftlayout',userId,chatId:id,role:'assistant',status:'completed',contentText:answer});
    let copied='';
    await page.exposeFunction('recordSwiftCopy',(v:string)=>{copied=v;});
    // Stub only the OS pasteboard. Exercise the component's real click, label
    // transitions and preserved payload, without changing the tester's clipboard.
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:(v:string)=>(window as Window & {recordSwiftCopy:(s:string)=>Promise<void>}).recordSwiftCopy(v),
    }}));
    await page.goto(server.baseUrl+'/?chatId='+id);
    await page.getByLabel('ユーザー名').fill('swift_layout');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const surface=page.locator('[data-native-openui] .agy-openui-surface');
    const by=(kind:string)=>surface.locator('[data-pwa-view="'+kind+'"]');
    await expect(by('Title')).toHaveText('Opening',{timeout:60000});
    const names=await surface.locator('[data-pwa-view]').evaluateAll(ns=>ns.map(n=>n.getAttribute('data-pwa-view')));
    for(const n of 'Col Row Box Card Grid Carousel Spacer Divider Title Text Caption Label Link Badge Math Code List ListItem Markdown Quote'.split(' '))expect(names).toContain(n);
    await expect(by('Card').first()).toHaveClass(/k-card/);
    await expect(by('Card').first().locator('.k-block-title').getByRole('heading',{level:3,name:'Opening'})).toBeVisible();
    await expect(by('Card').first().getByText('Subtitle')).toBeVisible();
    await expect(by('Caption').first()).toHaveClass(/k-block-footer/);
    await expect(by('Box')).toHaveCSS('gap','8px');await expect(by('Box')).toHaveCSS('padding-top','12px');
    await expect(by('Row').first()).toHaveCSS('flex-direction','row');
    expect((await by('Spacer').boundingBox())!.width).toBeGreaterThan(0); await expect(by('Divider')).toHaveCSS('height','1px');
    await expect(by('Label')).toHaveText('**literal**');
    await expect(by('Badge').first()).toHaveText('Note');
    await expect(by('Badge').first().locator('svg')).toHaveCount(1);
    const palette=await by('Badge').evaluateAll(nodes=>Object.fromEntries(nodes.map(n=>[n.textContent?.trim(),getComputedStyle(n).backgroundColor])));
    await info.attach('actual-pwa-badge-colors',{body:JSON.stringify(palette,null,2),contentType:'application/json'});
    // Omitted tone uses stock Konsta; the pinned Swift/PC references
    // share ink for the explicitly chosen info and neutral tones.
    expect(Object.keys(palette)).toEqual(['Note','Default','Neutral','Info','Success','Warning','Danger','Purple','Pink']);
    expect(palette.Info).toBe(palette.Neutral);
    expect(palette.Default).not.toBe(palette.Neutral);
    expect(new Set(Object.values(palette)).size).toBe(7);
    await expect(by('Text').filter({hasText:'marked'}).locator('strong')).toHaveText('marked');
    await expect(by('Text').filter({hasText:'marked'})).toHaveCSS('-webkit-line-clamp','2');
    expect(await by('Grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBeLessThan(3);
    const track=by('Carousel').getByRole('region',{name:'カルーセル'});
    expect(await track.evaluate(el=>Math.abs(el.firstElementChild!.getBoundingClientRect().width/el.clientWidth-.85))).toBeLessThan(.02);
    await track.evaluate(el=>el.scrollTo({left:el.scrollWidth}));
    await expect(by('Carousel')).toHaveAttribute('data-start','true');
    await expect(by('Math').first().locator('annotation')).toHaveText('x^2');
    await expect(by('Math').last().locator('annotation')).toHaveText('x^{2} + y');
    await expect(by('Math').locator('.katex')).toHaveCount(2);
    await expect(by('Math').last().locator('.katex-display')).toBeVisible();
    await expect(by('Quote').locator('cite')).toHaveText('Origin');
    await expect(by('List')).toHaveClass(/k-list/);
    await expect(by('List')).toHaveAttribute('data-timeline','true');
    await expect(by('ListItem').first().getByText('Desc')).toBeVisible();
    await expect(by('List').locator('.pwa-oiu-marker')).toHaveText(['09:00','09:30']);
    await expect(by('Markdown').getByRole('heading',{name:'H',level:2})).toBeVisible();
    await expect(by('Markdown').locator('ol')).toHaveAttribute('start','3');
    await expect(by('Markdown').locator('blockquote')).toHaveText('quote');
    await expect(by('Markdown').locator('hr')).toHaveCount(1);
    await expect(by('Markdown').getByRole('cell',{name:'S'})).toBeVisible();
    await expect(by('Markdown').locator('pre')).toHaveText('<raw>');
    let url='';
    page.once('dialog',async d=>{url=d.message();await d.dismiss();});
    await by('Link').click();expect(url).toContain('https://example.invalid/demo');
    const copy=by('Code').getByRole('button',{name:'Copy code'});
    await copy.click();await expect.poll(()=>copied).toBe(rawCode);
    await expect(by('Code').getByRole('button',{name:'Copied'})).toBeVisible();
    await expect(copy).toBeVisible({timeout:3000});
    expect(server.ctx.db.getMessage(userId,'swiftlayout')?.contentText).toBe(answer);
  } finally {await server.cleanup();}
});
