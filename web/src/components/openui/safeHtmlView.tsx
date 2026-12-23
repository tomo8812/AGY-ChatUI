// parse5 builds a data tree, not a live DOM: parsing an HTML image/iframe does
// not start fetching it. Recreate only supported semantic HTML with React.
import {parseFragment,type DefaultTreeAdapterTypes as T} from 'parse5';
import {createElement,Fragment,useId,useMemo,type ReactNode} from 'react';
import {useIsStreaming} from '@openuidev/react-lang';
import {RICH_LIMITS} from '../shared-ui/RichExprEvaluator';
import {HostImage} from './mediaViews';
import {HostFigure,HostNote} from './mobile/hostParts';
import {useIntelligentUiMobile} from './mobile/IntelligentUiMobile';
import {BlockTitle, Link, Table, TableHead, TableBody, TableRow, TableCell} from 'konsta/react';
const semantic=new Set('div section article header footer main aside p h1 h2 h3 h4 h5 h6 span b i em strong small sub sup s u kbd samp blockquote pre code ul ol li dl dt dd table caption tbody thead tfoot tr td th details summary hr br figure figcaption mark time abbr label fieldset legend progress meter'.split(' '));
const discard=new Set('script style link meta base title noscript head object embed iframe audio video source picture canvas svg math template'.split(' '));
const voids=new Set(['br','hr']);
const shortText=(value:string|undefined)=>value?.slice(0,512);
function color(value:string){return /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,24}|rgba?\([\d%, .]+\)|hsla?\([\d%, .]+\))$/i.test(value);}
function localStyle(value:string){
  const style:Record<string,string>={};
  for(const part of value.split(';')){
    const i=part.indexOf(':');if(i<1)continue;
    const k=part.slice(0,i).trim().toLowerCase(),v=part.slice(i+1).trim();
    if((k==='color'||k==='background-color')&&color(v))style[k==='color'?'color':'backgroundColor']=v;
    if(k==='text-align'&&/^(left|center|right|start|end|justify)$/.test(v))style.textAlign=v;
    if(k==='font-weight'&&/^(normal|bold|[1-9]00)$/.test(v))style.fontWeight=v;
    if(k==='font-style'&&/^(normal|italic)$/.test(v))style.fontStyle=v;
    if(k==='text-decoration'&&/^(none|underline|line-through)$/.test(v))style.textDecoration=v;
  }
  return style;
}
function safePreview(html:string, instance:string,mobile:boolean){
  // Scope labels and radio groups to this isolated local preview; never forward
  // author-supplied DOM ids, form targets, field names or submission attributes.
  const ids=new Map<string,string>();
  const scoped=(id:string)=>{let value=ids.get(id);if(!value){value=instance+'-field-'+ids.size;ids.set(id,value);}return value;};
  let formIndex=0;
  type Selection={values:string[];multiple:boolean};
  const tree=parseFragment(html);let count=0,trimmed=false,active=false;
  function visit(node:T.ChildNode,key:number,depth:number,form=0,selection?:Selection):ReactNode{
    if(++count>RICH_LIMITS.maxExpandedNodes||depth>RICH_LIMITS.maxTreeDepth){trimmed=true;return null;}
    if(node.nodeName==='#text'&&'value' in node)return node.value;
    if(!('tagName' in node))return null;
    const tag=node.tagName;
    if(discard.has(tag)||node.namespaceURI!=='http://www.w3.org/1999/xhtml'){active=true;return null;}
    const attr=(name:string)=>node.attrs.find(a=>a.name===name)?.value;
    const props:Record<string,unknown>={key};
    if(attr('id'))props.id=scoped('id:'+attr('id'));
    if(attr('aria-label'))props['aria-label']=shortText(attr('aria-label'));
    if(tag==='label'&&attr('for'))props.htmlFor=scoped('id:'+attr('for'));
    if(['input','textarea','select','optgroup','option','fieldset'].includes(tag))props.disabled=attr('disabled')!==undefined;
    if(['input','textarea','select'].includes(tag))props.required=attr('required')!==undefined;
    if(tag==='input'||tag==='textarea'){
      props.readOnly=attr('readonly')!==undefined;
      props.placeholder=shortText(attr('placeholder'));
      for(const [name,prop] of [['minlength','minLength'],['maxlength','maxLength']] as const){
        const v=attr(name);if(v!==undefined&&/^\d{1,9}$/.test(v))props[prop]=Number(v);
      }
    }
    if(attr('title'))props.title=shortText(attr('title'));
    if(attr('style'))props.style=localStyle(attr('style')!);
    if(tag==='img')return <HostImage key={key} resource={attr('src')} alt={attr('alt')}/>;
    if(tag==='input'){
      const type=attr('type')??'text';
      if(!['checkbox','radio','date','time','range','number','text','color','email','search'].includes(type))return null;
      if(['checkbox','radio'].includes(type)){
        props.defaultChecked=attr('checked')!==undefined;
        if(type==='radio'&&attr('name'))props.name=scoped('radio:'+form+':'+attr('name'));
      }
      else props.defaultValue=attr('value');
      if(['date','time','range','number'].includes(type))
        for(const a of ['min','max','step'])if(attr(a)!==undefined)props[a]=shortText(attr(a));
      return createElement('input',{...props,type});
    }
    const kids:ReactNode[]=[];
    if(tag==='form')form=++formIndex;
    if(tag==='select')selection={values:[],multiple:attr('multiple')!==undefined};
    for(const child of node.childNodes){
      if(count>=RICH_LIMITS.maxExpandedNodes){trimmed=true;break;}
      kids.push(visit(child,kids.length,depth+1,form,selection));
    }
    if(tag==='form')return createElement('div',{...props,role:'group'},kids);
    if(tag==='select'&&selection){
      if(selection.values.length)props.defaultValue=selection.multiple?selection.values:selection.values.at(-1);
      if(attr('size')&&/^\d{1,2}$/.test(attr('size')!))props.size=Number(attr('size'));
      return createElement('select',{...props,multiple:selection.multiple},kids);
    }
    if(tag==='optgroup')return createElement('optgroup',{...props,label:shortText(attr('label'))},kids);
    if(tag==='option'){
      const text=kids.filter(x=>typeof x==='string').join('');
      const value=attr('value')??text.trim().replace(/\s+/g,' ');
      if(selection&&attr('selected')!==undefined)selection.values.push(value);
      return createElement('option',{...props,value},text);
    }
    if(tag==='textarea'&&attr('rows')&&/^\d{1,2}$/.test(attr('rows')!))props.rows=Number(attr('rows'));
    if(tag==='textarea')return createElement('textarea',{...props,defaultValue:node.childNodes.filter((n):n is T.TextNode=>n.nodeName==='#text').map(n=>n.value).join('')});
    if(tag==='a'){
      try{const url=new URL(attr('href')??'');if(['https:','http:'].includes(url.protocol)&&!url.username&&!url.password)
        return mobile?createElement(Link,{...props,href:url.href,rel:'noopener noreferrer'},kids):createElement('a',{...props,href:url.href,rel:'noopener noreferrer'},kids);}catch{/* not a navigable address */}
      return createElement('span',props,kids);
    }
    if(tag==='details'&&attr('open')!==undefined)props.open=true;
    if(tag==='td'||tag==='th')for(const [name,prop] of [['colspan','colSpan'],['rowspan','rowSpan']] as const){
      const n=Number(attr(name));if(Number.isInteger(n)&&n>0)props[prop]=Math.min(100,n);
    }
    if(tag==='meter'||tag==='progress')for(const n of ['value','min','max']){const v=attr(n);if(v!==undefined&&Number.isFinite(Number(v)))props[n]=Number(v);}
    // Only substitute components with equivalent native element/semantics.
    // Raw HTML fields retain their scoped IDs and grouping: these are an
    // embedded HTML document, not OpenUI Input/Select definitions.
    if(mobile){
      if(/^h[1-6]$/.test(tag))return createElement(BlockTitle,{...props,component:tag},kids);
      if(tag==='table')return createElement(Table,props,kids);
      if(tag==='thead')return createElement(TableHead,props,kids);
      if(tag==='tbody')return createElement(TableBody,props,kids);
      if(tag==='tr')return createElement(TableRow,props,kids);
      if(tag==='td'||tag==='th')return createElement(TableCell,{...props,header:tag==='th'},kids);
    }
    if(!semantic.has(tag))return createElement(Fragment,{key},kids);
    return voids.has(tag)?createElement(tag,props):createElement(tag,props,kids);
  }
  const children:ReactNode[]=[];
  for(const node of tree.childNodes){if(count>=RICH_LIMITS.maxExpandedNodes){trimmed=true;break;}children.push(visit(node,children.length,0));}
  return {children,trimmed,active};
}
export function SafeHtmlView({html,title,height}:{html:unknown;title:unknown;height:unknown}){
  const pending=useIsStreaming();
  const instance=useId(),mobile=useIntelligentUiMobile();
  const preview=useMemo(()=>!pending&&typeof html==='string'?safePreview(html,instance,mobile):null,[pending,html,instance,mobile]);
  return <HostFigure name="HtmlView" className="agy-openui-html" title={typeof title==='string'&&title||'HTML'}>
    {preview?<><div className="agy-openui-html-content" style={{maxHeight:typeof height==='number'&&height>0?Math.min(height,1600):undefined}}>{preview.children}</div>
      {preview.active&&<HostNote>スクリプトや外部埋め込みは実行していません。</HostNote>}
      {preview.trimmed&&<HostNote>構造が大きいため一部を省略しました。</HostNote>}</>:<HostNote>HTML を受信中…</HostNote>}</HostFigure>;
}
