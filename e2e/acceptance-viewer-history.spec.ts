import {expect,test,type Locator} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticPng} from './fixtures/syntheticAssets.js';
import {openViewerHistory,closeViewerHistory} from './helpers/viewerMetadata.js';

async function geometry(surface:Locator){
  return surface.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return {x:r.x,y:r.y,width:r.width,height:r.height,scrollTop:el.scrollTop,scrollLeft:el.scrollLeft,scale:el.getAttribute('data-zoom-scale')};
  });
}
for(const theme of ['light','dark'] as const){
  test(`viewer history uses the true top-layer timeline and restores immutable revisions (${theme})`,async({page},testInfo)=>{
    test.setTimeout(120_000);
    const app=await createTestServer({installDocRuntime:'off'});
    try{
      const {client,userId}=await registerAndSeedAgy(app,'viewer_history_actor');
      await client.request('PATCH','/api/preferences',{theme,hapticFeedback:true,notifyOnResponse:false});
      const res=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'History timeline actor'});
      const chatId=res.data.chat.id;
      const original='First version\nOriginal words.\n';
      const revised='Second version\nRevised words.\n';
      const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:'history-notes.txt',content:Buffer.from(original),actorKind:'ai'});
      const imageBytes=buildSyntheticPng(800,1200);
      const {artifact:image}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:'history-image.png',content:imageBytes,actorKind:'ai'});
      const edit=(revision:number,content:string)=>client.request('POST','/api/files/'+artifact.id+'/edit',{expectedRevision:revision,operations:[{op:'replace_source',content}]});
      expect((await edit(1,revised)).status).toBe(200);
      expect((await edit(2,original)).status).toBe(200);
      const now=Date.now();
      app.ctx.db.createMessage({id:'viewer-history-actor',chatId,userId,clientMessageId:null,role:'assistant',
        contentText:'[history-notes.txt](history-notes.txt)\n\n[history-image.png](history-image.png)',thoughtsText:'',toolCalls:[],attachments:[],
        artifactIds:[artifact.id,image.id],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
      await page.goto(app.baseUrl+'/?chatId='+chatId);
      await page.getByLabel('ユーザー名').fill('viewer_history_actor');
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button',{name:'ログイン',exact:true}).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
      await page.getByRole('textbox',{name:'メッセージ',exact:true}).fill('チャットの下書き');
      await page.locator('.workspace-file-link').filter({hasText:'history-notes.txt'}).click();
      const viewer=page.getByRole('dialog',{name:'history-notes.txt',exact:true});
      const physicalViewer=page.locator('dialog:has(> .artifact-workspace-modal)');
      const header=viewer.locator('.workspace-header');
      await expect(header.locator('.workspace-filename')).toHaveText('history-notes.txt');
      const buttons=header.locator('.workspace-header-control');
      await expect(buttons).toHaveCount(4);
      await expect.poll(()=>buttons.evaluateAll(els=>Math.min(...els.flatMap(el=>{const r=el.getBoundingClientRect();return [r.width,r.height]})))).toBeGreaterThanOrEqual(43.5);
      const align=await buttons.evaluateAll(els=>els.map(el=>{const r=el.getBoundingClientRect();return (r.top+r.bottom)/2}));
      expect(Math.max(...align)-Math.min(...align)).toBeLessThanOrEqual(1);

      await expect(viewer.locator('.workspace-status')).toHaveCount(0);
      await expect(header.getByRole('button',{name:'バージョン履歴',exact:true})).toBeVisible();
      await expect(header.getByRole('button',{name:'その他の操作',exact:true})).toBeVisible();
      await expect(header.getByRole('link',{name:'ダウンロード',exact:true})).toBeVisible();
      await viewer.getByRole('button',{name:'その他の操作'}).click();
      await expect(viewer.locator('.workspace-menu').getByRole('button',{name:'バージョン履歴',exact:true})).toHaveCount(0);
      await viewer.getByRole('button',{name:'ファイル詳細'}).click();
      await expect(header.locator('[data-screen-navigation]')).toHaveAttribute('data-screen-navigation','back');
      await expect(header.getByRole('button',{name:'閉じる',exact:true})).toHaveCount(0);
      const details=viewer.locator('.workspace-inspector dl');
      await expect(details).toContainText('history-notes.txt');
      await expect(details).toContainText('チャット内ファイル');
      await expect(details).toContainText('保存済み');
      await expect(details.getByText('バージョン',{exact:true})).toHaveCount(0);
      const surface=physicalViewer.locator('.viewer-zoom-scroll');
      // History over an already-open inspector retains that exact layout,
      // not just the default layout after the inspector has been removed.
      await expect.poll(()=>viewer.locator('.workspace-inspector').evaluate(el=>el.getAnimations().length)).toBe(0);
      const withDetails=await geometry(surface);
      const overDetails=await openViewerHistory(viewer);
      await expect(overDetails.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','3');
      expect(await geometry(surface)).toEqual(withDetails);
      await closeViewerHistory(overDetails);
      await expect(details).toBeVisible();
      expect(await geometry(surface)).toEqual(withDetails);
      await viewer.getByRole('button',{name:'ファイル表示に戻る'}).click();
      await expect(viewer.locator('.workspace-inspector')).toHaveCount(0);
      const initial=await geometry(surface);
      const history=await openViewerHistory(viewer);
      await expect(history).toHaveClass(/reasoning-dialog/);
      await expect(history.locator('.reasoning-sheet')).toHaveCount(1);
      const historyTitle=history.getByRole('heading',{name:'バージョン履歴',exact:true});
      await expect(historyTitle).toHaveText('バージョン履歴');
      await expect(historyTitle.locator('svg')).toHaveCount(0);
      await expect(history.getByRole('button',{name:'閉じる',exact:true})).toBeVisible();
      const rows=history.locator('[data-history-revision]');
      await expect(rows).toHaveCount(3);
      await expect(history.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','3');
      await expect(history.locator('[data-current="true"]')).toContainText('現在');
      await expect(history.locator('[data-current="true"] time')).toHaveText(/\d{4}/);
      const timeline=history.locator('[data-d-component="list"][data-d-connector="solid"]');
      await expect(timeline.locator('.dil-list-item-marker')).toHaveCount(3);
      const markerProof=await timeline.locator('[data-history-revision]').first().evaluate(el=>{
        const line=getComputedStyle(el,'::after'),marker=el.querySelector('.dil-list-item-marker')!,dot=getComputedStyle(marker,'::before');
        return {lineWidth:parseFloat(line.inlineSize),lineHeight:parseFloat(line.blockSize),lineColor:line.backgroundColor,
          dotWidth:parseFloat(dot.width),dotHeight:parseFloat(dot.height),dotShadow:dot.boxShadow};
      });
      expect(markerProof.lineWidth).toBeGreaterThan(0);expect(markerProof.lineHeight).toBeGreaterThan(0);
      expect(markerProof.lineColor).not.toBe('rgba(0, 0, 0, 0)');
      expect(markerProof.dotWidth).toBeGreaterThan(0);expect(markerProof.dotHeight).toBeGreaterThan(0);expect(markerProof.dotShadow).not.toBe('none');
      const apiHistory=await page.request.get(app.baseUrl+'/api/files/'+artifact.id+'/history');
      const versions=(await apiHistory.json()).revisions as Array<{revision:number;createdAt:number;actorKind:'user'|'ai'|'system';operationSummary:string|null}>;
      expect(await rows.evaluateAll(items=>items.map(el=>Number(el.getAttribute('data-history-revision'))))).toEqual([3,2,1]);
      const actors={user:'ユーザー',ai:'AI',system:'システム'};
      // The server retains its audit summary, but there is no description field in the history UI.
      expect(versions.some(v=>Boolean(v.operationSummary))).toBe(true);
      for(const version of versions){
        const row=history.locator('[data-history-revision="'+version.revision+'"]');
        await expect(row.locator('time')).toHaveAttribute('datetime',new Date(version.createdAt).toISOString());
        await expect(row.locator('.workspace-history-actor')).toHaveText(actors[version.actorKind]);
        if(version.operationSummary)await expect(row).not.toContainText(version.operationSummary);
      }
      const button=(n:number)=>history.getByRole('button',{name:'バージョン '+n,exact:true});
      await expect(button(3)).toHaveAttribute('aria-pressed','true');
      await expect(history.getByRole('button',{name:'復元',exact:true})).toBeDisabled();
      expect(await geometry(surface)).toEqual(initial);
      await button(1).click({trial:true});
      await button(1).click();
      await expect(button(1)).toHaveAttribute('aria-pressed','true');
      await expect(history.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','3');
      expect(app.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(3);
      await history.getByRole('button',{name:'プレビュー',exact:true}).click();
      await expect(history.locator('.workspace-history-source')).toContainText(original.trim());
      const rowFullyVisible=()=>history.locator('[aria-pressed="true"]').evaluate(el=>{
        const parent=el.closest('.workspace-history-list')!.getBoundingClientRect(),r=el.getBoundingClientRect();
        return Math.max(0,parent.top-r.top,r.bottom-parent.bottom);
      });
      await expect.poll(rowFullyVisible).toBeLessThanOrEqual(2);
      await history.screenshot({path:testInfo.outputPath('timeline-'+theme+'.png')});
      // Same-content restoration must not create a fictitious revision.
      page.once('dialog',d=>void d.accept());
      await history.getByRole('button',{name:'復元',exact:true}).click();
      await expect(history.getByText('現在と同じ内容のため、変更はありません。')).toBeVisible();
      await expect(history.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','3');
      expect(app.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(3);
      await button(2).click();
      const oldDownload=history.getByRole('link',{name:'ダウンロード',exact:true});
      const [download]=await Promise.all([page.waitForEvent('download'),oldDownload.click()]);
      expect(download.suggestedFilename()).toBe('history-notes.txt');
      expect((await readFile((await download.path())!)).toString()).toBe(revised);
      page.once('dialog',d=>void d.dismiss());
      await history.getByRole('button',{name:'復元',exact:true}).click();
      expect(app.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(3);
      page.once('dialog',d=>void d.accept());
      await history.getByRole('button',{name:'復元',exact:true}).click();
      await expect(history.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','4');
      await expect(button(4)).toHaveAttribute('aria-pressed','true');
      await expect(rows).toHaveCount(4);
      expect(app.ctx.db.getArtifact(userId,artifact.id)?.revision).toBe(4);
      for(const [rev,text] of [[1,original],[2,revised],[3,original],[4,revised]] as const){
        const fetched=await page.request.get(app.baseUrl+'/api/files/'+artifact.id+'/revisions/'+rev+'/content');
        expect(fetched.status()).toBe(200);expect(await fetched.text()).toBe(text);
      }
      await page.evaluate(()=>{
        (window as any).__historyRestoreFocus=0;
        document.addEventListener('focusin',event=>{if(event.target instanceof Element && event.target.matches('.workspace-header button[aria-label="バージョン履歴"]'))(window as any).__historyRestoreFocus++;});
      });
      await closeViewerHistory(history);
      await expect(viewer.getByRole('button',{name:'バージョン履歴',exact:true})).not.toBeFocused();
      expect(await page.evaluate(()=>(window as any).__historyRestoreFocus)).toBe(0);
      await expect(viewer.locator('.workspace-source-text')).toHaveText(revised);
      // Simulate the existing retention policy on a synthetic historical
      // snapshot, without removing the metadata or changing current bytes.
      app.ctx.db.db.prepare('UPDATE artifact_revisions SET blob_available=0 WHERE artifact_id=? AND user_id=? AND revision=1').run(artifact.id,userId);
      await openViewerHistory(viewer);
      await button(1).click();
      await expect(history.getByRole('button',{name:'復元',exact:true})).toBeDisabled();
      await expect(history.getByRole('link',{name:'ダウンロード',exact:true})).toHaveCount(0);
      await expect(history.getByText('このバージョンは復元できません。')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(history).toHaveCount(0);
      await expect(viewer).toBeVisible();
      if(theme==='light'){
        for(let revision=4;revision<12;revision++)expect((await edit(revision,'Archive '+(revision+1)+'\n')).status).toBe(200);
        await openViewerHistory(viewer);
        await expect(rows).toHaveCount(12);
        await expect(history.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','12');
        await expect.poll(()=>history.locator('.workspace-history-list').evaluate(el=>el.scrollHeight-el.clientHeight)).toBeGreaterThan(0);
        await button(2).click();
        await history.getByRole('button',{name:'プレビュー',exact:true}).click();
        await expect(history.locator('.workspace-history-source')).toContainText(revised.trim());
        await expect.poll(rowFullyVisible).toBeLessThanOrEqual(2);
        await history.screenshot({path:testInfo.outputPath('timeline-long.png')});
        await closeViewerHistory(history);
      }
      await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
      await expect(viewer).toHaveCount(0);

      // Opening history over a normal or tap-fullscreen image must not
      // change its 100% stage, and independent header actions remain visible.
      // Observe the one actual dialog throughout entrance, including an
      // early activation of its real history control. The ordinary
      // pointer-driven open/close cases below use settled painted geometry.
      await page.evaluate(()=>{
        const frames:Array<{motion:string|null;clientWidth:number;clientHeight:number;paintedWidth:number}>=[];
        const result={activated:false,frames};
        Object.assign(window,{__historyEntrance:result});
        const observe=()=>{
          const dialog=document.querySelector<HTMLDialogElement>('dialog:has(> .artifact-workspace-modal)');
          const card=dialog?.querySelector<HTMLElement>(':scope > .modal-card');
          const button=card?.querySelector<HTMLButtonElement>('.workspace-header button[aria-label="バージョン履歴"]');
          if(!dialog||!card||!button){requestAnimationFrame(observe);return;}
          const motion=dialog.getAttribute('data-viewer-motion');
          frames.push({motion,clientWidth:card.clientWidth,clientHeight:card.clientHeight,paintedWidth:card.getBoundingClientRect().width});
          if(!result.activated&&motion==='settling'){
            result.activated=true;
            button.click();
          }
          if(!result.activated||motion==='settling')requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
      });
      await page.locator('.workspace-file-link').filter({hasText:'history-image.png'}).click();
      const imageViewer=page.getByRole('dialog',{name:'history-image.png',exact:true});
      const early=page.getByRole('dialog',{name:'バージョン履歴',exact:true});
      await expect(early.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','1');
      await expect(physicalViewer).not.toHaveAttribute('data-viewer-motion','settling');
      const entranceTrace=()=>page.evaluate(()=>((window as unknown as {__historyEntrance:{activated:boolean;frames:Array<{motion:string|null;clientWidth:number;clientHeight:number;paintedWidth:number}>}}).__historyEntrance));
      await expect.poll(async()=>(await entranceTrace()).frames.at(-1)?.motion).toBeNull();
      const entrance=await entranceTrace();
      expect(entrance.activated).toBe(true);
      expect(entrance.frames[0].motion).toBe('settling');
      expect(entrance.frames.length).toBeGreaterThan(2);
      const terminal=entrance.frames.at(-1)!;
      expect(terminal.motion).toBeNull();
      for(const [i,frame] of entrance.frames.entries()){
        expect(frame.clientWidth).toBe(terminal.clientWidth);
        expect(frame.clientHeight).toBe(terminal.clientHeight);
        if(i>0)expect(frame.paintedWidth).toBeGreaterThanOrEqual(entrance.frames[i-1].paintedWidth-1);
      }
      await closeViewerHistory(early);
      const img=imageViewer.locator('.workspace-image-preview');
      await expect(img).toBeVisible();
      const dock=imageViewer.locator('.request-dock');
      await expect(dock).toBeVisible();
      const imageSurface=physicalViewer.locator('.viewer-zoom-scroll');
      const waitForSettledImage=async()=>{
        await expect(physicalViewer).not.toHaveAttribute('data-viewer-motion','settling');
        await expect.poll(()=>imageSurface.evaluate(async el=>{
          const card=el.closest('.modal-card')!;
          const measure=()=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height,el.scrollTop,el.scrollLeft];};
          const before=measure();
          await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
          return getComputedStyle(card).transform==='none'&&JSON.stringify(before)===JSON.stringify(measure());
        })).toBe(true);
      };
      for(const hide of [false,true]){
        if(hide){await (testInfo.project.name==='iphone-webkit'?img.tap():img.click());await expect(dock).toBeHidden();}
        await waitForSettledImage();
        const before=await geometry(imageSurface);
        const popup=await openViewerHistory(imageViewer);
        await expect(popup.locator('[data-current="true"]')).toHaveAttribute('data-history-revision','1');
        expect(await geometry(imageSurface)).toEqual(before);
        await closeViewerHistory(popup);
        expect(await geometry(imageSurface)).toEqual(before);
        for(const action of ['バージョン履歴','その他の操作','閉じる'])await expect(imageViewer.locator('.workspace-header').getByRole('button',{name:action,exact:true})).toBeVisible();
        await expect(imageViewer.locator('.workspace-header').getByRole('link',{name:'ダウンロード',exact:true})).toBeVisible();
      }
      await imageViewer.getByRole('button',{name:'閉じる',exact:true}).click();
      await expect(imageViewer).toHaveCount(0);
      await expect(page.getByRole('textbox',{name:'メッセージ',exact:true})).toHaveValue('チャットの下書き');
    }finally{await app.cleanup();}
  });
}
