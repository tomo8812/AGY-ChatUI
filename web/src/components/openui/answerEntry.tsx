import React, {Suspense} from 'react';
import type {NativeOpenUiAnswer as Answer} from './NativeOpenUiAnswer';

export interface NativeAnswerHost {
  scope:string;
  send:(text:string)=>Promise<void>;
  resolveImage:(resource:string)=>string|undefined;
}

// Keep the parser, generic component bundle and its styles off ordinary Markdown.
const LazyAnswer=React.lazy(async()=>({default:(await import('./NativeOpenUiAnswer')).NativeOpenUiAnswer}));
export const NativeOpenUiAnswer=React.memo(function NativeOpenUiAnswer(props:React.ComponentProps<typeof Answer>){
  return <Suspense fallback={<span role="status">UI を読み込み中…</span>}><LazyAnswer {...props}/></Suspense>;
});
