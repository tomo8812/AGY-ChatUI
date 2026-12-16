import { lazy, Suspense, useCallback, useState } from 'react';
import type { AttachmentRef } from '../types';
import { channelApiPath } from '../utils/channel';
import { CloseIcon, FileIcon } from './Icons';

const PREVIEW_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
const PhonePhotoViewer = lazy(() => import('./PhonePhotoViewer'));

// New uploads receive their own attachment artifact (revision 1). Never
// sync the mutable workspace path just to paint a thumbnail in history.
function useUploadThumbnail(attachment: AttachmentRef) {
  const [failed, setFailed] = useState(false);
  if (failed || attachment.previewKind !== 'image' || !attachment.relPath?.startsWith('attachments/') ||
    !PREVIEW_MIME.has(attachment.mimeType) || !(attachment.sizeBytes > 0 && attachment.sizeBytes <= MAX_PREVIEW_BYTES)) {
    return null;
  }
  return {
    src: channelApiPath(`/api/files/${encodeURIComponent(attachment.artifactId)}/revisions/1/content`),
    onError: () => setFailed(true),
  };
}

export function SentAttachment({ attachment, onOpen }: { attachment: AttachmentRef; onOpen: (file: AttachmentRef) => void }) {
  const thumbnail = useUploadThumbnail(attachment);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const show = (event: React.MouseEvent<HTMLButtonElement>) => {
    const { layoutMode, deviceClass } = document.documentElement.dataset;
    if (!thumbnail || layoutMode !== 'mobile' || deviceClass !== 'mobile-touch') {
      onOpen(attachment);
      return;
    }
    // WebKit touch activation does not always focus a button; a native dialog
    // can only restore the original opener if it was actually focused.
    event.currentTarget.focus({ preventScroll: true });
    setOpen(true);
  };
  return <>
    <button type="button" className="att-chip" onClick={show}
      title={thumbnail ? attachment.filename + '（アップロード時の画像）' : attachment.filename}>
      {thumbnail
        ? <img {...thumbnail} alt={attachment.filename} loading="lazy" decoding="async" draggable={false} />
        : <><FileIcon size={14} /><span>{attachment.filename}</span></>}
    </button>
    {open && thumbnail && <Suspense fallback={<span className="chat-stream-announcement" role="status">画像を表示しています。</span>}>
      <PhonePhotoViewer src={thumbnail.src} name={attachment.filename} onClose={close}
        onWorkspace={() => { close(); onOpen(attachment); }} />
    </Suspense>}
  </>;
}

function DraftAttachment({ attachment, onRemove }: { attachment: AttachmentRef; onRemove: () => void }) {
  const thumbnail = useUploadThumbnail(attachment);
  return (
    <div className="att-chip staged-item" data-draft-attachment-kind={thumbnail ? 'photo' : 'file'}>
      {thumbnail ? <img className="draft-attachment-thumbnail"
        {...thumbnail} alt="" loading="lazy" decoding="async" draggable={false} /> : <FileIcon size={16} />}
      <span className="draft-attachment-name" title={attachment.filename}>{attachment.filename}</span>
      <button type="button" className="icon-btn-sm draft-attachment-remove" onClick={onRemove}
        aria-label={`${attachment.filename} を添付から除外`}>
        <span className="draft-attachment-remove-disc" aria-hidden="true"><CloseIcon size={12} /></span>
      </button>
    </div>
  );
}

export function DraftAttachmentTray({ attachments, onRemove }: {
  attachments: AttachmentRef[];
  onRemove: (id: string) => void;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="att-chip-row staged" role="group" aria-label="送信前の添付ファイル">
      {attachments.map(attachment => <DraftAttachment key={attachment.artifactId}
        attachment={attachment} onRemove={() => onRemove(attachment.artifactId)} />)}
    </div>
  );
}
