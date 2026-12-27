import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { UI_PRACTICE_EXAMPLES } from '../server/src/rich/intelligent-ui-practice.js';

test('published usage examples work in the real chat answer across screen sizes', async ({ page }, testInfo) => {
  const server = await createTestServer({installDocRuntime:'off'});
  try {
    const {client,userId} = await registerAndSeedAgy(server,'usage_guide');
    const res = await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'UI Usage Examples'});
    expect(res.status).toBe(201); const chatId=res.data.chat.id;
    server.ctx.db.createMessage({
      id:'ui-guide-answer',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:UI_PRACTICE_EXAMPLES.map(([title,description,markup])=>
        '### '+title+'\n\n'+description+'\n\n'+markup).join('\n\n'),
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,
      createdAt:Date.now(),updatedAt:Date.now()
    });
    await page.route(/^https?:\/\//, route=>new URL(route.request().url()).origin===new URL(server.baseUrl).origin?route.continue():route.abort());
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill('usage_guide');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const root=page.locator('.assistant-markdown');
    await expect(root.locator('[data-native-openui] .agy-openui-surface')).toHaveCount(UI_PRACTICE_EXAMPLES.length);
    await expect(root.locator('.agy-openui-diagnostic')).toHaveCount(0);
    await expect(root.getByRole('row',{name:'5 500 460'})).toBeVisible();
    await expect(root.locator('.recharts-responsive-container')).toBeVisible();
    const a=root.getByText('案A：具体的な事例から',{exact:true});
    const b=root.getByText('案B：仕組みの全体像から',{exact:true});
    await expect(a).toBeVisible(); await expect(b).toBeVisible();
    const [ab,bb]=await Promise.all([a.boundingBox(),b.boundingBox()]);
    if(testInfo.project.name==='iphone-webkit' || (page.viewportSize()?.width??0)<500) expect(bb!.y).toBeGreaterThan(ab!.y+ab!.height);
    else expect(bb!.x).toBeGreaterThan(ab!.x);
    await expect(root.getByText('結果発表',{exact:true})).toBeVisible();
    const front=root.getByRole('button',{name:/バリデーション精度は何に使う/});
    await expect(front).toHaveAttribute('aria-pressed','false');
    await front.click();
    const back=root.getByRole('button',{name:/最終テストの前に、候補のモデルや設定を選ぶ/});
    await expect(back).toHaveAttribute('aria-pressed','true');
    await back.press('Enter');
    await expect(front).toHaveAttribute('aria-pressed','false');
    const slider=root.getByRole('slider');
    const check=async(a:number,b:number,s:string)=>{
      await expect(root.getByText('A：'+a+'円',{exact:true})).toBeVisible();
      await expect(root.getByText('B：'+b+'円',{exact:true})).toBeVisible();
      await expect(root.getByText(s,{exact:true})).toBeVisible();
    };
    await check(300,340,'Aが40円安い');
    await slider.focus(); await slider.press('ArrowRight'); await check(400,400,'同額');
    await slider.press('ArrowRight'); await check(500,460,'Bが40円安い');
    await slider.press('Home'); await check(100,220,'Aが120円安い');
    await slider.press('End'); await check(1000,760,'Bが240円安い');
    await root.getByRole('button',{name:'3冊に戻す'}).click(); await check(300,340,'Aが40円安い');
    // The new examples are design references, not outputs from a live model.
    // Confirm role associations, exact-value alignment and the graph's actual
    // CSS-pixel text size instead of just counting successfully parsed roots.
    const roleSurface=root.locator('[data-native-openui]').filter({hasText:'被写界深度'});
    await expect(roleSurface.getByText('絞り',{exact:true})).toBeVisible();
    await expect(roleSurface.getByText('取り込む光と被写界深度')).toBeVisible();
    await expect(roleSurface.locator('[data-d-component=badge]')).toHaveCount(3);
    const diagram=root.getByRole('img',{name:'変換と検証の両方が完了してから公開'});
    await expect(diagram).toBeVisible();
    const measured=async()=>diagram.evaluate(node=>{
      const svg=node as unknown as SVGSVGElement;
      const bounds=svg.getBoundingClientRect();
      const labels=Array.from(svg.querySelectorAll('text'));
      return {
        width:bounds.width, parent:svg.parentElement!.clientWidth,
        texts:labels.map(t=>t.textContent),
        sizes:labels.map(t=>{const m=t.getScreenCTM()!;return parseFloat(getComputedStyle(t).fontSize)*Math.hypot(m.a,m.b)}),
        contained:labels.every(t=>{const b=t.getBoundingClientRect();return b.left>=bounds.left-1&&b.right<=bounds.right+1&&b.top>=bounds.top-1&&b.bottom<=bounds.bottom+1}),
        paths:Array.from(svg.querySelectorAll('path')).filter(p=>Boolean(p.getAttribute('d'))).length,
        polygons:svg.querySelectorAll('polygon').length,
      };
    });
    async function checkDiagram(){
      const m=await measured();
      expect(m.texts).toEqual(['受取','変換','検証','両方完了→公開']);
      expect(m.width).toBeLessThanOrEqual(m.parent+1);
      expect(m.width).toBeLessThanOrEqual(361);
      expect(Math.min(...m.sizes)).toBeGreaterThanOrEqual(12);
      expect(Math.max(...m.sizes)).toBeLessThanOrEqual(18.1);
      expect(m.contained).toBe(true);
      expect(m.paths).toBe(2);expect(m.polygons).toBe(3);
    }
    await checkDiagram();
    const comparison=root.getByRole('table').filter({hasText:'時間(s)'});
    await expect(comparison.getByRole('columnheader',{name:'時間(s)'})).toBeVisible();
    await expect(comparison.getByRole('rowheader',{name:'A'})).toBeVisible();
    await expect(comparison.getByRole('cell',{name:'3.2',exact:true})).toHaveCSS('text-align',/right|end/);
    await expect(comparison.getByRole('cell',{name:'4.8',exact:true})).toHaveCSS('text-align',/right|end/);
    await expect(comparison.getByText('不合格',{exact:true})).toBeVisible();
    await expect(comparison.getByText('合格',{exact:true})).toBeVisible();
    const checkComparison=async()=>{
      // Table geometry is published by its own ResizeObserver. The SVG width
      // may already be updated at 320px while the table still has its prior
      // thread-width measurement. Wait for the real comparison layout to
      // satisfy the same visibility, wrapping and alignment requirements.
      await expect.poll(()=>comparison.evaluate(node=>{
        const wrapper=node.closest('.agy-reference-table') as HTMLElement;
        const parent=wrapper.parentElement!;
        const style=getComputedStyle(parent);
        const width=parent.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
        const published=parseFloat(wrapper.style.getPropertyValue('--agy-thread-width'));
        return Number.isFinite(published)?Math.abs(published-width):Infinity;
      })).toBeLessThanOrEqual(1);
      await expect.poll(()=>comparison.evaluate(node=>{
        const table=node as HTMLTableElement;
        const port=table.closest('.agy-table-viewport') as HTMLElement;
        const bounds=port.getBoundingClientRect();
        const cells=Array.from(table.querySelectorAll('th,td'));
        const labels=Array.from(table.querySelectorAll('thead th'));
        const textRects=(cell:Element)=>{
          const walker=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT);
          const rects:DOMRect[]=[];
          for(let text=walker.nextNode();text;text=walker.nextNode()){
            if(!text.textContent?.trim())continue;
            const range=document.createRange();range.selectNodeContents(text);
            rects.push(...Array.from(range.getClientRects()).filter(r=>r.width>0&&r.height>0));
          }
          return rects;
        };
        const oneLine=labels.every(label=>{
          const rects=textRects(label);
          return rects.length>0 && rects.every(r=>Math.abs(r.top-rects[0].top)<1);
        });
        const numbers=Array.from(table.querySelectorAll('tbody td:nth-child(2)'));
        const right=numbers.map(cell=>Math.max(...textRects(cell).map(r=>r.right)));
        return {
          noHorizontalOverflow:port.scrollWidth<=port.clientWidth+1,
          allCellsVisible:cells.every(cell=>{const r=cell.getBoundingClientRect();return r.left>=bounds.left-1&&r.right<=bounds.right+1}),
          oneLine, numbers:numbers.map(cell=>cell.textContent?.trim()),
          aligned:right.length===2&&Math.abs(right[0]-right[1])<=1,
        };
      })).toEqual({noHorizontalOverflow:true,allCellsVisible:true,oneLine:true,numbers:['3.2','4.8'],aligned:true});
    };
    await checkComparison();
    if(testInfo.project.name==='iphone-webkit') {
      await page.setViewportSize({width:320,height:844});
      await expect.poll(async()=>(await measured()).width).toBeLessThan(320);
      await checkDiagram();
      await expect(comparison.getByRole('cell',{name:'4.8',exact:true})).toBeVisible();
      await checkComparison();
    }
    const start=root.getByRole('button',{name:'チャットに送信'});
    const group=root.getByRole('group',{name:'操作の確認'});
    await start.click(); await expect(group).toHaveCount(0);
    expect(server.ctx.db.listMessages(userId,chatId).filter(m=>m.role==='user')).toHaveLength(0);
    await root.getByRole('textbox',{name:/綴じ方の希望/}).fill('中綴じ');
    const submitted=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/chats/'+chatId+'/messages'&&res.request().method()==='POST');
    await start.click();
    expect((await submitted).ok()).toBe(true);
    await expect(group).toHaveCount(0);
    expect(server.ctx.db.listMessages(userId,chatId).filter(m=>m.role==='user').map(m=>m.contentText)).toEqual(['印刷見積もりの下書きを作ってください。綴じ方: 中綴じ']);
  } finally {await page.close(); await server.cleanup();}
});
