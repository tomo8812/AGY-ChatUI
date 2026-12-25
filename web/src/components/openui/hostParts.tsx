
import type {ReactNode} from 'react';

type FigureProps={name:string;title:ReactNode;className:string;children:ReactNode;'aria-label'?:string;'data-map-engine'?:string};
export function HostFigure({name:_name,title,children,...attrs}:FigureProps){

  return <figure {...attrs}><figcaption>{title}</figcaption>{children}</figure>;
}
export function HostNote({children}:{children:ReactNode}){
  return <small>{children}</small>;
}
