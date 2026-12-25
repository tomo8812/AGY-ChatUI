import {props} from './component-props.js';

const catalog = new Map(Object.keys(props).map(name => [name.toLowerCase(), name]));
const inline = new Set(['Badge','Label','Icon','Bold','Italic','Underline','Strikethrough','Link']);
const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",'#x27':"'"};
const decode = text => text.replace(/&(amp|lt|gt|quot|apos|#x27);/g, (_,key)=>entities[key]);
const rawBody = new Set(['Code','CodeBlock','HtmlView','WritingBlock','Markdown','Math']);
const special = new Set(['define','ref','slot']);
const nameAt = /<(\/?)([a-zA-Z][\w-]*)/y;
const attrAt = /\s+(:?[\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/y;
const endAt = /\s*(\/?)>/y;
const invalid = () => { throw new SyntaxError('Invalid component'); };
const normalize = s => s.replaceAll('-','').toLowerCase();

export function hasComponent(text) {
  for (const [,name] of text.matchAll(/<([a-zA-Z][\w-]*)(?=[\s/>])/g))
    if (catalog.has(normalize(name))) return true;
  return false;
}

function literal(key, value) {
  if (!['text','label','title','code','tex','html','placeholder','description','url','src','alt','name','points','video','query','viewBox','d','icon','unit'].includes(key)
      && /^(?:true$|false$|null$|-?\d+(?:\.\d+)?$|\[|\{)/.test(value)) {
    try { return JSON.stringify(JSON.parse(value)); } catch {}
  }
  return JSON.stringify(value);
}

// State and actions use the existing bounded expression evaluator. No additional
// statements or component constructors can enter through a binding.
function binding(value) {
  if (!value || /[\r\n]/.test(value)) invalid();
  const tokens = value.replace(/"(?:\\.|[^"\\])*"/g,'');
  if (/[";\r\n]|\/\/|\/\*|(?<![!<>=])=(?!=)|\b(?!Action\b)[A-Z]\w*\s*\(/.test(tokens.replace(/@(?:Set|ToAssistant)\(/g,'('))) invalid();
  return value;
}

const bodyKeys = {Button:'label',WritingBlock:'value',List:'items',Map:'markers',Table:'sections',
  ListItem:'title',HtmlView:'html',Code:'code',CodeBlock:'code',Math:'tex'};
const runs = new Set(['Bold','Italic','Underline','Strikethrough','Blockquote','TableCell','PopoverContent','PopoverTrigger']);
const array = values => '['+values.join(',')+']';

function compile(node, definitions) {
  const {name,attributes,children} = node;
  const values = new Map();
  const keys = props[name].split(' ');
  for (const [attr,value] of attributes) {
    if (attr === 'define') continue;
    const dynamic = attr.startsWith(':');
    const key = keys.find(k=>normalize(k)===normalize(dynamic?attr.slice(1):attr));
    if (!key || values.has(key)) invalid();
    values.set(key,dynamic ? binding(value) : literal(key,value));
  }
  const parts = [];
  for (const child of children) {
    if (typeof child === 'string') {
      if (!rawBody.has(name) && !child.trim() && (child.includes('\n') || !['Text','Bold','Italic','Underline','Strikethrough'].includes(name))) continue;
      const text = JSON.stringify(decode(child));
      if (keys[0]==='children' && !runs.has(name)) {
        if (child.trim()) parts.push('Text('+text+')');
      } else parts.push(text);
    } else if (child.name==='slot') {
      const key = child.attributes.get('name');
      if (!keys.includes(key)) invalid();
      const items = child.children.filter(c=>typeof c!=='string').map(c=>compile(c,definitions));
      values.set(key,name==='Popover'?items[0]:array(items));
    } else if (child.name==='ref') {
      parts.push(binding(child.attributes.get('value')));
    } else {
      const def = child.name==='define';
      const id = child.attributes.get(def?'name':'define');
      const value = def ? binding(child.attributes.get('value')) : compile(child,definitions);
      if (def || id) {
        if (!id || !/^\$?[a-zA-Z_]\w*$/.test(id) || id==='root' || definitions.has(id)) invalid();
        definitions.set(id,value);
      } else parts.push(value);
    }
  }
  const key = name==='ListItem' && children.some(c=>typeof c!=='string') ? 'children' : bodyKeys[name] ?? (keys.includes('text')?'text':'children');
  if (parts.length) {
    if (!keys.includes(key) || values.has(key)) invalid();
    const many = ['items','markers','sections'].includes(key) || key==='children' && !runs.has(name);
    values.set(key,many || parts.length>1 ? array(parts) : parts[0]);
  }
  if (name==='Table' && values.has('sections')) {
    if (!values.has('columns')) values.set('columns','[]');
    if (!values.has('rows')) values.set('rows','[]');
  }
  const args = keys.map(k=>values.get(k)??'null');
  while (args.at(-1)==='null') args.pop();
  return name+'('+args.join(',')+')';
}

// At EOF keep completed siblings in open layout containers. An unfinished
// leaf (including raw code) must never become Markdown or a widget.
const layouts = new Set(['Col','Row','Card','Box','Grid','GridItem','Flow','FlowItem','Carousel','CarouselItem','Form','List']);
function retainCompletedChildren(stack) {
  for (let i=stack.length-1;i>=0;i--) {
    const node=stack[i];
    if (layouts.has(node.name) && node.children.some(child=>
      typeof child!=='string' && child.name!=='define' && !child.attributes.has('define')
    )) break;
    if (!i) return false;
    stack[i-1].children.pop();
  }
  return true;
}

// Called only at Markdown positions outside escapes, fences and code spans.
export function readComponent(source,start,streaming=false) {
  if (source[start]!=='<') return;
  const stack = [];
  let pos=start, root, count=0;
  function result() {
    if (!root) return {end:source.length};
    const defs = new Map();
    const program = compile(root,defs);
    return {end:pos,inline:inline.has(root.name)||(root.name==='Math'&&[...root.attributes].some(([key,value])=>normalize(key)==='inline'&&value==='true')),text:['root = '+program,...Array.from(defs,([k,v])=>k+' = '+v)].join('\n')+(defs.size?'\n':'')};
  }
  function partial() {
    pos=source.length;
    if (!streaming && !retainCompletedChildren(stack)) return {end:pos};
    return result();
  }
  try {
    while (pos<source.length) {
      if (stack.length>32 || ++count>8192 || pos-start>200000) invalid();
      const parent=stack.at(-1);
      if (parent && rawBody.has(parent.name)) {
        const close = parent.closeBody.exec(source.slice(pos));
        if (!close) {
          parent.children.push(source.slice(pos).replace(/<\/?(?:[a-z][\w-]*)?$/i,''));
          return partial();
        }
        parent.children.push(source.slice(pos,pos+close.index));
        pos+=close.index+close[0].length;
        stack.pop();
        if (!stack.length) return result();
        continue;
      }
      if (source[pos]!=='<') {
        const end=source.indexOf('<',pos);
        parent.children.push(source.slice(pos,end<0?source.length:end));
        pos=end<0?source.length:end;
        continue;
      }
      nameAt.lastIndex=pos;
      const match=nameAt.exec(source);
      const token=normalize(match?.[2]??'');
      if (parent && nameAt.lastIndex===source.length &&
          [...special].some(k=>k.startsWith(token))) return partial();
      const name=catalog.get(token) ?? (parent && special.has(token)?token:null);
      if (!name) {
        if ((parent || streaming) && pos===source.length-2 && source.endsWith('</')) return partial();
        if ((parent || streaming || token) && pos+(match?.[0].length??1)===source.length &&
            [...catalog.keys()].some(k=>k.startsWith(token))) return partial();
        if (!parent) return;
        const next=source.indexOf('<',pos+1);
        parent.children.push(source.slice(pos,next<0?source.length:next));
        pos=next<0?source.length:next;
        continue;
      }
      pos=nameAt.lastIndex;
      const attributes=new Map();
      while (true) {
        attrAt.lastIndex=pos;
        const attr=attrAt.exec(source);
        if (!attr) break;
        if (attributes.has(attr[1])) invalid();
        attributes.set(attr[1],decode(attr[2]??attr[3]??'true'));
        pos=attrAt.lastIndex;
      }
      endAt.lastIndex=pos;
      const end=endAt.exec(source);
      if (!end) {
        const tail=source.slice(pos);
        if (!tail.includes('>') || /^\s*=\s*(?:"[^"]*|'[^']*)$/.test(tail)) return partial();
        invalid();
      }
      pos=endAt.lastIndex;
      if (match[1]) {
        if (!parent || parent.name!==name || attributes.size || end[1]) invalid();
        stack.pop();
      } else {
        const node={name,attributes,children:[]};
        if (rawBody.has(name)) node.closeBody = new RegExp('</'+match[2]+'\\s*>', 'i');
        if (parent) parent.children.push(node);
        else root=node;
        if (!end[1]) stack.push(node);
      }
      if (!stack.length) return result();
    }
    return partial();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    if (pos===source.length && stack.length) return {end:pos};
  }
}

// Keep paragraph, list and emphasis boundaries intact across inline components.
export function groupInline(parts) {
  const blocks=[];
  for (const part of parts) {
    if (!part.inline && part.kind!=='markdown') {blocks.push(part);continue;}
    if (blocks.at(-1)?.kind!=='markdown') blocks.push({kind:'markdown',text:'',widgets:[]});
    const md=blocks.at(-1);
    md.text+=part.inline ? '\uE000'+(md.widgets.push(part)-1)+'\uE001' : part.text;
  }
  return blocks;
}

export function inlinePlugin() {
  function visit(node) {
    if (!node.children) return;
    node.children=node.children.flatMap(child=>{
      if (child.type!=='text') {visit(child);return [child];}
      return child.value.split(/\uE000(\d+)\uE001/g).map((value,i)=>i%2
        ? {type:'component',data:{hName:'answer-widget',hProperties:{index:value}}}
        : {type:'text',value});
    });
  }
  return visit;
}
