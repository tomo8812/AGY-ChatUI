import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const start=(file:string)=>file.slice(0,file.lastIndexOf('-'));
const svgElement:Record<string,string>={Circle:'circle',Ellipse:'ellipse',Rect:'rect',Line:'line',Path:'path',Polyline:'polyline',Polygon:'polygon',SvgText:'text',G:'g',Svg:'svg'};
const footer='Swift fixture end marker';
const header='Swift fixture start marker';
async function login(page:Page, username:string) {
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button',{name:'ログイン',exact:true}).click();
}
async function operate(file:string, view:Locator, page:Page, mobile:boolean):Promise<string>{
  const type=start(file);
  const exact=(value:string)=>view.getByText(value,{exact:true}).first();
  const button=(value:string)=>view.getByRole('button',{name:value,exact:true});
  if(svgElement[type]){
    await expect(view.locator('svg').first()).toBeVisible();
    if(type!=='Svg') expect(await view.locator('svg '+svgElement[type]).count()).toBeGreaterThan(0);
    return 'Svg/shape output; check accessibility and geometry separately';
  }
  switch(file){
    case 'Input-1.oui':
      await view.getByRole('textbox',{name:'Name',exact:true}).fill('Swift test');
      await expect(exact('Hello, Swift test.')).toBeVisible();return 'typing changes linked text';
    case 'TextArea-1.oui':
      await view.getByRole('textbox',{name:'Note',exact:true}).fill('Swift test');
      await expect(exact('For the driver: SWIFT TEST')).toBeVisible();return 'editing multiline alters derived uppercase text';
    case 'Checkbox-1.oui':
      await expect(exact('1 of 3 packed')).toBeVisible();
      await exact('Passport').click();
      await expect(view.getByRole('checkbox',{name:'Passport',exact:true})).toBeChecked();
      await expect(exact('2 of 3 packed')).toBeVisible();return 'checkbox toggles and derived counter updates';
    case 'IconButton-1.oui':
      await button('More').click();
      await expect(exact('Pasta night for 5 guests')).toBeVisible();
      await button('Reset').click();
      await expect(exact('Pasta night for 4 guests')).toBeVisible();return 'named icon control changes and resets state';
    case 'SegmentedControl-1.oui':
      await exact('Large').click();
      await expect(view.getByText(/Large:.*3[.,]50/)).toBeVisible();return 'segment changes calculated price';
    case 'Slider-1.oui': {
      const old=await view.getByText(/Total:/).innerText();
      const slider=view.getByRole('slider',{name:'Tip',exact:true});
      await slider.focus();await slider.press('ArrowRight');
      await expect.poll(()=>view.getByText(/Total:/).innerText()).not.toBe(old);return 'keyboard increments and total updates';
    }
    case 'Popover-1.oui':
      await button('CPI').focus();await button('CPI').press('Enter');
      await expect(page.getByText(/The average change over time/)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByText(/The average change over time/)).not.toBeVisible();
      await expect(button('CPI')).toBeFocused();return 'popover opens and closes, focus returned';
    case 'Select-1.oui':
      if(await view.locator('select').first().isVisible()){
        await view.locator('select').first().selectOption({label:'Porto'});
        await expect(exact('Flights to por are shown below.')).toBeVisible();
        return 'desktop select updates state';
      }
      await view.getByText('Choose a city',{exact:true}).click();
      await page.getByText('Porto',{exact:true}).last().click();
      await expect(exact('Flights to por are shown below.')).toBeVisible();
      return 'anchored popup selects option, closes and updates state';
    case 'Celebration-1.oui':
      if(!mobile) return 'desktop state fixture; mobile exercises Swift container overlay';
      await expect(view.locator('[data-pwa-view=Celebration]')).toHaveCount(0);
      for(let i=0;i<5;i++)await button('Add a point').click();
      await expect(exact('Score: 5 of 5')).toBeVisible();
      await expect(view.locator('[data-pwa-view=Celebration]')).toBeVisible();
      await button('Reset').click();
      await expect(exact('Score: 0 of 5')).toBeVisible();
      return 'confetti appears only after explicit fifth press; score resets';
    case 'Carousel-1.oui':
      if(!mobile)return 'desktop carousel data; mobile exercises Swift scroll track';
      const track=view.getByRole('region',{name:'カルーセル'});
      await expect(track).toBeVisible();
      expect(await track.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
      await track.evaluate(el=>el.scrollTo({left:el.scrollWidth}));
      await expect.poll(()=>track.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
      return 'fixed-width ordered cards scroll in their own track';
    case 'DatePicker-1.oui':
      if(!mobile) return 'desktop DatePicker drawn; mobile exercises Swift calendar';
      await expect(exact('3 nights')).toBeVisible();
      await button('Check-in').click();
      const calendar=page.getByRole('dialog',{name:'Check-in'});
      await expect(calendar).toBeVisible();
      await expect(calendar.getByRole('button',{name:'2026-06-12',exact:true})).toHaveAttribute('aria-pressed','true');
      await calendar.getByRole('button',{name:'2026-06-13',exact:true}).click();
      await expect(calendar).not.toBeVisible();
      await expect(exact('2 nights')).toBeVisible();
      await expect(button('Check-in')).toBeFocused();
      return 'calendar chooses a civil date, closes, and updates shared duration';
    case 'Table-1.oui':
      expect(await view.locator('table tr').count()).toBeGreaterThan(1);return 'semantic rendered table with data rows';
    default:
      if(type==='Chart') {
        expect(await view.locator('svg,canvas').count()).toBeGreaterThan(0);
        return 'chart drawing present; not an operation test';
      }
      if(type==='Image') return 'original image reference rendered without dispatch to unauthorized remote; actual pixels separate';
      return 'initial rendering and original retention only';
  }
}
test('official SwiftUI fixtures: stored original, fenced AGY entry, drawing and selected operations',async({page},info)=>{
  const root=process.env.AGY_SWIFT_FIXTURE_DIR;
  const dist=process.env.AGY_QA_DIST;
  test.skip(!root||!dist,'Requires frozen build and local pinned Swift fixture checkout.');
  test.setTimeout(600_000);
  const include=new Set((process.env.AGY_SWIFT_FIXTURE_NAMES||'').split(',').filter(Boolean));
  const files=(await fs.readdir(root!)).filter(f=>f.endsWith('.oui')&&(!include.size||include.has(f))).sort();
  expect(files).toHaveLength(include.size||66);
  const server=await createTestServer({installDocRuntime:'off',webDistDir:dist!});
  const results:any[]=[],jsErrors:string[]=[],requests:string[]=[],writes:string[]=[];
  await page.route(u=>/^https?:$/.test(u.protocol)&&u.origin!==server.baseUrl,route=>{requests.push(route.request().url());return route.abort();});
  page.on('pageerror',e=>jsErrors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST'&&/\/api\/chats\/[^/]+\/(messages|artifacts)$/.test(new URL(r.url()).pathname))writes.push(r.url());});
  try{
    const username='swift_fixture_independent';
    const owner=await registerAndSeedAgy(server,username);
    for(const [i,file] of files.entries()){
      const original=await fs.readFile(path.join(root!,file),'utf8');
      const content=header+'\n\n```openui\n'+original+(original.endsWith('\n')?'':'\n')+'```\n\n'+footer;
      const chat=(await owner.client.request<{chat:{id:string}}>('POST','/api/chats',{title:file})).data.chat.id;
      const id='swift-fixture-'+i;
      server.ctx.db.createMessage({id,userId:owner.userId,chatId:chat,role:'assistant',status:'completed',contentText:content});
      const row:any={file,type:start(file),fixtureSha256:createHash('sha256').update(original).digest('hex'),savedExact:false,rendered:false};
      results.push(row);
      try{
        await page.goto(server.baseUrl+'/?chatId='+chat);
        if(i===0)await login(page,username);
        await expect(page.getByText(header,{exact:true})).toBeVisible({timeout:8000});
        await expect(page.getByText(footer,{exact:true})).toBeVisible();
        const entry=page.locator('[data-native-openui]');
        const view=entry.locator('.agy-openui-surface');
        await expect(entry.locator('.agy-openui-surface, p[role=status]').first()).toBeVisible({timeout:6500});
        if(!(await view.count())){
          row.status=(await entry.innerText()).slice(0,300);
          throw Error('OpenUI program was not rendered.');
        }
        await expect(view).toBeVisible();
        row.rendered=true;
        const diagnostic=view.locator('.agy-openui-diagnostic');
        row.diagnostics=await diagnostic.allTextContents();
        // Pinned Swift ExamplesTests.swift:28–42: these are authored negative examples.
        const mobile=info.project.name==='iphone-webkit';
        if(/^Chart-[89]\.oui$/.test(file)){
          await expect(diagnostic).toContainText(/type-mismatch|invalid|enum/i);
          await expect(view.getByText(file==='Chart-8.oui'?'Two laptops compared':'Goals this month',{exact:true})).toBeVisible();
          await expect(view.locator('[data-pwa-view=Chart], .openui-intelligent-chart')).toHaveCount(0);
          row.assertion='pinned Swift negative example; invalid chart omitted, remaining heading retained';
          row.expectedSwiftRefusal=true;
        }else{
          await expect(diagnostic).toHaveCount(0);
          row.assertion=await operate(file,view,page,mobile);
        }
        row.markers=await view.locator('[data-pwa-view]').evaluateAll(els=>[...new Set(els.map(e=>e.getAttribute('data-pwa-view')))]);
        if(process.env.AGY_SWIFT_SHOTS==='1')await page.screenshot({path:info.outputPath(file+'.png')});
      }catch(err){row.error=String(err).slice(0,1200);}
      row.savedExact=server.ctx.db.getMessage(owner.userId,id)?.contentText===content;
      await fs.writeFile(info.outputPath('swift-fixtures-matrix.json'),JSON.stringify({results,jsErrors,requests,writes},null,2));
    }
    expect(results.filter(r=>r.error||!r.savedExact||!r.rendered)).toEqual([]);
    expect(jsErrors).toEqual([]);expect(requests).toEqual([]);expect(writes).toEqual([]);
  }finally{await server.cleanup();}
});
