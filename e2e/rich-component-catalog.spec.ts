import { test, expect } from '@playwright/test';
import { richCatalogChildren as children, richCatalogDocument as document } from './fixtures/richComponentCatalog';

test('browser renders the rich UI node catalog and runs each explicit action',async({page},info)=>{
  test.skip(info.project.name!=='pc-chromium');
  test.setTimeout(120000);
  await page.addInitScript((document)=>{
    window.__pr3aFixtureRichDocument=document;
    window.__pr3aRichArtifacts=[{id:'fixture-artifact',userId:'fixture-user',chatId:'fixture-chat',filename:'result.txt'}] as never;
    const actions=()=>window.__pr3aActionLog!;
    Object.defineProperty(window.navigator,'clipboard',{value:{writeText:async(text:string)=>{actions().push(['copy',text])}}});
    window.open=(url)=>{actions().push(['url',String(url)]);return null};
  },document);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  for(const node of children)await expect(page.locator('[data-rich-node-id="'+node.id+'"]')).toBeVisible();
  for(const id of ['mermaid','svg','network','chart','media'])await expect(page.locator('[data-rich-node-id="'+id+'"] svg').first()).toBeVisible();
  await expect(page.locator('[data-rich-node-id="math"] .katex')).toBeVisible();
  await expect(page.getByText('Formatted Markdown')).toHaveJSProperty('tagName','STRONG');
  await expect(page.locator('[data-rich-node-id="table"]')).toContainText('Row item');
  const richNode=(id:string)=>page.locator('[data-rich-node-id="'+id+'"]');
  const indicator=richNode('carousel').getByRole('button',{name:'項目 2'});
  await indicator.click();
  await expect(indicator).toHaveAttribute('aria-current','true');
  await expect(richNode('sources').locator('.rich-sources-compact')).toContainText('Measurements');
  await expect(richNode('table').locator('.rich-status.rich-tone-success')).toHaveText('Ready');
  await expect(richNode('table').locator('.rich-tone-info')).toHaveText('Row item');
  await expect(richNode('table').getByRole('cell',{name:'11/04/2026'})).toBeVisible();
  await expect(richNode('code').getByRole('button',{name:'コピー',exact:true})).toHaveCount(0);
  await expect(richNode('diff').getByRole('button',{name:'コピー',exact:true})).toHaveCount(2);
  await expect(richNode('copy-action').getByRole('button',{name:'Copy result'}).locator('svg')).toHaveCount(1);
  const chart = richNode('chart');
  await expect(chart.getByLabel('軸と単位')).toContainText('(week)');
  await expect(chart.getByLabel('軸と単位')).toContainText('(kg)');
  await expect(chart.getByText('Now',{exact:true})).toBeVisible();
  await expect(chart.getByText('1.0',{exact:true})).toBeVisible();
  await chart.locator('svg').press('Home');
  await expect(chart.getByLabel('グラフの値')).toContainText('Now week');
  await expect(chart.getByLabel('グラフの値')).toContainText('2.0 kg');
  await expect(richNode('chart').locator('.rich-chart-reference.rich-tone-warning')).toContainText('Target');
  for(const id of ['mermaid','svg','network']){
    const diagram=richNode(id);
    await diagram.getByRole('button',{name:'拡大',exact:true}).click();
    await expect.poll(async()=>Number(await diagram.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale'))).toBeGreaterThan(1);
  }
  await expect(richNode('media').locator('[data-viewer-zoom-surface]')).toHaveCount(0);
  expect(await page.evaluate(()=>window.__pr3aActionLog)).toEqual([]);
  await page.getByRole('textbox',{name:'Short text'}).fill('Reference text');
  await page.getByRole('textbox',{name:'Long text'}).fill('Review all readings');
  await page.getByRole('spinbutton',{name:'Quantity'}).fill('7');
  await expect(page.getByRole('progressbar')).toHaveAttribute('value','7');
  const ring=page.locator('[data-rich-node-id="svg"] circle');
  await ring.scrollIntoViewIfNeeded();
  await expect(ring).toHaveAttribute('r','14');
  await page.getByRole('button',{name:'Increase',exact:true}).press('Enter');
  await expect(page.getByRole('slider')).toHaveValue('8');
  await page.getByRole('button',{name:'Select card'}).click();
  await expect(page.getByRole('checkbox',{name:'Check entry'})).toBeChecked();
  await page.getByRole('switch',{name:'Toggle entry'}).click();
  await expect(page.getByRole('checkbox',{name:'Check entry'})).not.toBeChecked();
  await page.getByRole('combobox',{name:'Pick choice'}).selectOption({label:'Second'});
  await expect(page.getByRole('group',{name:'Segment choice'}).getByRole('radio',{name:'Second'})).toBeChecked();
  await page.getByLabel('Review date').fill('2026-11-05');
  await page.getByRole('tab',{name:'Tab one'}).press('ArrowRight');
  await expect(page.getByText('Second tab body')).toBeVisible();
  await page.getByRole('button',{name:/Open details/}).click();
  await expect(page.getByText('Detail body')).toBeVisible();
  await page.getByText('Open popover',{exact:true}).click();
  await expect(page.getByText('Popover body')).toBeVisible();
  await page.getByRole('button',{name:'ポップオーバーを閉じる'}).press('Escape');
  await richNode('tooltip').locator('.rich-overlay-trigger').focus();
  await expect(page.getByText('Help body')).toBeVisible();
  await page.getByRole('button',{name:'適用',exact:true}).click();
  await expect(page.getByRole('slider')).toHaveValue('9');
  await page.getByRole('textbox',{name:'Draft text'}).fill('**Draft result**');
  const clickConfirm=async(name:string,accept:boolean)=>{
    page.once('dialog',dialog=>void(accept?dialog.accept():dialog.dismiss()));
    await page.getByRole('button',{name,exact:true}).click();
  };
  await clickConfirm('Send result',false);
  expect(await page.evaluate(()=>window.__pr3aActionLog)).toEqual([]);
  await page.getByRole('button',{name:'Copy result'}).click();
  await clickConfirm('Open source link',true);
  await page.getByRole('button',{name:'Open artifact'}).click();
  await clickConfirm('ファイルに保存',true);
  await clickConfirm('Send result',true);
  await expect.poll(()=>page.evaluate(()=>window.__pr3aActionLog)).toEqual([
    ['copy','Reference text'],['url','https://example.test/source'],['artifact','fixture-artifact'],
    ['save','draft.md','md','**Draft result**'],['submit','Review all readings'],
  ]);
  await page.getByRole('button',{name:'Reset result'}).click();
  await expect(page.getByRole('slider')).toHaveValue('2');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('rich-catalog.png'),fullPage:true});
});


test('responsive_box aligns its content across PC and iPhone viewports', async ({page}, info) => {
  const layout: RichDocumentV1 = { schemaVersion: 1, root: children.find(node => node.id === 'responsive')! };
  await page.addInitScript((document) => { window.__pr3aFixtureRichDocument = document; }, layout);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const wrapper = page.locator('[data-rich-node-id="responsive"]');
  const responsive = wrapper.locator('.rich-responsive-box');
  const placement = () => responsive.evaluate(box => {
    const child = box.firstElementChild!.getBoundingClientRect();
    const parent = box.getBoundingClientRect();
    const style = getComputedStyle(box);
    return {
      left: child.left - parent.left - parseFloat(style.paddingLeft),
      right: parent.right - child.right - parseFloat(style.paddingRight),
    };
  });
  const desktop = info.project.name === 'pc-chromium';
  const sizes = desktop ? [{width:1280,height:720},{width:1440,height:900},{width:1920,height:1080}]
    : [{width:375,height:812},{width:430,height:932}];
  for (const size of sizes) {
    await page.setViewportSize(size);
    await expect(responsive).toHaveCSS('padding', desktop ? '20px' : '8px');
    if (desktop) await expect(wrapper).toHaveCSS('max-width','480px');
    await expect.poll(async () => {
      const {left, right} = await placement();
      return (desktop ? Math.abs(right) <= 1 : Math.abs(left - right) <= 1) && left > 10;
    }).toBe(true);
  }
});

test('zoomable node-edge diagrams keep node selection at PC and iPhone sizes', async ({ page }, info) => {
  const node = children.find(node => node.id === 'network')!;
  const fixture: RichDocumentV1 = {
    schemaVersion: 1,
    state: { node: '' },
    root: { id: 'root', type: 'stack', direction: 'col', children: [
      node,
      { id: 'selected', type: 'text', content: { expr: '$state.node' } },
    ] },
  };
  await page.addInitScript(value => { window.__pr3aFixtureRichDocument = value; }, fixture);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const diagram = page.locator('[data-rich-node-id="network"]');
  const zoom = diagram.getByRole('button', { name: '拡大', exact: true });
  const destination = diagram.getByRole('button', { name: 'Destination' });
  if (info.project.name === 'iphone-webkit') {
    await zoom.tap();
    await destination.tap();
  } else {
    await zoom.click();
    await destination.click();
  }
  await expect.poll(async () => Number(await diagram.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale'))).toBeGreaterThan(1);
  await expect(page.locator('[data-rich-node-id="selected"]')).toHaveText('b');
});
