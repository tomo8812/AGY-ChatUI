import {expect,test} from 'vitest';
import {splitMarkdownWithDeclarativeUi as split} from '../../shared/rich-declarative-parser';

test('incomplete closing tags never appear in the visible text',()=>{
  for(const suffix of ['', '<','</','</ba','</badge>','</badge></row>']){
    const [part]=split('<row><badge>情報'+suffix,{isStreaming:true});
    expect(part).toMatchObject({kind:'component',text:'root = Row([Badge("情報")])'});
  }
});
