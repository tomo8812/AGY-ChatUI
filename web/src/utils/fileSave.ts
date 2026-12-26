import { showAppModal } from './showAppModal';
import { isAppleMobileBrowser } from './appleMobileBrowser';
import { isAgyRasterMime } from './rasterMime';
// Preserve the current document on touch devices: Safari can send an attachment
// navigation to a system preview instead of returning to the installed PWA.
type Original = { name: string; mime?: string; file?: File; url?: URL };
const sharing = new WeakSet<Document>();
const openPanels = new WeakMap<Document, HTMLDialogElement>();
// This is an explicit second user gesture on the already-validated attachment
// endpoint. It must not reopen the save panel or navigate the app's document.
const nativeDownloadLinks = new WeakSet<HTMLAnchorElement>();
function isTrustedAttachment(doc: Document, url: URL) {
  return url.origin === doc.location.origin && !url.username && !url.password &&
    /^\/api\/(?:files\/[^/]+\/(?:revisions\/\d+\/)?content|projects\/[^/]+\/files\/[^/]+\/content)$/.test(url.pathname);
}
function canShareFile(file: File) {
  try { return typeof navigator.share === 'function' && navigator.canShare?.({files:[file]}) === true; }
  catch { return false; }
}
function abort(error: unknown) {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}

// Never mount file contents as a document, iframe, or HTML (including SVG).
function panel(doc: Document, trigger: HTMLElement, original: Original, ready?: File) {
  openPanels.get(doc)?.close();
  const dialog = doc.createElement('dialog');
  const controller = new AbortController();
  let objectUrl: string | undefined;
  let closed = false;
  const title = doc.createElement('h2'), status = doc.createElement('p');
  const share = doc.createElement('button'), close = doc.createElement('button');
  const nativeDownload = doc.createElement('a');
  nativeDownload.className = 'btn btn-secondary'; nativeDownload.textContent = '別画面でダウンロード';
  nativeDownload.hidden = true; nativeDownload.style.display = 'none';
  nativeDownload.target = '_blank'; nativeDownload.rel = 'noopener noreferrer'; nativeDownload.download = original.name;
  nativeDownloadLinks.add(nativeDownload);
  nativeDownload.onclick = event => {
    if (!trigger.isConnected || !dialog.open) { event.preventDefault(); if (dialog.open) dialog.close(); }
  };
  const img = doc.createElement('img'), controls = doc.createElement('div');
  const image = /^image\//i.test(original.mime ?? '');
  const item = image ? '画像' : 'ファイル';
  dialog.className = 'agy-file-save';
  dialog.setAttribute('aria-label', item + 'を保存');
  Object.assign(dialog.style, {margin:'auto', width:'min(92vw, 28rem)', maxHeight:'84dvh', overflow:'auto', padding:'1rem', border:'1px solid var(--border)', borderRadius:'1rem', color:'var(--text-primary)', background:'var(--bg-surface)'});
  title.tabIndex = -1; title.dataset.dialogSurface = '';
  title.textContent = original.name; title.style.overflowWrap = 'anywhere'; title.style.fontSize = '1rem';
  status.setAttribute('role','status'); status.textContent = item + 'を準備中…';
  img.alt = original.name; img.hidden = true;
  Object.assign(img.style, {maxWidth:'100%', maxHeight:'50dvh', objectFit:'contain', WebkitTouchCallout:'default', userSelect:'auto'});
  share.type = close.type = 'button'; share.className = 'btn btn-primary'; close.className = 'btn btn-secondary';
  share.textContent = '共有・保存'; share.hidden = true; share.style.display = 'none'; close.textContent = '閉じる';
  controls.style.cssText = 'display:flex;gap:.5rem;justify-content:space-between;flex-wrap:wrap';
  controls.append(close, share, nativeDownload); dialog.append(title, img, status, controls);
  const finish = () => {
    if (closed) return;
    closed = true; controller.abort();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (openPanels.get(doc) === dialog) openPanels.delete(doc);
    dialog.remove();
  };
  dialog.addEventListener('close', finish, {once:true});
  close.onclick = () => dialog.close();
  (doc.fullscreenElement ?? doc.body).append(dialog);
  openPanels.set(doc, dialog); showAppModal(dialog);
  const offerNativeDownload = () => {
    if (!original.url || !isTrustedAttachment(doc, original.url) || original.url.searchParams.get('download') !== '1') return false;
    // Same protected URL (including pinned revision, download=1 and query).
    // The server serves these bytes as a nosniff octet-stream attachment.
    nativeDownload.href = original.url.href;
    nativeDownload.hidden = false; nativeDownload.style.display = '';
    return true;
  };
  const render = (file: File) => {
    if (closed || !dialog.open) return;
    if (!trigger.isConnected) { dialog.close(); return; }
    // Keep the app's existing passive raster-preview list. HEIF, SVG and
    // other image files may still be saved through the native file share.
    const preview = isAgyRasterMime(file.type);
    if (preview) {
      objectUrl = URL.createObjectURL(file);
      img.onerror = () => {
        if (closed || !dialog.open) return;
        img.hidden = true;
        status.textContent = canShareFile(file) ? 'この画像はプレビューできません。共有から保存してください。' : 'この端末ではこの形式をプレビュー・共有できません。';
        if (!canShareFile(file) && offerNativeDownload()) status.textContent += ' 別画面でダウンロードできます。';
      };
      img.src = objectUrl; img.hidden = false;
    }
    status.textContent = preview ? '画像を長押しして保存できます。' : 'この端末では共有メニューを利用できません。';
    if (!canShareFile(file)) {
      if (offerNativeDownload()) status.textContent += ' 別画面でダウンロードできます。';
      return;
    }
    status.textContent = image ? '共有メニューから画像またはファイルに保存できます。' : '共有メニューからファイルに保存できます。';
    share.hidden = false; share.style.display = '';
    share.onclick = async () => {
      if (!trigger.isConnected) { dialog.close(); return; }
      share.disabled = true;
      try { await navigator.share({files:[file]}); if (dialog.open) dialog.close(); }
      catch (error) {
        if (abort(error)) { if (dialog.open) dialog.close(); }
        else {
          status.textContent = !img.hidden ? '共有できませんでした。画像を長押しして保存してください。' : '共有できませんでした。';
          status.textContent += offerNativeDownload() ? ' 別画面でダウンロードできます。' : ' 閉じてからもう一度お試しください。';
        }
      } finally { share.disabled = false; }
    };
  };
  if (ready) { render(ready); return; }
  // Keep the exact protected URL, revision and query. The download endpoint
  // intentionally sends octet-stream; only the record identifies its MIME.
  void (async () => {
    try {
      const response = await fetch(original.url!, {credentials:'same-origin', redirect:'error', signal:controller.signal});
      const type = response.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase();
      const attachment = /^attachment(?:;|$)/i.test(response.headers.get('content-disposition') ?? '');
      if (response.status !== 200 || !attachment ||
          !(type === original.mime || type === 'application/octet-stream')) throw Error('FILE_FETCH');
      const blob = await response.blob();
      if (closed || !dialog.open) return;
      render(new File([blob], original.name, {type:original.mime || 'application/octet-stream'}));
    } catch { if (!closed && dialog.open) status.textContent = item + 'を取得できませんでした。閉じてからもう一度お試しください。'; }
  })();
}

// All original AGY files use the same non-navigating save flow on Apple
// touch devices. Desktop keeps its ordinary native attachment download.
export function saveTouchFile(doc: Document, trigger: HTMLElement, original: Original) {
  if (!isAppleMobileBrowser()) return false;
  if (original.file && canShareFile(original.file)) {
    if (sharing.has(doc)) return true;
    sharing.add(doc);
    const file = original.file;
    try {
      // Synchronous invocation while this explicit click has user activation.
      void navigator.share({files:[file]}).catch(error => {
        if (!abort(error) && trigger.isConnected) panel(doc,trigger,original,file);
      }).finally(() => sharing.delete(doc));
    } catch(error) { sharing.delete(doc); if (!abort(error)) panel(doc,trigger,original,file); }
  } else panel(doc,trigger,original, original.file);
  return true;
}

export function installFileDownload(doc: Document = document) {
  doc.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[download]') : null;
    if (!link?.href || !link.download || nativeDownloadLinks.has(link)) return;
    const url = new URL(link.href);
    if (!isTrustedAttachment(doc, url)) return;
    // Fallback viewers may only know a filename. Request an actual attachment
    // from the trusted endpoint even then; preserve all revision parameters.
    url.searchParams.set('download','1');
    const mime = link.dataset.agyDownloadMime?.split(';',1)[0]?.trim().toLowerCase();
    if (saveTouchFile(doc, link, {url, name:link.download, mime})) event.preventDefault();
  });
}
