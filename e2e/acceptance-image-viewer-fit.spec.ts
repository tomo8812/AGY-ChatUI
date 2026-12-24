import {expect,test,type Locator} from '@playwright/test';
import {PNG} from 'pngjs';
import {createTestServer, registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

function imageFixture(width:number,height:number) {
  const png=new PNG({width,height});
  png.data.fill(220);
  for(let offset=3;offset<png.data.length;offset+=4)png.data[offset]=255;
  return PNG.sync.write(png);
}

// All dimensions are measured on the live product surface (not the window):
// the header, request composer, safe area and inspector can change its height.
async function assertCenteredFit(viewer:Locator){
  const surface=viewer.locator('.viewer-zoom-scroll');
  await expect(surface).toHaveAttribute('data-zoom-scale','100');
  await expect(surface).toHaveAttribute('data-fit-mode','auto');
  await expect.poll(async()=>viewer.evaluate(root=>{
    const sc=root.querySelector<HTMLElement>('.viewer-zoom-scroll')!;
    const img=root.querySelector<HTMLImageElement>('.workspace-image-preview')!;
    const r=sc.getBoundingClientRect(),i=img.getBoundingClientRect();
    return Math.max(
      Math.abs(r.x+r.width/2-i.x-i.width/2),
      Math.abs(r.y+r.height/2-i.y-i.height/2),
      Math.max(0,sc.scrollWidth-sc.clientWidth),
      Math.max(0,sc.scrollHeight-sc.clientHeight),
      Math.abs(sc.scrollLeft),Math.abs(sc.scrollTop),
    );
  })).toBeLessThanOrEqual(2);
}

test('portrait and landscape images fit centrally at 100% and share the chat composer without losing its draft',async({page})=>{
  test.setTimeout(120_000);
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const username='image_viewer_fit',{client,userId}=await registerAndSeedAgy(server,username);
    await client.request('PATCH','/api/preferences',{theme:'dark',hapticFeedback:true,notifyOnResponse:false});
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Image fit'});
    expect(chat.status).toBe(201);
    const chatId=chat.data.chat.id;
    const files=[{name:'portrait.png',width:960,height:1706},{name:'landscape.png',width:1706,height:960}];
    const artifactIds:string[]=[];
    for(const {name,width,height} of files){
      const {artifact}=await server.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content:imageFixture(width,height),actorKind:'ai'});
      artifactIds.push(artifact.id);
    }
    const now=Date.now();
    server.ctx.db.createMessage({id:'image-viewer-fit',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:files.map(f=>`[${f.name}](${f.name})`).join('\n\n'),
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds,status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const chatDraft=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await chatDraft.fill('既存下書き');
    let expectedDraft='既存下書き';
    for(const f of files){
      await page.locator('.workspace-file-link').filter({hasText:f.name}).click();
      const viewer=page.getByRole('dialog',{name:f.name,exact:true});
      const image=viewer.locator('.workspace-image-preview');
      await expect(image).toBeVisible({timeout:20_000});
      await expect.poll(()=>image.evaluate((el:HTMLImageElement)=>el.complete&&el.naturalWidth>0)).toBe(true);
      await assertCenteredFit(viewer);
      const surface=viewer.locator('.viewer-zoom-scroll');
      await expect(viewer.locator('.viewer-zoom-toolbar')).toHaveCount(0);
      await expect(viewer.getByText(f.width+' × '+f.height+' px',{exact:true})).toHaveCount(0);
      // The original modifier-wheel gesture still commits a scaled surface.
      const bounds=await surface.boundingBox();
      if(!bounds)throw new Error('Missing viewer surface');
      const center={clientX:bounds.x+bounds.width/2,clientY:bounds.y+bounds.height/2};
      await surface.dispatchEvent('wheel',{...center,ctrlKey:true,deltaY:-220,deltaMode:0,bubbles:true,cancelable:true});
      await expect.poll(async()=>Number(await surface.getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
      await expect(surface).toHaveAttribute('data-fit-mode','manual');
      await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
      await expect.poll(()=>surface.evaluate(el=>Math.max(el.scrollWidth-el.clientWidth,el.scrollHeight-el.clientHeight))).toBeGreaterThan(0);
      await surface.dispatchEvent('wheel',{...center,ctrlKey:true,deltaY:2000,deltaMode:0,bubbles:true,cancelable:true});
      await assertCenteredFit(viewer);
      await viewer.getByRole('button',{name:'その他の操作'}).click();
      await expect(viewer.getByRole('button',{name:'品質検証'})).toHaveCount(0);
      await viewer.getByRole('button',{name:'ファイル詳細'}).click();
      await expect(viewer.getByText(f.width+' × '+f.height+' px',{exact:true})).toBeVisible();
      await viewer.getByRole('button',{name:'パネルを閉じる',exact:true}).click();
      const composer=viewer.locator('.request-dock .composer-box');
      await expect(composer.locator('.chat-writing textarea')).toHaveCount(1);
      const position=viewer.locator('.workspace-position-control').getByRole('button',{name:'位置指定'});
      await expect(composer.getByRole('button',{name:'位置指定'})).toHaveCount(0);
      expect((await position.boundingBox())!.y+(await position.boundingBox())!.height).toBeLessThanOrEqual((await composer.boundingBox())!.y+1);
      await expect(position).toHaveAttribute('data-variant','outline');
      await expect(position).toHaveAttribute('data-color','secondary');
      await expect(position).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await expect(position).toHaveCSS('border-top-width','0px');
      expect(await position.evaluate(el=>getComputedStyle(el,'::before').backgroundColor)).toBe('rgba(0, 0, 0, 0)');
      const instruction='画像の表示を確認する';
      await composer.getByRole('textbox',{name:'依頼内容',exact:true}).fill(instruction);
      await assertCenteredFit(viewer);
      await composer.getByRole('button',{name:'下書きへ',exact:true}).click();
      await expect(viewer).toHaveCount(0);
      expectedDraft+='\n【'+f.name+' / v1】 '+instruction;
      await expect(chatDraft).toHaveValue(expectedDraft);
    }
    expect(server.ctx.db.listMessages(userId,chatId).filter(m=>m.role==='user')).toHaveLength(0);
  }finally{await server.cleanup();}
});
