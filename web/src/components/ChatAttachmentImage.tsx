import {useState,type CSSProperties} from 'react';
import type {ArtifactRecord,AttachmentRef} from '../types';
import {buildArtifactContentUrl} from '../utils/viewerCache';
import {FileIcon} from './Icons';

export const isImageAttachment=(att:AttachmentRef)=>att.previewKind==='image'||att.previewKind==='svg';

export function AttachmentImage({attachment,artifact}:{attachment:AttachmentRef;artifact?:ArtifactRecord}){
  const src=artifact?buildArtifactContentUrl(artifact):`/api/files/${encodeURIComponent(attachment.artifactId)}/content`;
  return <Thumbnail key={src} src={src} name={attachment.filename}/>;
}
function Thumbnail({src,name}:{src:string;name:string}){
  const [failed,setFailed]=useState(false);
  return failed?<span className="attachment-image-fallback"><FileIcon size={20}/><span>{name}</span></span>:
    <img src={src} alt={name} loading="lazy" decoding="async" draggable={false} onError={()=>setFailed(true)}/>;
}

export function SentImageAttachments({attachments,artifacts,onOpen}:{attachments:AttachmentRef[];artifacts:ArtifactRecord[];onOpen:(att:AttachmentRef)=>void}){
  if(!attachments.length)return null;
  const columns=attachments.length===1?1:attachments.length===2||attachments.length===4?2:3;
  return <div className="user-message-images" data-columns={columns} role="group" aria-label="添付画像"
    style={{'--attachment-columns':columns} as CSSProperties}>
    {attachments.map(att=><button key={att.artifactId} className="user-message-image" type="button"
      aria-label={att.filename} onClick={()=>onOpen(att)}>
      <AttachmentImage attachment={att} artifact={artifacts.find(a=>a.id===att.artifactId)}/>
    </button>)}
  </div>;
}
