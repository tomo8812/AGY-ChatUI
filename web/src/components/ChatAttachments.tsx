import {useState,type CSSProperties} from 'react';
import type {ArtifactRecord,AttachmentRef} from '../types';
import {buildArtifactContentUrl} from '../utils/viewerCache';
import {CloseIcon,FileIcon} from './Icons';

const isImageAttachment=(att:AttachmentRef)=>att.previewKind==='image'||att.previewKind==='svg';

function FileTile({name}:{name:string}){
  return <span className="attachment-file-label" title={name}>
    <FileIcon size={20}/><span className="attachment-file-name">{name}</span>
  </span>;
}
function Thumbnail({src,name}:{src:string;name:string}){
  const [failed,setFailed]=useState(false);
  return failed?<FileTile name={name}/>:
    <img src={src} alt={name} loading="lazy" decoding="async" draggable={false} onError={()=>setFailed(true)}/>;
}
function AttachmentContent({attachment,artifact}:{attachment:AttachmentRef;artifact?:ArtifactRecord}){
  if(!isImageAttachment(attachment))return <FileTile name={attachment.filename}/>;
  const src=artifact?buildArtifactContentUrl(artifact):`/api/files/${encodeURIComponent(attachment.artifactId)}/content`;
  return <Thumbnail key={src} src={src} name={attachment.filename}/>;
}

type AttachmentGridProps={
  attachments:AttachmentRef[];
  artifacts?:ArtifactRecord[];
} & (
  {mode:'sent';onOpen:(att:AttachmentRef)=>void;onRemove?:never} |
  {mode:'draft';onRemove:(att:AttachmentRef)=>void;onOpen?:never}
);

/** The same ordered grid and tile content serve the pending and sent prompt.
 * Only the interaction differs: sent files open; pending files can be removed.
 * Non-image tiles never request a preview or file-content URL. */
export function AttachmentGrid({attachments,artifacts=[],mode,onOpen,onRemove}:AttachmentGridProps){
  if(!attachments.length)return null;
  const columns=attachments.length===1?1:attachments.length===2||attachments.length===4?2:3;
  const draft=mode==='draft';
  return <div className={`attachment-grid attachment-grid--${mode}`} data-columns={columns} role="group"
    aria-label={draft?'送信前の添付ファイル':'添付ファイル'} style={{'--attachment-columns':columns} as CSSProperties}>
    {attachments.map(att=>{
      const kind=isImageAttachment(att)?'image':'file';
      const content=<AttachmentContent attachment={att} artifact={artifacts.find(a=>a.id===att.artifactId)}/>;
      return draft?
        <div key={att.artifactId} className="attachment-tile" data-attachment-kind={kind} aria-label={att.filename}>
          {content}<button type="button" className="attachment-remove" aria-label={`${att.filename} を添付から除外`}
            onClick={()=>onRemove?.(att)}><CloseIcon size={14}/></button>
        </div>:
        <button key={att.artifactId} className="attachment-tile" data-attachment-kind={kind} type="button"
          aria-label={att.filename} title={att.filename} onClick={()=>onOpen?.(att)}>{content}</button>;
    })}
  </div>;
}
