import {useState,type CSSProperties} from 'react';
import type {ArtifactRecord,AttachmentRef} from '../types';
import {buildArtifactContentUrl} from '../utils/viewerCache';
import {CloseIcon} from './Icons';
import {FileAudio,FileCode,FileDocument,FileImage,FilePresentation,FileSpreadsheet,FileVideo,FileZip} from '@openai/apps-sdk-ui/components/Icon';

const isImageAttachment=(att:AttachmentRef)=>att.previewKind==='image'||att.previewKind==='svg';

function attachmentFileIcon({previewKind,mimeType,filename}:AttachmentRef){
  if(previewKind==='image'||previewKind==='svg')return FileImage;
  if(previewKind==='table')return FileSpreadsheet;
  if(previewKind==='pptx')return FilePresentation;
  if(previewKind==='audio')return FileAudio;
  if(previewKind==='video')return FileVideo;
  if(/(?:zip|compressed|archive)/i.test(mimeType)||/\.(zip|7z|rar|tar|gz)$/i.test(filename))return FileZip;
  if(previewKind==='html'||previewKind==='diff'||previewKind==='code'&&!/\.(txt|md)$/i.test(filename))return FileCode;
  return FileDocument;
}

function FileTile({attachment}:{attachment:AttachmentRef}){
  const Icon=attachmentFileIcon(attachment);
  return <span className="attachment-file-label" title={attachment.filename}>
    <Icon width={20} height={20} aria-hidden="true" focusable="false"/><span className="attachment-file-name">{attachment.filename}</span>
  </span>;
}
function Thumbnail({src,attachment}:{src:string;attachment:AttachmentRef}){
  const [failed,setFailed]=useState(false);
  return failed?<FileTile attachment={attachment}/>:
    <img src={src} alt={attachment.filename} loading="lazy" decoding="async" draggable={false} onError={()=>setFailed(true)}/>;
}
function AttachmentContent({attachment,artifact}:{attachment:AttachmentRef;artifact?:ArtifactRecord}){
  if(!isImageAttachment(attachment))return <FileTile attachment={attachment}/>;
  const src=artifact?buildArtifactContentUrl(artifact):`/api/files/${encodeURIComponent(attachment.artifactId)}/content`;
  return <Thumbnail key={src} src={src} attachment={attachment}/>;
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
