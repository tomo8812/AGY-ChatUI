import {attention} from 'micromark-core-commonmark';
import type {Code, Construct, Extension, Token, Tokenizer} from 'micromark-util-types';

function character(code:Code):string {
  return typeof code==='number'&&code>=0?String.fromCodePoint(code):'';
}
const word=(code:Code)=>/[\p{L}\p{N}]/u.test(character(code));
const punctuation=(code:Code)=>/^[\p{P}\p{S}]$/u.test(character(code))&&code!==42&&code!==95&&code!==126;

/** CommonMark's attention parser and resolver remain authoritative. A model's
 * explicit strong marker should also work next to punctuation in languages
 * without spaces between words: 値は**「重要」**です, or 値は**(x)**です.
 * Extend only runs containing at least two asterisks, never underscores,
 * single emphasis, whitespace edges, code spans, escaped delimiters or HTML. */
const tokenizeStrong:Tokenizer=function(effects,ok,nok){
  const previous=this.previous;
  let sequence:Token|undefined;
  return attention.tokenize.call(this,{
    ...effects,
    exit(type){
      const token=effects.exit(type);
      if(type==='attentionSequence')sequence=token;
      return token;
    },
  },code=>{
    if(sequence&&sequence.end.offset-sequence.start.offset>=2){
      if(word(previous)&&punctuation(code))sequence._open=true;
      if(punctuation(previous)&&word(code))sequence._close=true;
    }
    return ok(code);
  },nok);
};
const strongAttention:Construct={...attention,tokenize:tokenizeStrong};
export const markdownAttentionExtension:Extension={text:{42:strongAttention}};

/** Attach the same syntax extension to the normal React Markdown processor. */
export function remarkMarkdownAttention(this:{data:()=>object}){
  const data=this.data() as {micromarkExtensions?:Extension[]};
  (data.micromarkExtensions??=[]).push(markdownAttentionExtension);
}
