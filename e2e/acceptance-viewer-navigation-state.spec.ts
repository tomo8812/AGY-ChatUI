import {expect,test,type Locator,type Page} from '@playwright/test';
import JSZip from 'jszip';
import {mockArtifactBytes} from '../server/tests/mock-artifact-fixtures.js';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticPdf,buildSyntheticPng} from './fixtures/syntheticAssets.js';

async function cloneWorkbook(){
  const zip=await JSZip.loadAsync(mockArtifactBytes('xlsx'));
  const read=(path:string)=>zip.file(path)!.async('string');
  const xml=await read('xl/workbook.xml'),rels=await read('xl/_rels/workbook.xml.rels'),types=await read('[Content_Types].xml'),base=await read('xl/worksheets/sheet1.xml');
  const sheet=xml.match(/<sheet [^>]+\/>/)![0];
  const rel=rels.match(/<Relationship [^>]+Target="\/xl\/worksheets\/sheet1.xml"[^>]+\/>/)![0];
  const contentType=types.match(/<Override [^>]*PartName="\/xl\/worksheets\/sheet1.xml"[^>]+\/>/)![0];
  zip.file('xl/workbook.xml',xml.replace(sheet,Array.from({length:6},(_,i)=>sheet.replace('name="Sheet"',`name="Sheet ${i+1}"`).replace('sheetId="1"',`sheetId="${i+1}"`).replace('rId1',`rId${i+10}`)).join('')));
  zip.file('xl/_rels/workbook.xml.rels',rels.replace(rel,Array.from({length:6},(_,i)=>rel.replace('sheet1.xml',`sheet${i+1}.xml`).replace('rId1',`rId${i+10}`)).join('')));
  zip.file('[Content_Types].xml',types.replace(contentType,Array.from({length:6},(_,i)=>contentType.replace('sheet1.xml',`sheet${i+1}.xml`)).join('')));
  for(let i=1;i<=6;i++)zip.file(`xl/worksheets/sheet${i}.xml`,base.replace('sample',`sheet ${i}`));
  return zip.generateAsync({type:'nodebuffer'});
}
async function clonePresentation(){
  const zip=await JSZip.loadAsync(mockArtifactBytes('pptx'));
  const read=(path:string)=>zip.file(path)!.async('string');
  const xml=await read('ppt/presentation.xml'),rels=await read('ppt/_rels/presentation.xml.rels'),types=await read('[Content_Types].xml');
  const base=await read('ppt/slides/slide1.xml'),baseRels=await read('ppt/slides/_rels/slide1.xml.rels');
  const slide=xml.match(/<p:sldId\s[^>]+\/>/)![0];
  const rel=rels.match(/<Relationship[^>]+Target="slides\/slide1.xml"[^>]*\/>/)![0];
  const type=types.match(/<Override[^>]+PartName="\/ppt\/slides\/slide1.xml"[^>]*\/>/)![0];
  zip.file('ppt/presentation.xml',xml.replace(slide,Array.from({length:4},(_,i)=>slide.replace(/id="\d+"/,`id="${256+i}"`).replace(/r:id="[^"]+"/,`r:id="rId${90+i}"`)).join('')));
  zip.file('ppt/_rels/presentation.xml.rels',rels.replace(rel,Array.from({length:4},(_,i)=>rel.replace(/Id="[^"]+"/,`Id="rId${90+i}"`).replace('slide1.xml',`slide${i+1}.xml`)).join('')));
  zip.file('[Content_Types].xml',types.replace(type,Array.from({length:4},(_,i)=>type.replace('slide1.xml',`slide${i+1}.xml`)).join('')));
  for(let i=1;i<=4;i++){
    zip.file(`ppt/slides/slide${i}.xml`,base);zip.file(`ppt/slides/_rels/slide${i}.xml.rels`,baseRels);
  }
  return zip.generateAsync({type:'nodebuffer'});
}
async function revealPage(page:Locator){await page.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))}
async function gridPosition(grid:Locator){return grid.evaluate(el=>({top:el.scrollTop,left:el.scrollLeft}));}
async function expectGridPosition(grid:Locator,position:{top:number;left:number}){
  await expect.poll(()=>gridPosition(grid)).toEqual(position);
}
async function openViewer(page:Page,name:string){
  await page.locator('.workspace-file-link').filter({hasText:name}).click();
  const viewer=page.getByRole('dialog',{name,exact:true});
  await expect(viewer).toBeVisible();
  await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
  return viewer;
}
async function ensureDock(viewer:Locator){
  const button=viewer.getByRole('button',{name:'位置指定',exact:true});
  if(!await button.isVisible()){
    const heading=viewer.locator('.workspace-sheet-page h3').first();
    await heading.click();await expect(button).toBeVisible();
  }
  return button;
}

test('continuous PPTX and virtual workbook pages share their active location with pin mode',async({page})=>{
  test.setTimeout(180_000);
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='viewer_nav_state',{client,userId}=await registerAndSeedAgy(app,username);
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Viewer state'});
    const chatId=chat.data.chat.id;
    const fixtures=[['state.xlsx',await cloneWorkbook()],['state.pptx',await clonePresentation()]] as const;
    const ids:string[]=[];
    for(const [name,content] of fixtures){
      const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content,actorKind:'ai'});
      ids.push(artifact.id);
      if(name.endsWith('.xlsx')){
        // Keep real workbook parsing and sheet identity. This test is about
        // viewport state, not the Office runtime's formula-evaluation queue.
        await page.route('**/api/files/'+artifact.id+'/range?**',route=>{
          const query=new URL(route.request().url()).searchParams;
          if(!query.has('rangeA1'))return route.continue();
          return route.fulfill({json:{artifactId:artifact.id,revision:artifact.revision,sha256:artifact.sha256,cells:[]}});
        });
      }else if(name.endsWith('.pptx')){
        await page.route('**/api/files/'+artifact.id+'/capabilities',async route=>{
          const response=await route.fetch(),json=await response.json();
          const op=json.operations.find((item:{operation:string})=>item.operation==='render_png');
          op.availability='supported';await route.fulfill({response,json});
        });
        // Model the worker's layered preview response as well as its image.
        // Target identity metadata remains the real server's parsed OOXML.
        await page.route('**/api/files/'+artifact.id+'/range?**',route=>{
          const query=new URL(route.request().url()).searchParams;
          if(query.has('targetMetadata'))return route.continue();
          return route.fulfill({json:{artifactId:artifact.id,revision:artifact.revision,sha256:artifact.sha256,shapes:[]}});
        });
        const png=buildSyntheticPng(480,270);
        await page.route('**/api/files/'+artifact.id+'/render?**',route=>route.fulfill({status:200,contentType:'image/png',headers:{'X-Artifact-Revision':String(artifact.revision),'X-Artifact-Sha256':artifact.sha256!},body:png}));
      }
    }
    const now=Date.now();
    app.ctx.db.createMessage({id:'viewer-state-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:fixtures.map(([name])=>`[${name}](${name})`).join('\n\n'),
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:ids,status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const workbook=await openViewer(page,'state.xlsx'),sheets=workbook.locator('.workspace-sheet-page');
    await expect(sheets).toHaveCount(6);
    const first=sheets.first(),last=sheets.last(),firstGrid=first.getByRole('grid');
    await expect(firstGrid).toBeVisible();
    await firstGrid.evaluate(el=>{el.scrollTop=2500;el.scrollLeft=1200});
    await expect.poll(()=>gridPosition(firstGrid)).toEqual({top:2500,left:1200});
    // Native scroll offsets update before the scroll event can commit the
    // new virtual cell window. Wait for a non-A1 cell at the actual hit
    // point, then click it through the browser's normal interaction path.
    const visibleAddress=()=>firstGrid.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      const cell=document.elementFromPoint(rect.left+rect.width*.65,rect.top+rect.height*.45)?.closest<HTMLElement>('[role="gridcell"]');
      return cell&&el.contains(cell)?cell.getAttribute('aria-label'):null;
    });
    let address:string|null=null;
    await expect.poll(async()=>{address=await visibleAddress();return address;}).toMatch(/^(?!A1$)[A-Z]+[1-9]\d*$/);
    const selected=firstGrid.getByRole('gridcell',{name:address!,exact:true});
    await selected.click();
    await expect(selected).toHaveAttribute('aria-selected','true');
    const saved=await gridPosition(firstGrid);
    await revealPage(last);await expect(last.getByRole('grid')).toBeVisible();
    // This proves actual NearViewport eviction, not hidden DOM retention.
    await expect(firstGrid).toHaveCount(0);
    await revealPage(first);await expect(firstGrid).toBeVisible();
    await expectGridPosition(firstGrid,saved);
    await expect(selected).toHaveAttribute('aria-selected','true');
    await (await ensureDock(workbook)).click();
    const pinGrid=workbook.getByRole('grid');
    await expect(workbook.locator('.workspace-sheet-page')).toHaveCount(0);
    await expect(pinGrid).toBeVisible({timeout:30000});
    await expect(pinGrid.getByRole('gridcell',{name:address!,exact:true})).toHaveAttribute('aria-selected','true');
    await expectGridPosition(pinGrid,saved);
    const chooseSheet=async(name:string)=>{
      await workbook.locator('.workspace-sheet-switcher').getByRole('button').click();
      await page.getByRole('option',{name,exact:true}).click();
    };
    await chooseSheet('Sheet 6');
    await expectGridPosition(pinGrid,{top:0,left:0});
    await expect(pinGrid.getByRole('gridcell',{name:'A1',exact:true})).toHaveAttribute('aria-selected','true');
    await chooseSheet('Sheet 1');
    await expectGridPosition(pinGrid,saved);
    await expect(pinGrid.getByRole('gridcell',{name:address!,exact:true})).toHaveAttribute('aria-selected','true');
    await workbook.getByRole('button',{name:'指定を終了',exact:true}).click();
    await expect(firstGrid).toBeVisible();
    await expectGridPosition(firstGrid,saved);
    await expect(selected).toHaveAttribute('aria-selected','true');
    await workbook.locator('.workspace-header').getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(workbook).toHaveCount(0);

    const deck=await openViewer(page,'state.pptx'),slides=deck.locator('.workspace-slide-page');
    await expect(slides).toHaveCount(4);
    const third=slides.nth(2);await revealPage(third);
    await expect(third.getByRole('img',{name:'スライド 3'})).toBeVisible();
    // Do not confuse a rendered, offscreen page with the scroll location.
    // Let the first-frame restore opportunity pass without re-scrolling it,
    // then require that the actual viewport remains on the requested slide.
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await expect(third).toBeInViewport();
    const slideId=await third.getAttribute('data-workspace-page-id');
    const scroller=deck.locator('.viewer-zoom-scroll');
    await expect.poll(()=>scroller.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
    const before=await scroller.evaluate(el=>el.scrollTop);
    expect(before).toBeGreaterThan(0);
    await deck.getByRole('button',{name:'位置指定',exact:true}).click();
    await expect(deck.locator('.workspace-slide-counter')).toHaveText('3 / 4');
    await expect(deck.locator('[data-slide-canvas]')).toHaveAttribute('data-slide-id',slideId!);
    await deck.getByRole('button',{name:'指定を終了',exact:true}).click();
    await expect(third.getByRole('img',{name:'スライド 3'})).toBeVisible();
    await expect.poll(async()=>Math.abs((await scroller.evaluate(el=>el.scrollTop))-before)).toBeLessThanOrEqual(2);
    await deck.getByRole('button',{name:'位置指定',exact:true}).click();
    await expect(deck.locator('.workspace-slide-counter')).toHaveText('3 / 4');
    await deck.locator('.workspace-slide-nav').getByRole('button',{name:'次へ',exact:true}).click();
    await expect(deck.locator('.workspace-slide-counter')).toHaveText('4 / 4');
    await deck.getByRole('button',{name:'指定を終了',exact:true}).click();
    await expect(slides.nth(3).getByRole('img',{name:'スライド 4'})).toBeInViewport();
  }finally{await page.close();await app.cleanup();}
});

test('a saved slide request jumps from ordinary view and a newer PDF slide choice wins',async({page})=>{
  test.setTimeout(120_000);
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='viewer_converted_jump',{client,userId}=await registerAndSeedAgy(app,username);
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Converted slide jump'});
    const chatId=chat.data.chat.id,name='converted-state.pptx';
    const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content:await clonePresentation(),actorKind:'ai'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'converted-slide-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:`[${name}](${name})`,
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    // Only the missing PDF conversion worker is modeled. The real server
    // parses all four slide IDs and resolves the actual saved edit request.
    await page.route('**/api/files/'+artifact.id+'/capabilities',async route=>{
      const response=await route.fetch(),json=await response.json();
      const render=json.operations.find((op:{operation:string})=>op.operation==='render_png');
      render.availability='unavailable';
      await route.fulfill({response,json});
    });
    const pdf=buildSyntheticPdf(Array.from({length:4},()=>({width:600,height:800})));
    await page.route('**/api/files/'+artifact.id+'/content?**',route=>{
      const query=new URL(route.request().url()).searchParams;
      if(query.get('converted')==='pdf')return route.fulfill({status:200,contentType:'application/pdf',body:pdf});
      return route.continue();
    });
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const viewer=await openViewer(page,name),pages=viewer.locator('.pdf-page-slot');
    await expect(pages).toHaveCount(4);
    await viewer.getByRole('button',{name:'位置指定',exact:true}).click();
    const mode=viewer.getByRole('combobox',{name:'PPTX の選択方法',exact:true});
    await mode.selectOption('slide');
    const slideChoice=viewer.locator('.workspace-pptx-target-bar .chat-choice').first().getByRole('button');
    const selectSlide=async(index:string)=>{
      await slideChoice.click();
      await page.getByRole('option',{name:index,exact:true}).click();
      await expect(slideChoice).toHaveText(index);
      await expect(pages.nth(Number(index)-1)).toBeInViewport({ratio:.35});
    };
    await selectSlide('2');
    const whole=viewer.getByRole('button',{name:'スライド全体を対象にする',exact:true});
    await expect(whole).toBeEnabled({timeout:30000});
    await whole.click();
    await expect(viewer.locator('.workspace-selection')).toContainText('スライド 2');
    await viewer.getByRole('textbox',{name:'依頼内容',exact:true}).fill('スライド2の内容を確認する');
    await viewer.getByRole('button',{name:'依頼を追加',exact:true}).click();
    await expect(viewer.getByText('スライド2の内容を確認する',{exact:true})).toBeVisible();
    await viewer.getByRole('button',{name:'指定を終了',exact:true}).click();
    await expect(viewer.getByRole('button',{name:'位置指定',exact:true})).toBeVisible();
    await revealPage(pages.first());
    const jump=viewer.getByRole('button',{name:'対象へ移動',exact:true});
    const resolution=page.waitForResponse(response=>response.request().method()==='GET'&&/\/edit-requests\/[^/?]+$/.test(new URL(response.url()).pathname));
    await jump.click();
    expect((await resolution).ok()).toBe(true);
    await expect(viewer.getByRole('button',{name:'指定を終了',exact:true})).toBeVisible();
    await expect(slideChoice).toHaveText('2');
    await expect(pages.nth(1)).toBeInViewport({ratio:.35});
    await selectSlide('4');
    await expect(pages.nth(1)).not.toBeInViewport();
  }finally{await page.close();await app.cleanup();}
});
