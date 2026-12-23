import {isAgyRasterMime} from '../../utils/rasterMime';
import {createContext} from 'react';
import type {ArtifactRecord} from '../../types';
import {buildArtifactContentUrl} from '../../utils/viewerCache';

type ImageRecord={resource:string;name:string};
export type ImageLookup=((resource:string)=>string|undefined)&{search?:(query:string)=>ImageRecord[]};
export const OpenUiImageResolver=createContext<ImageLookup|undefined>(undefined);
const normalized=(s:string)=>s.normalize('NFKC').toLowerCase();

/** Match only documented AGY content URLs for current-chat image records.
 * Never fetch, probe paths, or derive authority from the URL in the answer. */
export function nativeImageResolver(artifacts:readonly ArtifactRecord[],userId:string,chatId:string){
  const authorized=new Map<string,string>();
  const entries:ImageRecord[]=[];
  for(const artifact of artifacts){
    if(artifact.userId!==userId||artifact.chatId!==chatId||artifact.previewKind!=='image'||!isAgyRasterMime(artifact.mimeType))continue;
    const canonical=buildArtifactContentUrl(artifact);
    entries.push({resource:canonical,name:artifact.filename});
    authorized.set(canonical,canonical);
    authorized.set(canonical.split('?')[0]!,canonical);
  }
  return Object.assign((resource:string)=>authorized.get(resource),{search:(query:string)=>{
    const words=normalized(query).trim().split(/\s+/).filter(Boolean);
    return words.length?entries.filter(entry=>words.every(word=>normalized(entry.name).includes(word))):[];
  }});
}

/** A host-resolved AGY resource may use only the same-origin content endpoint
 * or an already resolved blob. Neither the Web nor the Swift-derived mobile
 * presentation may turn a model-supplied URL into an outbound request. */
export function resolvedPhotoURL(source: string | undefined): string | undefined {
  if (!source) return undefined;
  try {
    const url = new URL(source, location.origin);
    return url.origin === location.origin && (url.protocol === 'blob:' ||
      (source.startsWith('/api/files/') && /^\/api\/files\/[^/]+\/content$/.test(url.pathname) && !url.hash))
      ? source : undefined;
  } catch { return undefined; }
}
