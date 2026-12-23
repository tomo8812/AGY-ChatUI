import {expect,test} from 'vitest';
import {splitMarkdownWithDeclarativeUi as split} from '../../shared/rich-declarative-parser';

test('only directly embedded tags create components',()=>{
  expect(split('前<badge>成功</badge>後').map(s=>s.kind)).toEqual(['markdown','component','markdown']);
  for(const text of ['root = Col([])','```openui\n<badge>例</badge>\n```','`<badge>例</badge>`']){
    expect(split(text)).toEqual([{kind:'markdown',text}]);
  }
});
