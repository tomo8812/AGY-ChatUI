import {Block,BlockTitle,BlockFooter} from 'konsta/react';
import type {ReactNode} from 'react';
import {useIntelligentUiMobile} from './IntelligentUiMobile';

type FigureProps={name:string;title:ReactNode;className:string;children:ReactNode;'aria-label'?:string;'data-map-engine'?:string};
export function HostFigure({name,title,children,...attrs}:FigureProps){
  const mobile=useIntelligentUiMobile();
  if(mobile)return <Block component="figure" data-pwa-view={name} {...attrs}>
    <BlockTitle component="figcaption">{title}</BlockTitle>{children}</Block>;
  return <figure {...attrs}><figcaption>{title}</figcaption>{children}</figure>;
}
export function HostNote({children}:{children:ReactNode}){
  return useIntelligentUiMobile()?<BlockFooter component="small">{children}</BlockFooter>:<small>{children}</small>;
}
