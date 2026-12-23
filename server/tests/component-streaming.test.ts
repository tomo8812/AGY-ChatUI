import {expect,test} from 'vitest';
import {splitMarkdownWithDeclarativeUi as split} from '../../shared/rich-declarative-parser';

test('incomplete closing tags never appear in the visible text',()=>{
  for(const suffix of ['', '<','</','</ba','</badge>','</badge></row>']){
    const [part]=split('<row><badge>情報'+suffix,{isStreaming:true});
    expect(part).toMatchObject({kind:'component',text:'root = Row([Badge("情報")])'});
  }
});

test('hyphenated raw-body tags preserve HTML and resume Markdown at their closing tag', () => {
  const input = '<html-view title="工程表"><h2>工程表</h2></HTML-VIEW>\n\n説明';
  const parts = split(input);
  expect(parts[0]).toMatchObject({ kind: 'component', text: 'root = HtmlView("<h2>工程表</h2>",null,"工程表")' });
  expect(parts[1]).toMatchObject({ kind: 'markdown', text: expect.stringContaining('説明') });
  const [partial] = split('<html-view><h2>工程表</h2></html-v', { isStreaming: true });
  expect(partial).toMatchObject({ kind: 'component', text: 'root = HtmlView("<h2>工程表</h2>")' });
});
