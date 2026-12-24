import {test,expect,type Page} from '@playwright/test';
async function standalone(page:Page,fixture=''){
  const unexpected:string[]=[],errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin==='http://127.0.0.1:5176'&&!u.pathname.startsWith('/api/'))return route.continue();
    unexpected.push(u.origin+u.pathname);return route.abort();
  });
  await page.goto('/openui-proof.html'+(fixture?'?fixture='+fixture:''));
  return ()=>{expect(unexpected).toEqual([]);expect(errors).toEqual([]);};
}
test('upstream surface, streaming, action, SVG, theme and local-only dependencies',async({page})=>{
  const clean=await standalone(page); const surface=page.locator('.agy-openui-surface');
  await expect(surface.getByText('Independent OpenUI')).toBeVisible();await expect(surface.getByRole('img',{name:'図'})).toBeVisible();
  await surface.getByRole('button',{name:'増やす'}).click();await expect(surface.getByText('回数: 1')).toBeVisible();
  await page.getByRole('button',{name:'開始'}).click();await expect(surface).toHaveAttribute('data-openui-streaming','true');
  await page.getByRole('button',{name:'次の行'}).click();await page.getByRole('button',{name:'確定'}).click();await expect(surface).toHaveAttribute('data-openui-streaming','false');
  await page.getByRole('button',{name:'テーマ'}).click();await expect(surface).toHaveAttribute('data-openui-mode','dark');clean();
});
test('map preserves selection and category without requesting tiles, routes or photos',async({page})=>{
  // Force the offline renderer so the no-network contract is independent of GPU availability.
  await page.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type:string,...args:unknown[]){
      if(['webgl','webgl2','experimental-webgl'].includes(type))return null;
      return (original as Function).call(this,type,...args);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  const clean=await standalone(page,'offline');await expect(page.getByText('画像: 公園の入口')).toBeVisible();
  const map=page.locator('.agy-openui-map');
  await expect(map).toHaveAttribute('data-map-engine','svg');
  await map.locator('svg.agy-openui-map-canvas').getByRole('button',{name:'南の広場'}).click();
  await expect(page.getByText('選択: 南の広場')).toBeVisible();
  await map.getByRole('button',{name:'地図を全画面表示'}).click();
  const results=map.getByLabel('地図の結果');
  await expect(results.getByRole('button',{name:'南の広場'})).toBeVisible();
  await map.getByRole('combobox',{name:'地点の分類'}).selectOption({label:'入口'});
  await expect(results.getByRole('button',{name:'南の広場'})).toHaveCount(0);
  await expect(map.locator('svg.agy-openui-map-canvas').getByRole('button',{name:'南の広場'})).toHaveCount(0);
  await expect(results.getByRole('button',{name:'北の入口'})).toBeVisible();
  await map.getByRole('button',{name:'地図を閉じる'}).click();
  clean();
});
test('field bounds are enforced before any reactive write',async({page})=>{
  const clean=await standalone(page,'fields'),limit=4096;
  for(const [name,before] of [['短文','入力前'],['長文','編集前'],['数値','2']]){
    const field=page.getByRole('textbox',{name,exact:true});await field.fill('あ'.repeat(limit+1));
    await expect(field).toHaveValue(before);await expect(page.getByRole('alert')).toContainText('変更を適用していません');
    const next=name==='数値'?'27':'😀'.repeat(limit/2);await field.fill(next);await expect(field).toHaveValue(next);
    await field.fill(name==='数値'?'28':'日本語');await field.blur();
  }
  await expect(page.getByText('数: 28',{exact:true})).toBeVisible();
  const field=page.getByRole('textbox',{name:'短文',exact:true});
  await field.evaluate((element,size)=>{
    const el=element as HTMLInputElement, data='あ'.repeat(size);
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,data);
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data,isComposing:true}));
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data}));
  },limit+1);
  await expect(field).toHaveValue('日本語');await expect(page.getByRole('alert')).toBeVisible();
  expect(await page.evaluate(()=>Math.max(...((window as Window & {fieldSamples:number[]}).fieldSamples)))).toBe(limit);clean();
});

test('HTML is semantic and an invalid video remains local without hiding siblings',async({page})=>{
  const clean=await standalone(page,'embeds'),surface=page.locator('.agy-openui-surface');
  await expect(surface.getByText('前の本文')).toBeVisible();await expect(surface.getByText('後ろの本文')).toBeVisible();
  await expect(surface.locator('.agy-openui-html b')).toHaveText('HTMLセンチネル');
  await expect(surface.locator('.agy-openui-video')).toContainText('有効な YouTube の動画 ID');
  await expect(surface.locator('iframe,video,audio,source,img,script,[srcdoc],a[href]')).toHaveCount(0);
  expect(await surface.innerHTML()).not.toMatch(/example\.invalid/);clean();
});

test('the registered v87 presentation slots match public tag positions',async({page})=>{
  // Use Vite's actual catalog and installed upstream schemas: checking only the
  // prop table or the view declarations would miss an unused argument.
  await standalone(page);
  const actual=await page.evaluate(async()=>{
    const target='/src/components/openui/catalog.tsx';
    const {agyOpenUiLibrary}=await import(target);
    return Object.fromEntries(Object.entries(agyOpenUiLibrary.components).map(([name,def])=>[
      name,Object.keys((def as {props:{shape:Record<string,unknown>}}).props.shape).join(' '),
    ]));
  });
  const {props}=await import('../../shared/component-props.js');
  for(const name of ['Badge','Box','Card','Text','Title','Label','Caption','Math','Button','IconButton','Slider','RadioGroup'] as const) {
    expect(actual[name],name).toBe(props[name]);
  }
});

test('v87 timer buttons are canonical SDK controls and retain the original tick/reset',async({page})=>{
  const clean=await standalone(page,'timer');
  const timer=page.getByRole('timer',{name:'Clock'});
  const start=timer.getByRole('button',{name:'Start'}), reset=timer.getByRole('button',{name:'Reset'});
  await expect(start).toHaveClass(/(?:^|\s)Button_Button(?:\s|$)/);
  await expect(start).not.toHaveClass(/(?:^|\s)_Button_[^\s]+/);
  await expect(start).toHaveAttribute('data-color','success');
  await expect(start).toHaveAttribute('data-size','lg');
  await expect(reset).toHaveAttribute('data-variant','outline');
  await start.click();
  await expect(timer.getByRole('button',{name:'Pause'})).toHaveAttribute('data-color','danger');
  await expect(page.getByText(/^Remaining [1-5]?\d$/)).toBeVisible();
  await reset.click();
  await expect(page.getByText('Remaining 60',{exact:true})).toBeVisible();
  clean();
});
