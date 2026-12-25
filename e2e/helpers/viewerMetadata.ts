import {expect,type Locator} from '@playwright/test';

export async function openViewerHistory(workspace:Locator){
  const trigger=workspace.getByRole('button',{name:'バージョン履歴',exact:true});
  await trigger.click();
  const sheet=workspace.page().getByRole('dialog',{name:'バージョン履歴',exact:true});
  await expect(sheet).toBeVisible();
  return sheet;
}
export async function closeViewerHistory(sheet:Locator){
  await sheet.getByRole('button',{name:'履歴を閉じる',exact:true}).click();
  await expect(sheet).toHaveCount(0);
}
export async function assertCurrentViewerRevision(workspace:Locator,revision:number){
  const sheet=await openViewerHistory(workspace);
  await expect(sheet.locator('[data-current="true"]')).toHaveAttribute('data-history-revision',String(revision));
  await expect(sheet.locator('[data-current="true"]')).toContainText('現在');
  await closeViewerHistory(sheet);
}
export async function assertViewerDetail(workspace:Locator,label:string,value:string|null){
  await workspace.getByRole('button',{name:'その他の操作',exact:true}).click();
  await workspace.getByRole('button',{name:'ファイル詳細',exact:true}).click();
  const details=workspace.locator('.workspace-inspector dl');
  await expect(details).toBeVisible();
  const term=details.getByText(label,{exact:true});
  if(value===null)await expect(term).toHaveCount(0);
  else await expect(term.locator('xpath=following-sibling::dd[1]')).toHaveText(value);
  await workspace.getByRole('button',{name:'パネルを閉じる',exact:true}).click();
  await expect(workspace.locator('.workspace-inspector')).toHaveCount(0);
}
