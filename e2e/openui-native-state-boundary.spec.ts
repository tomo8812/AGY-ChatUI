import { expect,test } from '@playwright/test';
test('native store accepts a bounded list edit and declines an over-budget view before committing',async({page})=>{
  const source=[
    'root = Col([Text("件数: " + @Count($items)), Col(@Each(@Range(0,$rows), "i", Text(i + ""))), Button("項目を追加", @Set($items,@Append($items,"B"))), Button("上限を確認", @Set($rows,10001))])',
    '$items = ["A"]',
    '$rows = 2',
  ].join('\n');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fixture => { window.__openUiRendererFixture = fixture; }, source);
  await page.goto('http://127.0.0.1:4174/?kind=openui-renderer');
  const view=page.locator('[data-native-openui]');
  await expect(view.getByText('件数: 1',{exact:true})).toBeVisible();
  await view.getByRole('button',{name:'項目を追加'}).click();await expect(view.getByText('件数: 2',{exact:true})).toBeVisible();
  await view.getByRole('button',{name:'上限を確認'}).click();await expect(view.getByText('この操作は UI の処理量上限を超えるため、状態を変更しませんでした。')).toBeVisible();
  await expect(view.getByRole('button',{name:'項目を追加'})).toHaveCount(0);
  await page.reload();await expect(view.getByText('件数: 1',{exact:true})).toBeVisible();
  expect(errors).toEqual([]);
});
