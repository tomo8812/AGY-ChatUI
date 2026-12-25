import {useCallback,useEffect,useRef,useState} from 'react';
import {copyTextToClipboard} from '../utils/clipboard';

/** One clipboard feedback lifecycle for Markdown, code and answer controls. */
export function useClipboardFeedback<T extends string>(){
  const [copied,setCopied]=useState<T|null>(null);
  const [copyFailed,setCopyFailed]=useState(false);
  const attemptRef=useRef(0);
  const timer=useRef<number|undefined>(undefined);
  useEffect(()=>()=>{attemptRef.current++;window.clearTimeout(timer.current)},[]);
  const copy=useCallback(async(text:string,action:T,onCopy?:(text:string)=>void)=>{
    const attempt=++attemptRef.current;
    window.clearTimeout(timer.current);setCopied(null);setCopyFailed(false);
    const ok=await copyTextToClipboard(text);
    if(attempt!==attemptRef.current)return;
    if(!ok){setCopyFailed(true);return}
    onCopy?.(text);setCopied(action);
    timer.current=window.setTimeout(()=>setCopied(null),1600);
  },[]);
  return {copied,copy,copyFailed};
}
