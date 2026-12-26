import {describe,expect,it} from 'vitest';
import {fromMarkdown} from 'mdast-util-from-markdown';
import {markdownAttentionExtension} from '../../shared/markdown-attention.js';
import {groupInline,readComponent} from '../../shared/component-tags.js';
import {splitMarkdownWithDeclarativeUi} from '../../shared/rich-declarative-parser.js';

const parse=(source:string)=>fromMarkdown(source,{extensions:[markdownAttentionExtension]});
describe('shared Markdown attention syntax',()=>{
  it.each([
    ['値は**「重要」**です。','「重要」'],
    ['値は**(x)**です。','(x)'],
    ['結論は**重要。**でした。','重要。'],
    ['Value**(important)**here','(important)'],
  ])('honors an explicit adjacent strong run in %s',(source,expected)=>{
    expect(fromMarkdown(source).children[0]).not.toMatchObject({type:'paragraph',children:expect.arrayContaining([expect.objectContaining({type:'strong'})])});
    expect(parse(source).children[0]).toMatchObject({type:'paragraph',children:expect.arrayContaining([expect.objectContaining({type:'strong',children:[expect.objectContaining({type:'text',value:expected})]})])});
  });
  it.each([
    '**ordinary** and *emphasis*', '***nested***', 'abc_def_ghi',
    '\\*\\*literal\\*\\*', '`値は**「重要」**です。`', '```text\n値は**「重要」**です。\n```',
    '[label](https://example.test/a**b)', '<span title="値は**「重要」**です。">literal</span>',
    'not** spaced **bold', '**bold `code`**', '5 * 2 = 10', 'a**b**c',
  ])('retains the base CommonMark tree outside the explicit boundary: %s',source=>{
    expect(parse(source)).toEqual(fromMarkdown(source));
  });
});

describe('Math component placement',()=>{
  it.each(['<math inline="true">x^2</math>','<math inline>x^2</math>','<Math INLINE="true">x^2</Math>'])('keeps %s as a single inline widget',source=>{
    expect(readComponent(source,0)).toMatchObject({inline:true,text:'root = Math("x^2",true)'});
    const parts=groupInline(splitMarkdownWithDeclarativeUi(`前 ${source} 後`));
    expect(parts).toEqual([{kind:'markdown',text:'前 \uE0000\uE001 後',widgets:[expect.objectContaining({kind:'component',inline:true})]}]);
  });
  it.each(['<math>x^2</math>','<math inline="false">x^2</math>'])('preserves standalone math block %s',source=>{
    expect(readComponent(source,0)).toMatchObject({inline:false});
    expect(groupInline(splitMarkdownWithDeclarativeUi(`前\n\n${source}\n\n後`)).map(block=>block.kind)).toEqual(['markdown','component','markdown']);
  });
});
