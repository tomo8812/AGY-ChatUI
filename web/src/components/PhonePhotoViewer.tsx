import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon, DownloadIcon, FileIcon } from './Icons';
import { ModalDialog } from './ModalDialog';
import { UnifiedViewerZoomShell } from './UnifiedViewerZoomShell';

export function isPhonePhotoSurface() {
  const { layoutMode, deviceClass } = document.documentElement.dataset;
  return layoutMode === 'mobile' && deviceClass === 'mobile-touch';
}

export default function PhonePhotoViewer({ src, name, onClose, onWorkspace }: {
  src: string;
  name: string;
  onClose: () => void;
  onWorkspace: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const tap = useRef<{ id: number; x: number; y: number; time: number } | null>(null);
  const [showControls, setShowControls] = useState(true);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (!isPhonePhotoSurface()) { onClose(); return; }
    close.current?.focus({ preventScroll: true });
    const observer = new MutationObserver(() => { if (!isPhonePhotoSurface()) onClose(); });
    observer.observe(document.documentElement, { attributes:true, attributeFilter:['data-layout-mode','data-device-class'] });
    return () => observer.disconnect();
  }, [onClose]);

  useLayoutEffect(() => { if (failed) close.current?.focus({ preventScroll: true }); }, [failed]);

  const photoSurface = (event: PointerEvent<HTMLDivElement>) =>
    event.target instanceof Element ? event.target.closest(".viewer-zoom-scroll") : null;
  const toggleControls = () => {
    if (showControls) toggle.current?.focus({ preventScroll: true });
    setShowControls(!showControls);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    tap.current = !failed && photoSurface(event) && event.isPrimary && event.button === 0
      ? { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp }
      : null;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = tap.current;
    if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) tap.current = null;
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = tap.current;
    tap.current = null;
    if (!start || start.id !== event.pointerId || event.timeStamp - start.time > 350 ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8 ||
        !photoSurface(event) || photoSurface(event)?.getAttribute('data-zoom-interacting') === 'true') return;
    toggleControls();
  };

  return createPortal(<ModalDialog label="画像の全画面プレビュー" size="phone-photo-viewer" onClose={onClose}>
    <div className="phone-photo-frame" data-controls-visible={showControls || failed}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerCancel={() => { tap.current = null; }}>
    <header className="phone-photo-head">
      <button type="button" ref={close} className="phone-photo-control" aria-label="画像を閉じる" onClick={onClose}>
        <CloseIcon size={21} />
      </button>
      <h3 title={name}>{name}</h3>
      {!failed && <>
        <a className="phone-photo-control" aria-label="アップロード時の画像を保存"
          href={src + '?download=1'} download={name}><DownloadIcon size={21} /></a>
        <button type="button" ref={toggle} className="phone-photo-control phone-photo-toggle"
          aria-label={showControls ? '画像の操作を隠す' : '画像の操作を表示'} onClick={toggleControls}
          title={showControls ? '画像の操作を隠す' : '画像の操作を表示'}>
          <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="currentColor">
            <circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/>
          </svg>
        </button>
      </>}
    </header>
    {failed ? <p className="phone-photo-error" role="status">アップロード時の画像を表示できませんでした。</p> :
      <UnifiedViewerZoomShell resetKey={src} fillViewportHeight fitLabel="画面に合わせる" dragPanMode="direct" ownsMessageGestures>
        <div className="phone-photo-stage">
          <img src={src} alt={name} draggable={false} onError={() => setFailed(true)} />
        </div>
      </UnifiedViewerZoomShell>}
    <footer>
      <span>アップロード時の画像</span>
      <button type="button" className="phone-photo-workspace" onClick={onWorkspace}>
        <FileIcon size={16}/> ワークスペースで開く
      </button>
    </footer>
    </div>
  </ModalDialog>, document.body);
}
