import {test,expect} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticPng} from './fixtures/syntheticAssets.js';

for(const gpu of [true,false])test('native answer: same-chat image search, offline map ('+(gpu?'WebGL':'no WebGL')+'), static HTML and click-to-connect video',async({page,context},testInfo)=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const {userId,client}=await registerAndSeedAgy(server,'view_check');
    const mk=async(title:string)=>(await client.request<{chat:{id:string}}>('POST','/api/chats',{title})).data.chat.id;
    const chatId=await mk('汎用UI'),other=await mk('別の会話');
    for(const [id,name,width] of [[chatId,'公園・北.png',31],[chatId,'公園・南.png',43],[other,'公園・別の会話.png',71]] as const)
      await server.ctx.artifactService.createArtifact({chatId:id,userId,scopeKind:'chat',relPath:name,content:buildSyntheticPng(width,16),actorKind:'user'});
    const html='<h2>工程表</h2><details><summary>作業の内訳</summary><table><tr><th>段階</th><td>品質確認</td></tr></table></details><a href="https://example.invalid/reference">資料を開く</a><form><label for="priority">優先度</label><select id="priority"><optgroup label="候補"><option value="a">低</option><option selected value="b">高</option></optgroup></select><label>量<input type="range" min="2" max="12" step="2" value="4"></label><label><input type="radio" name="channel" checked>一つ目</label><label><input type="radio" name="channel">二つ目</label></form><form><label><input type="radio" name="channel" checked>別枠</label></form>';
    const source = [
      '<col><define name="$selected" value="&quot;&quot;" />',
      '<search-image query="公園" aspectRatio="1.5" radius="md" fit="contain" />',
      '<map route="true" :selected="$selected" height="280">',
      '<map-marker label="海峡東" lat="30" lng="179" category="東" />',
      '<map-marker label="海峡西" lat="30" lng="-179" category="西" /></map>',
      '<text :text="&quot;選択: &quot; + $selected" />',
      '<html-view height="300" title="作業資料">' + html + '</html-view>',
      '<youtube video="https://youtu.be/Abc12345678" title="デモ映像" /></col>',
    ].join('\n');
    server.ctx.db.createMessage({id:'media-views',chatId,userId,role:'assistant',status:'completed',contentText:source});
    const outside:string[]=[];
    // Never contact an external provider, including the authorized player step.
    await context.route('https://**/*',r=>{outside.push(r.request().url());return r.fulfill({status:200,contentType:'text/html',body:'<title>Local test player</title>'});});
    if(!gpu)await page.addInitScript(()=>{
      const original=HTMLCanvasElement.prototype.getContext;Object.defineProperty(HTMLCanvasElement.prototype,'getContext',{value:function(this:HTMLCanvasElement,type:string,...args:unknown[]){
        return type.includes('webgl')?null:Reflect.apply(original,this,[type,...args]);
      }});
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);await page.getByLabel('ユーザー名').fill('view_check');
    await page.getByLabel('パスワード').fill('password123');await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const surface=page.locator('[data-native-openui] .agy-openui-surface');
    // Wait for the lazy product renderer independently of the image contract.
    await expect(surface).toBeVisible({timeout:60000});
    if(testInfo.project.name==='iphone-webkit'){
      for(const name of ['SearchImage','Map','HtmlView','YouTube'])
        await expect(surface.locator('figure.k-block[data-pwa-view="'+name+'"] > figcaption.k-block-title')).toHaveCount(1);
      await expect(surface.locator('[data-pwa-view=MapMarker].k-list-item')).toHaveCount(2);
      await expect(surface.locator('[data-pwa-view=SearchImage] [data-pwa-view=Image]')).toHaveCount(1);
      await expect(surface.locator('[data-pwa-view=HtmlView] table.k-table')).toHaveCount(1);
      await expect(surface.locator('[data-pwa-view=YouTube] button.k-button')).toHaveCount(1);
    }else await expect(surface.locator('[data-pwa-view]')).toHaveCount(0);
    const list=surface.getByRole('combobox',{name:'この会話の画像'});
    await expect(list.locator('option')).toHaveCount(2);await list.selectOption({label:'公園・南.png'});
    await expect.poll(()=>surface.getByRole('img',{name:'公園・南.png',exact:true}).evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(43);
    await expect(surface.getByText('公園・別の会話.png')).toHaveCount(0);
    const richMap=surface.locator('.iui-map');
    await expect(surface.locator('figure.agy-openui-map')).toHaveAttribute('data-map-engine',gpu?'maplibre':'svg');
    const map=surface.locator('.agy-openui-map-canvas');
    if(gpu){
      await expect(richMap.locator('.iui-map-marker')).toHaveCount(2);
      await (testInfo.project.name==='iphone-webkit'?richMap.getByRole('button',{name:'地図を拡大'}):richMap.locator('.maplibregl-ctrl-zoom-in')).click();
      await richMap.getByRole('button',{name:'全地点を表示'}).click();
    }else{
      const land=map.locator('.agy-openui-map-land'),initial=await land.getAttribute('transform');
      await expect(map.locator('defs path')).toHaveAttribute('d',/^M/);
      await richMap.getByRole('button',{name:'地図を拡大'}).click();expect(await land.getAttribute('transform')).not.toBe(initial);
      await map.focus();await page.keyboard.press('ArrowLeft');await richMap.getByRole('button',{name:'全地点を表示'}).click();await expect(land).toHaveAttribute('transform',initial!);
    }
    await surface.locator('ol').getByRole('button',{name:'海峡西',exact:true}).click();await expect(surface.getByText('選択: 海峡西')).toBeVisible();
    await expect(surface.getByRole('heading',{name:'工程表'})).toBeVisible();await surface.getByText('作業の内訳',{exact:true}).click();await expect(surface.getByRole('cell',{name:'品質確認'})).toBeVisible();
    const priority=surface.getByLabel('優先度');
    await expect(priority).toHaveValue('b');
    await priority.selectOption('a');await expect(priority).toHaveValue('a');
    const range=surface.getByRole('slider',{name:'量'});await expect(range).toHaveAttribute('min','2');
    await expect(range).toHaveAttribute('max','12');await range.focus();await range.press('ArrowRight');await expect(range).toHaveValue('6');
    await surface.getByRole('radio',{name:'二つ目'}).check();
    await expect(surface.getByRole('radio',{name:'一つ目'})).not.toBeChecked();
    await expect(surface.getByRole('radio',{name:'別枠'})).toBeChecked();
    let dialog='';page.once('dialog',async d=>{dialog=d.message();await d.dismiss();});
    await surface.getByRole('link',{name:'資料を開く'}).click();await expect.poll(()=>dialog).toContain('https://example.invalid/reference');
    await expect(surface.locator('iframe')).toHaveCount(0);expect(outside).toEqual([]);
    await testInfo.attach('native-media-before-consent',{body:await surface.screenshot({path:testInfo.outputPath('media-before-consent.png')}),contentType:'image/png'});
    await richMap.getByRole('button',{name:'Expand'}).click();await expect(surface.getByRole('dialog',{name:'Map'})).toBeVisible();
    await surface.getByRole('button',{name:'Collapse'}).click();await expect(richMap).toBeVisible();
    expect(outside).toEqual([]);
    await surface.getByRole('button',{name:'YouTube に接続してプレーヤーを表示'}).click();
    await expect.poll(()=>outside).toEqual(['https://www.youtube-nocookie.com/embed/Abc12345678']);
    await surface.getByRole('button',{name:'プレーヤーを閉じる'}).click();await expect(surface.locator('iframe')).toHaveCount(0);
    expect(server.ctx.db.getMessage(userId,'media-views')?.contentText).toBe(source);
  }finally{await server.cleanup();}
});
