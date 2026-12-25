import {expect,type Locator} from '@playwright/test';

export async function closeSettings(settings:Locator){
  const nav=settings.locator('[data-screen-navigation]');
  for(let depth=0;depth<4;depth++){
    await expect(nav).toHaveCount(1);
    const kind=await nav.getAttribute('data-screen-navigation');
    await nav.click();
    if(kind==='close'){
      await expect(settings).toHaveCount(0);
      return;
    }
  }
  throw Error('Settings navigation did not return to its root');
}
