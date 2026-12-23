import {expect,test} from '@playwright/test';
import type {RichDocumentV1} from '../shared/rich-schema';

test('saved V1 uses the real OpenUI layout, controlled widgets and literal typography',async({page})=>{
  const literal='[文字列](https://example.test/) **原文**';
  const doc:RichDocumentV1={schemaVersion:1,state:{qty:2,check:false},root:{id:'root',type:'stack',direction:'col',children:[
    {id:'grid',type:'grid',columns:2,children:[{id:'title',type:'heading',level:2,content:'表題'},{id:'caption',type:'caption',content:literal}]},
    {id:'card',type:'card',children:[{id:'text',type:'text',content:literal}]},
    {id:'range',type:'slider',bind:'qty',label:'数量',min:0,max:10},
    {id:'check',type:'checkbox',bind:'check',label:'含める'},
    {id:'value',type:'text',content:{expr:'formatNumber($state.qty)'}},
  ]}};
  await page.addInitScript(data=>{window.__pr3aFixtureRichDocument=data},doc);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const surface=page.locator('.agy-openui-surface');
  for(const part of ['col','grid','title','caption','card','text','slider','checkbox'])
    await expect(surface.locator('.openui-intelligent-'+part).first()).toBeVisible();
  await expect(surface.getByRole('heading',{name:'表題',level:2})).toBeVisible();
  await expect(surface.getByRole('link')).toHaveCount(0);
  await expect(surface.locator('[data-rich-node-id="text"]')).toHaveText(literal);
  await surface.getByRole('slider',{name:'数量'}).fill('4');
  await expect(surface.locator('[data-rich-node-id="value"]')).toHaveText('4');
  await surface.getByRole('checkbox',{name:'含める'}).click();
  await expect(surface.getByRole('checkbox',{name:'含める'})).toBeChecked();
  expect(await page.evaluate(()=>window.__pr3aActionLog)).toEqual([]);
});
