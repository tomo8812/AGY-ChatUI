import './artifact-library.css';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../api/client';
import { channelApiPath } from '../utils/channel';
import type { ArtifactLibraryKind, ArtifactLibraryScope } from '../../../shared/artifact-library';
import type { ArtifactRecord } from '../types';
import { CatalogSearch } from './CatalogSearch';
import { CloseIcon, FileIcon } from './Icons';
import { ModalDialog } from './ModalDialog';

type Page = Awaited<ReturnType<typeof api.listArtifactLibrary>>;
type Scope = ArtifactLibraryScope;
type Kind = ArtifactLibraryKind;
const libraryStamp = (kind: Kind, scope: Scope, search: string) => JSON.stringify([kind, scope, search]);
const when = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
const scopeChoices: { id: Scope; label: string }[] = [
  { id: 'all', label: 'すべて' }, { id: 'chat', label: 'チャット' }, { id: 'project', label: 'プロジェクト' },
];

function LibraryImage({ id, revision, scrollPane }: {
  id: string; revision?: number; scrollPane: RefObject<HTMLDivElement | null>;
}) {
  const tile = useRef<HTMLSpanElement | null>(null);
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!revision || unavailable || !tile.current || !scrollPane.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true); // Leave built-in img[loading=lazy] as the fallback.
      return;
    }
    const io = new IntersectionObserver(([entry]) => {
      setNear(entry.isIntersecting);
      if (!entry.isIntersecting) setReady(false);
    }, { root: scrollPane.current, rootMargin: '20px 0px' });
    io.observe(tile.current);
    return () => io.disconnect();
  }, [revision, unavailable, scrollPane]);
  return <span className="artifact-library-image" aria-hidden="true">
    <span ref={tile} className="artifact-library-image-placeholder"><FileIcon size={24}/></span>
    {revision && near && !unavailable ? (
      <img alt="" decoding="async" loading="lazy" draggable={false} data-loaded={ready || undefined}
        src={channelApiPath('/api/files/' + encodeURIComponent(id) + '/library-image/' + revision)}
        onLoad={() => setReady(true)} onError={() => { setReady(false); setUnavailable(true); }} />
    ) : null}
  </span>;
}

export function ArtifactLibraryDialog({ ownerId, onClose, onOpen }: {
  ownerId: string; onClose: () => void; onOpen: (artifact: ArtifactRecord) => void;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [kind, setKind] = useState<Kind>('all');
  const [rows, setRows] = useState<Page['files']>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openName, setOpenName] = useState('');
  const request = useRef<AbortController | null>(null);
  const selected = useRef<object | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const search = query.trim();
  const excessiveSearch = search.length > 256 || new TextEncoder().encode(search).byteLength > 256;
  const searchStamp = libraryStamp(kind, scope, search);
  const [loadedStamp, setLoadedStamp] = useState<string | null>(null);
  const visible = loadedStamp === searchStamp ? rows : [];
  const currentView = useRef(searchStamp);
  currentView.current = searchStamp;

  const load = async (opts: { kind: Kind; scope: Scope; search: string; cursor?: string }) => {
    const key = libraryStamp(opts.kind, opts.scope, opts.search);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    try {
      const result = await api.listArtifactLibrary(opts, controller.signal);
      if (controller.signal.aborted || request.current !== controller || key !== currentView.current) return;
      setRows(previous => opts.cursor ? [...previous, ...result.files.filter(file =>
        !previous.some(previousFile => previousFile.id === file.id))] : result.files);
      setNext(result.nextCursor);
      setLoadedStamp(key);
    } catch {
      if (!controller.signal.aborted && request.current === controller && key === currentView.current) setError('成果物の一覧を読み込めませんでした。');
    } finally {
      if (!controller.signal.aborted && request.current === controller) setLoading(false);
    }
  };
  useEffect(() => {
    selected.current = null;
    setOpenName('');
    if (excessiveSearch) {
      setLoading(false);
      setError('');
      return;
    }
    setLoading(true);
    setError('');
    const timeout = window.setTimeout(() => { void load({ search, scope, kind }); }, search ? 140 : 0);
    return () => {
      window.clearTimeout(timeout);
      request.current?.abort();
    };
  }, [scope, kind, search, excessiveSearch]);

  useEffect(() => () => {
    request.current?.abort();
    selected.current = null;
  }, []);
  const openFile = async (file: Page['files'][number]) => {
    if (selected.current || !content.current?.closest('dialog[open]')) return;
    const token = {};
    selected.current = token;
    setOpenName(file.filename);
    setError('');
    try {
      const { artifact } = await api.getArtifact(file.id);
      if (selected.current !== token || !content.current?.closest('dialog[open]')) return;
      if (artifact.id !== file.id || artifact.userId !== ownerId) throw Error('Artifact identity changed');
      onOpen(artifact);
    } catch {
      if (selected.current === token) setError('この成果物を開けませんでした。削除されていないか確認してください。');
    } finally {
      if (selected.current === token) {
        selected.current = null;
        setOpenName('');
      }
    }
  };

  return <ModalDialog label="成果物ライブラリ" size="modal-lg" onClose={onClose}>
    <div className="modal-head">
      <h3>成果物ライブラリ</h3>
      <button type="button" className="icon-btn" aria-label="閉じる" onClick={onClose}><CloseIcon size={18}/></button>
    </div>
    <div ref={content} className="modal-body artifact-library">
      <p className="muted-sm">チャットやプロジェクトに保存された成果物を開けます。</p>
      <CatalogSearch label="成果物を名前で検索" value={query} onChange={setQuery} />
      <div role="group" aria-label="成果物の表示" className="artifact-library-kinds">
        <button type="button" className="btn btn-secondary" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>
          すべてのファイル
        </button>
        <button type="button" className="btn btn-secondary" aria-pressed={kind === 'image'} onClick={() => setKind('image')}>
          画像
        </button>
      </div>

      <div role="group" aria-label="成果物の範囲" className="artifact-library-scopes">
        {scopeChoices.map(item => <button type="button" className="btn btn-secondary" key={item.id}
          aria-pressed={scope === item.id} onClick={() => setScope(item.id)}>{item.label}</button>)}
      </div>
      {error && <p role="alert">{error} <button type="button" className="btn btn-secondary"
        onClick={() => void load({search:query.trim(), scope, kind})}>再読み込み</button></p>}
      {openName && <p role="status">{openName}を開いています。</p>}
      {loading && <p role="status">成果物を読み込み中…</p>}
      {excessiveSearch && <p role="status">検索語を短くしてください（UTF-8で256バイトまで）。</p>}
      {!excessiveSearch && !loading && !error && !visible.length && <p role="status">{kind === 'image' ? '一致する画像はありません。' : '一致する成果物はありません。'}</p>}
      <ul className={kind === 'image' ? 'artifact-library-gallery' : undefined}>{visible.map(file => <li key={file.id}>
        <button type="button" aria-label={`${file.filename}を開く`} disabled={Boolean(openName)}
          onClick={() => void openFile(file)}>
          {kind === 'image' ? <LibraryImage key={file.imagePreviewRevision}
            id={file.id} revision={file.imagePreviewRevision} scrollPane={content} /> : <FileIcon size={17}/>}
          <span><strong>{file.filename}</strong>
            <small>{file.scopeKind === 'project' ? 'プロジェクトの資料' : 'チャットの成果物'}
              {Number.isFinite(file.updatedAt) && Math.abs(file.updatedAt) < 8.64e15 ? ' · ' + when.format(file.updatedAt) : ''}</small></span>
        </button>
      </li>)}</ul>
      {loadedStamp === searchStamp && next && !error &&
        <button type="button" className="btn btn-secondary" disabled={loading}
          onClick={() => void load({ search:query.trim(),scope,kind,cursor:next })}>さらに表示</button>}
    </div>
  </ModalDialog>;
}
