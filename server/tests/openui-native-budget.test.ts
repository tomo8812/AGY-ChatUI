import { describe, expect, it } from 'vitest';
import { nativeProgramBudget as admit } from '../../web/src/components/openui/nativeProgramBudget';
describe('admission of native programs before rendering',()=>{
  const counter=[
    'root = Col([heading, action, tabs])',
    '$count = 0',
    '$view = "一覧"',
    'heading = Text("回数: " + $count)',
    'action = Button("増やす", Action([@Set($count, $count + 1)]))',
    'tabs = SegmentedControl($view, ["一覧", "推移"])',
  ].join('\n');
  it('admits fixed graphics and finite scalar state',()=>{
    expect(admit(counter)).toEqual({ok:true});
    expect(admit('root = Col([Chart("bar", [{label:"A", score:12},{label:"B", score:18}], "label", ["score"]), Table(["名称","数"], [["A",12]])])')).toEqual({ok:true});
  });
  it('streams partial text and requires closed strings on completion',()=>{
    const prefix='root = Col([a,b])\na = Text("天気")\n';
    const original=prefix+'b = Text("気温';
    expect(admit(original,true)).toEqual({ok:true});
    expect(admit(original).ok).toBe(false);
    expect(admit(prefix+'b = Text("気温")')).toEqual({ok:true});
  });
  it('does not use incomplete or multiply defined state or circular references',()=>{
    for(const p of ['root = Col([missing])','root = Col([a])\na = Col([root])','root = Text("A")\nroot = Text("B")','root = Text($count)'])expect(admit(p).ok).toBe(false);
  });
  it('rejects unevaluated collection-producing forms regardless of inputs',()=>{
    for(const p of ['root = Text(@Range(1, 50000))','root = Col(@Each(["A","B"], Text("A")))','root = Text(@UnregisteredAggregation([], "year", "month"))'])expect(admit(p).ok).toBe(false);
  });
  it('checks depth and total instance charges of reference DAGs',()=>{
    let p='leaf = Text("A")';for(let i=0;i<13;i++){const x=i?'node'+(i-1):'leaf';p+='\nnode'+i+' = Col(['+x+','+x+'])';}
    expect(admit('root = Col([node12])\n'+p).ok).toBe(false);
    expect(admit('root = '+'Col(['.repeat(33)+'Text("A")'+'])'.repeat(33)).ok).toBe(false);
  });
  it('does not allow mutable string growth or unknown writers',()=>{
    expect(admit('root = Button("記録", Action([@Set($name, $name + "!")]))\n$name = "A"').ok).toBe(false);
    expect(admit('root = Input($name)\n$name = "A"').ok).toBe(true);
    expect(admit('root = SegmentedControl($n, ["A","B"])\n$n = 1').ok).toBe(false);
  });
  it('charges bounded iteration for nesting and does not allow dynamic state collections',()=>{
    expect(admit('root = Col(@Each(["red","blue"], "color", Text(color)))').ok).toBe(true);
    expect(admit('root = Col(@Each([], "item", Text(item)))').ok).toBe(false);
    expect(admit('root = Col(@Each($items, "item", Text(item)))\n$items = ["red","blue"]').ok).toBe(true);
  });
  it('admits finite form types, before-action length limits and explicit effects',()=>{
    expect(admit('root = Form([Input($name), Button("送信", @ToAssistant("依頼", {name:$name}))])\n$name = ""').ok).toBe(true);
    expect(admit('root = Button("送信", Action([@ToAssistant("A"), @ToAssistant("B")]))').ok).toBe(false);
    expect(admit('root = Button("移動", @OpenUrl("'+'a'.repeat(2050)+'"))').ok).toBe(false);
  });
  it('charges fixed record members and bounded re-expansion',()=>{
    expect(admit('root = Col(@Each(rows, "r", Text(r.label)))\nrows = [{label:"a"},{label:"b"}]').ok).toBe(true);
    expect(admit('root = Col(@Each(@Range(0, 3), "d", Text(@Format(d))))').ok).toBe(true);
    expect(admit('root = Text(@Range(0,$n))\n$n = 4').ok).toBe(true);
    expect(admit('root = Button("コピー", @CopyToClipboard("メモ"))').ok).toBe(true);
  });
  it('uses the pinned numeric field contract for a null initial value only with guarded writes',()=>{
    const src='root = Col([Input($price, "価格", "number"), Text(@Format($price))])\n$price = null';
    expect(admit(src).ok).toBe(false);
    for(const snapshot of [{},{'$price':null},{'$price':0},{'$price':4.75}])expect(admit(src,false,{snapshot}).ok).toBe(true);
    expect(admit(src,false,{snapshot:{'$price':'4'}}).ok).toBe(false);
    expect(admit(src.replace('"number"','"text"'),false,{snapshot:{}}).ok).toBe(false);
  });
  it('passes bounded strings to the semantic HTML / consent-gated video views',()=>{
    expect(admit('root = Col([Text("説明"), HtmlView("<p>例</p>")])').ok).toBe(true);
    expect(admit('root = YouTube(@Format(1))').ok).toBe(true);
    expect(admit('root = YouTube(@Range(0,3))').ok).toBe(false);
    expect(admit('root = HtmlView("<p>" + "hello</p>", 120, "preview")').ok).toBe(true);
    expect(admit('root = HtmlView("hello", "not numeric")').ok).toBe(false);
  });
  it('admits basic finite text, punctuation and literal delimiters inside user labels',()=>{
    expect(admit('root = Card([Text("https://example.test/path/#ref"), Text("[例] {説明} (本文)")])')).toEqual({ok:true});
  });
  it('checks the same comment-delimited statements as the pinned renderer without rewriting the source',()=>{
    const base='// title: Official example ( " #\n# note: braces ]\nroot = Col([Text("https://example.test/#ref"), label]) // trailing )\nlabel = Text("ok") # actual comment\n';
    expect(admit(base)).toEqual({ok:true});
    expect(admit(base+'other = Te',true)).toEqual({ok:true,source:base});
    expect(admit('root = Col([\n // title: ) ]\n Text("ok")])')).toEqual({ok:true});
    expect(admit('// root = Col([Text("ignored")])').ok).toBe(false);
    expect(admit(base+'other = UnknownWidget()').ok).toBe(false);
    expect(admit(base+'```openui\nroot = Text("different")\n```').ok).toBe(false);
  });
  it('does not start a second syntax or silently normalize an unrelated format',()=>{
    for(const p of ['root = Mutation("unbound")','root = Text("one")\nnot a statement','plain example'])expect(admit(p).ok).toBe(false);
  });
});
