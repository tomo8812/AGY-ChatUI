import {expect,type Locator,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';

/** The actual Save panel on iOS/PWA shares a File with the OS; only the OS
 * boundary is mocked. Verify the content and navigation at the same entry
 * point as the desktop's real attachment download. */
export async function installTestFileShare(page:Page){
  await page.evaluate(()=>{
    const win=window as any;
    win.__agySharedFile=null;win.__agyShareFailure=null;win.__agyShareSupported=true;
    Object.defineProperty(navigator,'canShare',{configurable:true,value:(data:ShareData)=>win.__agyShareSupported&&data.files?.length===1});
    Object.defineProperty(navigator,'share',{configurable:true,value:async(data:ShareData)=>{
      if(win.__agyShareFailure)throw new DOMException('Simulated OS result',win.__agyShareFailure);
      const file=data.files?.[0];if(!file)throw Error('Expected a File');
      const bytes=Array.from(new Uint8Array(await file.arrayBuffer()));
      win.__agySharedFile={name:file.name,type:file.type,bytes};
    }});
  });
}

export async function downloadArtifact(page:Page,link:Locator,name:string):Promise<Buffer>{
  const apple=await page.evaluate(()=>/iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1));
  if(!apple){
    const [file]=await Promise.all([page.waitForEvent('download'),link.click()]);
    expect(file.suggestedFilename()).toBe(name);
    return readFile((await file.path())!);
  }
  const url=page.url();
  await installTestFileShare(page);
  await link.click();
  const panel=page.locator('dialog.agy-file-save');await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading',{name,exact:true})).toBeVisible();
  await panel.getByRole('button',{name:'共有・保存',exact:true}).click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(url);
  const file=await page.evaluate(()=>(window as any).__agySharedFile as {name:string,type:string,bytes:number[]});
  expect(file.name).toBe(name);
  return Buffer.from(file.bytes);
}
