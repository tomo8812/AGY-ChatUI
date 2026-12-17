import { expect, test } from '@playwright/test';
import type { RichDocumentV1, RichNode } from '../shared/rich-schema.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('effort control reaches both visible ends; fill and thumb stay aligned', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, 'qa_effort_edges');
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill('qa_effort_edges');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await page.locator('.effort-trigger-btn').click();
    const track = page.locator('.effort-pill-track');
    const slider = track.getByRole('slider');
    const measure = () => track.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const thumb = el.querySelector('.effort-pill-thumb')!.getBoundingClientRect();
      const fill = el.querySelector('.effort-pill-fill')!.getBoundingClientRect();
      const stops = [...el.querySelectorAll('.effort-pill-dot')].map(dot => {
        const box = dot.getBoundingClientRect();
        return box.left + box.width / 2;
      });
      return {
        left: Math.abs(thumb.left - bounds.left),
        right: Math.abs(bounds.right - thumb.right),
        end: Math.abs(fill.right - thumb.right),
        center: thumb.left + thumb.width / 2,
        stops,
      };
    });
    const tapEdge = async (end: boolean) => {
      const box = (await track.boundingBox())!;
      await track.tap({ position: { x: end ? box.width - 3 : 3, y: box.height / 2 } });
    };
    if (info.project.name === 'iphone-webkit') await tapEdge(false);
    else await slider.press('Home');
    await expect(slider).toHaveValue('0');
    await expect.poll(async () => (await measure()).left).toBeLessThan(1);
    const first = await measure();
    await track.screenshot({ path: info.outputPath('effort-min.png'), animations: 'disabled' });
    if (Number(await slider.getAttribute('max')) > 1) {
      await slider.press('ArrowRight');
      await expect(slider).toHaveValue('1');
    }
    await expect.poll(async () => (await measure()).end).toBeLessThan(1);
    if (info.project.name === 'iphone-webkit') await tapEdge(true);
    else await slider.press('End');
    const max = (await slider.getAttribute('max'))!;
    await expect(slider).toHaveValue(max);
    await expect.poll(async () => (await measure()).right).toBeLessThan(1);
    const last = await measure();
    await track.screenshot({ path: info.outputPath('effort-max.png'), animations: 'disabled' });
    console.log('EFFORT_GEOMETRY', JSON.stringify({ first, last }));
    expect(first.left).toBeLessThan(1);
    expect(first.end).toBeLessThan(1);
    expect(Math.abs(first.center - first.stops[0])).toBeLessThan(1);
    expect(last.right).toBeLessThan(1);
    expect(last.end).toBeLessThan(1);
    expect(Math.abs(last.center - last.stops.at(-1)!)).toBeLessThan(1);
  } finally { await app.cleanup(); }
});

const text = (id: string, content: string): RichNode => ({type:'text',id,content});
const fixture: RichDocumentV1 = {
  schemaVersion:1, state:{level:50}, root:{id:'root',type:'stack',direction:'col',children:[
    {id:'range',type:'slider',bind:'level',min:0,max:100,label:'表示率',unit:'%'},
    {id:'progress',type:'progress',value:{expr:'$state.level'},max:100,label:'進捗',showPercent:true},
    {id:'tabs',type:'tabs',items:Array.from({length:10},(_,i)=>({id:'tab-'+i,label:'操作タブ '+i,content:[text('body-'+i,'表示内容 '+i)]}))},
    {id:'cards',type:'carousel',itemMinWidthPx:205,showIndicators:true,children:Array.from({length:8},(_,i)=>text('card-'+i,'カルーセル '+i))},
    {id:'table',type:'data_table',columns:[{key:'n',label:'値'}],rows:[{n:'行1'},{n:'行2'},{n:'行3'}],pageSize:1},
    {id:'svg',type:'svg_scene',zoomable:true,viewBox:'0 0 100 50',elements:[{tag:'rect',attrs:{x:5,y:5,width:90,height:40,fill:'#0065d0'}}]},
  ]},
};

test('rich controls: edge coordinates, maximum value, visibility, and browser keyboard limits',async({page},info)=>{
  await page.addInitScript(doc=>{window.__pr3aFixtureRichDocument=doc;},fixture);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const n=(id:string)=>page.locator('[data-rich-node-id="'+id+'"]');
  const range=n('range').getByRole('slider');
  const progress=n('progress').getByRole('progressbar');
  const measure=()=>n('range').locator('.rich-range').evaluate(root=>{
    const box=root.getBoundingClientRect(), rail=root.querySelector('.rich-range-rail')!.getBoundingClientRect();
    const fill=root.querySelector('.rich-range-fill')!.getBoundingClientRect();
    return {left:rail.left-box.left,right:box.right-rail.right,ratio:fill.width/rail.width};
  });
  const rangeSamples=[];
  for(const [value,ratio] of [['0',0],['50',.5],['100',1]] as const){
    await range.fill(value);
    await expect(range).toHaveValue(value);
    await expect(progress).toHaveAttribute('value',value);
    await n('range').screenshot({path:info.outputPath('range-'+value+'.png'),animations:'disabled'});
    if(await n('range').locator('.rich-range').count()){
      const m=await measure();
      rangeSamples.push(m);
      expect(m.left).toBeCloseTo(m.right,1);
      expect(m.ratio).toBeCloseTo(ratio,2);
    }
    await n('progress').screenshot({path:info.outputPath('progress-'+value+'.png'),animations:'disabled'});
  }
  await expect(range).toHaveAccessibleName('表示率');
  expect(rangeSamples).toHaveLength(3);
  await range.press('Home');
  await expect(range).toHaveValue('0');
  await range.press('End');
  await expect(range).toHaveValue('100');

  const tabs=n('tabs').getByRole('tab');
  await tabs.first().press('End');
  await expect(tabs.last()).toHaveAttribute('aria-selected','true');
  await expect(tabs.last()).toBeInViewport({ratio:0.98});
  await tabs.last().press('Home');
  await expect(tabs.first()).toBeInViewport({ratio:0.98});
  await expect(tabs.first()).toBeFocused();
  const carousel=n('cards');
  await carousel.getByRole('button',{name:'項目 8'}).click();
  await expect(carousel.getByRole('button',{name:'項目 8'})).toHaveAttribute('aria-current','true');
  const edge=await carousel.locator('.rich-carousel').evaluate(el=>({
    gap:Math.round(el.getBoundingClientRect().right-el.lastElementChild!.getBoundingClientRect().right),
    width:el.clientWidth,
  }));
  console.log('CAROUSEL_EDGE',JSON.stringify(edge));
  await expect.poll(async()=>Math.abs(await carousel.locator('.rich-carousel').evaluate(el=>
    el.getBoundingClientRect().right-el.lastElementChild!.getBoundingClientRect().right))).toBeLessThan(2);
  const nav=n('table').locator('.rich-table-page');
  await expect(nav.getByRole('button').first()).toBeDisabled();
  await nav.getByRole('button').last().click();
  await nav.getByRole('button').last().click();
  await expect(nav.getByRole('button').last()).toBeDisabled();
  await expect(n('table').getByText('行3',{exact:true})).toBeVisible();

  const image=n('svg');
  const view=image.locator('[data-viewer-zoom-surface]');
  const start=Number(await view.getAttribute('data-zoom-scale'));
  await image.getByRole('button',{name:'拡大',exact:true}).click();
  await expect.poll(async()=>Number(await view.getAttribute('data-zoom-scale'))).toBeGreaterThan(start);
  await image.getByRole('button',{name:'縮小',exact:true}).click();
  await expect.poll(async()=>Math.abs(Number(await view.getAttribute('data-zoom-scale'))-start)).toBeLessThan(4);
});
