import React,{useCallback,useEffect,useMemo,useState} from 'react';
import hljs from 'highlight.js';
import {codeHighlightCache,fastTextHash} from '../utils/viewerCache';
import {useClipboardFeedback} from '../hooks/useClipboardFeedback';
import {CheckIcon,CopyIcon,WrapTextIcon} from './Icons';
import {ShellButton} from './mobile/MobileShell';

interface CodeBlockProps extends Omit<React.HTMLAttributes<HTMLDivElement>,'onCopy'|'children'>{
  language:string;
  code:string;
  streaming?:boolean;
  copyable?:boolean;
  wrap?:boolean;
  showLineNumbers?:boolean;
  preserveTrailingNewline?:boolean;
  onCopy?:(code:string)=>void;
}

/** Both fenced Markdown and declarative code use this single code surface.
 * The only header label is the language; supplied titles are not rendered. */
export const CodeBlock=React.memo(function CodeBlock({
  language,code,streaming=false,copyable=true,wrap=false,showLineNumbers=false,
  preserveTrailingNewline=false,onCopy,className='',title:_title,...rest
}:CodeBlockProps){
  const [wrapped,setWrapped]=useState(wrap);
  const {copied,copy,copyFailed}=useClipboardFeedback<'code'>();
  const normalized=useMemo(()=>preserveTrailingNewline?code:code.replace(/\n$/,''),[code,preserveTrailingNewline]);
  const highlightedHtml=useMemo(()=>{
    if(showLineNumbers)return '';
    const langKey=(language||'auto').toLowerCase();
    const cacheKey=`block:${langKey}:${fastTextHash(normalized)}`;
    const cached=codeHighlightCache.get(cacheKey);
    if(cached)return cached.html;
    try{
      if(language&&hljs.getLanguage(language)&&normalized.length<100_000){
        const res=hljs.highlight(normalized,{language});
        if(!streaming)codeHighlightCache.set(cacheKey,{html:res.value,language});
        return res.value;
      }
      if(!streaming&&normalized.length<25_000){
        const res=hljs.highlightAuto(normalized);
        codeHighlightCache.set(cacheKey,{html:res.value,language:res.language??'auto'});
        return res.value;
      }
    }catch{/* Plain text fallback. */}
    return '';
  },[language,normalized,streaming,showLineNumbers]);
  useEffect(()=>setWrapped(wrap),[wrap]);
  const handleCopy=useCallback(()=>copy(normalized,'code',onCopy),[normalized,onCopy,copy]);
  return <div {...rest} className={`rich-block code-card ${className}`.trim()}
    data-language={language||undefined} data-wrap={wrapped?'':undefined}>
    <div className="code-card-head">
      <span className="code-card-language">{(language&&hljs.getLanguage(language)?.name)||'text'}</span>
      <div className="code-card-actions" role="group" aria-label="コードの操作">
        <ShellButton type="button" className="code-tool" aria-label="折り返し" aria-pressed={wrapped}
          title={wrapped?'折り返しを解除':'折り返し'} onClick={()=>setWrapped(v=>!v)}><WrapTextIcon size={18}/></ShellButton>
        {copyable&&<ShellButton type="button" className="code-tool" aria-label={copied?'コピー済':'コピー'}
          title={copied?'コピー済':'コピー'} onClick={handleCopy}>{copied?<CheckIcon size={18}/>:<CopyIcon size={18}/>}</ShellButton>}
      </div>
    </div>
    {copyFailed&&<div role="alert" className="muted-xs">クリップボードにコピーできませんでした。ブラウザの許可を確認するか、画面の本文を選択してコピーしてください。</div>}
    <pre className={`code-pre hljs ${wrapped?'wrapped':''}`}>
      {showLineNumbers?<code>{normalized.split('\n').map((line,index)=><span className="chat-code-line" key={index}>
        <span aria-hidden="true" className="chat-code-line-no">{index+1}</span><span className="chat-code-line-text">{line||' '}</span>
      </span>)}</code>:highlightedHtml?<code dangerouslySetInnerHTML={{__html:highlightedHtml}}/>:<code>{normalized}</code>}
    </pre>
  </div>
});
