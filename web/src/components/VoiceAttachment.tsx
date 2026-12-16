import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ModalDialog } from './ModalDialog';
import './voice-attachment.css';

const MAX_CAPTURE_MS = 60_000;
const MAX_CAPTURE_BYTES = 5 * 1024 * 1024;
const RECORDER_FORMATS = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'];
const extensions: Record<string, string> = { 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg' };
const release = (stream?: MediaStream) => stream?.getTracks().forEach(track => track.stop());
const baseMime = (value: string) => value.split(';')[0].trim().toLowerCase();
const allowed = (mime: string) => Object.hasOwn(extensions, mime);

export function supportsVoiceAttachment() {
  return globalThis.isSecureContext === true &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder === 'function';
}
type Phase = 'ready' | 'permission' | 'recording' | 'finishing' | 'preview' | 'attaching';
type Recorded = { file: File; url: string };
type Capture = {
  stream?: MediaStream; recorder?: MediaRecorder; limit?: number; lastResort?: number; cancelled: boolean;
};

export default function VoiceAttachment({ onClose, onAttach }: {
  onClose: () => void; onAttach: (file: File) => Promise<boolean>;
}) {
  const [phase, setPhase] = useState<Phase>('ready');
  const [clip, setClip] = useState<Recorded>();
  const [notice, setNotice] = useState('');
  const active = useRef<Capture | undefined>(undefined);
  const previewUrl = useRef<string | undefined>(undefined);
  const attaching = useRef(false);
  const mounted = useRef(false);

  const reset = (attempt: Capture) => {
    if (active.current === attempt) active.current = undefined;
    attempt.cancelled = true;
    if (attempt.limit !== undefined) window.clearTimeout(attempt.limit);
    if (attempt.lastResort !== undefined) window.clearTimeout(attempt.lastResort);
    if (attempt.recorder) {
      attempt.recorder.ondataavailable = null;
      attempt.recorder.onerror = null;
      attempt.recorder.onstop = null;
      try { if (attempt.recorder.state !== 'inactive') attempt.recorder.stop(); } catch { /* tracks must still stop */ }
    }
    release(attempt.stream);
  };

  const clearPreview = () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = undefined;
  };

  const stop = (attempt: Capture, endedAtLimit = false) => {
    const recorder = attempt.recorder;
    if (!recorder || attempt.cancelled || active.current !== attempt || recorder.state !== 'recording') return;
    if (attempt.limit !== undefined) window.clearTimeout(attempt.limit);
    setPhase('finishing');
    if (endedAtLimit) setNotice('録音が1分に達したため停止しました。');
    try {
      recorder.stop();
      // Cancel a wedged browser operation privately rather than keeping the mic open.
      attempt.lastResort = window.setTimeout(() => {
        if (active.current !== attempt) return;
        reset(attempt);
        setPhase('ready');
        setNotice('録音を完了できませんでした。もう一度お試しください。');
      }, 1_500);
    } catch {
      reset(attempt);
      setPhase('ready');
      setNotice('録音を停止できませんでした。もう一度お試しください。');
    }
  };

  useLayoutEffect(() => {
    mounted.current = true;
    const cancelForBackground = () => {
      if (!active.current) return;
      reset(active.current);
      setPhase('ready');
      setNotice('画面を離れたため録音を中止しました。音声は保存していません。');
    };
    const hidden = () => { if (document.visibilityState === 'hidden') cancelForBackground(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', cancelForBackground);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', cancelForBackground);
      if (active.current) reset(active.current);
      clearPreview();
    };
  }, []);

  const start = async () => {
    if (!supportsVoiceAttachment() || active.current || phase !== 'ready') return;
    const attempt: Capture = { cancelled: false };
    active.current = attempt;
    setPhase('permission');
    setNotice('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (active.current !== attempt || attempt.cancelled || !mounted.current) { release(stream); return; }
      attempt.stream = stream;
      if (document.visibilityState === 'hidden') {
        reset(attempt);
        setPhase('ready');
        setNotice('画面を離れたため録音を中止しました。音声は保存していません。');
        return;
      }
      const requested = RECORDER_FORMATS.find(format => MediaRecorder.isTypeSupported?.(format));
      const recorder = new MediaRecorder(stream, requested ? { mimeType: requested, audioBitsPerSecond: 96_000 } : { audioBitsPerSecond: 96_000 });
      attempt.recorder = recorder;
      const chunks: Blob[] = [];
      let size = 0;
      let dataType = '';
      const fail = (message: string) => {
        if (active.current !== attempt || attempt.cancelled) return;
        reset(attempt);
        setPhase('ready');
        setNotice(message);
      };
      recorder.ondataavailable = event => {
        if (active.current !== attempt || attempt.cancelled || event.data.size === 0) return;
        size += event.data.size;
        if (size > MAX_CAPTURE_BYTES) {
          fail('録音が5 MiBを超えたため、保存しませんでした。短く録り直してください。');
          return;
        }
        dataType ||= baseMime(event.data.type);
        chunks.push(event.data);
      };
      recorder.onerror = () => fail('録音中にエラーが発生しました。');
      recorder.onstop = () => {
        if (active.current !== attempt || attempt.cancelled) return;
        const mime = dataType || baseMime(recorder.mimeType);
        reset(attempt);
        if (!size || !allowed(mime)) {
          setPhase('ready');
          setNotice(size ? 'このブラウザーの録音形式には対応していません。' : '音声を取得できませんでした。');
          return;
        }
        const name = '録音-' + new Date().toISOString().slice(0, 19).replaceAll(':', '-') + '.' + extensions[mime];
        const file = new File(chunks, name, { type: mime });
        clearPreview();
        previewUrl.current = URL.createObjectURL(file);
        setClip({ file, url: previewUrl.current });
        setPhase('preview');
      };
      recorder.start(500);
      attempt.limit = window.setTimeout(() => stop(attempt, true), MAX_CAPTURE_MS);
      setPhase('recording');
    } catch (error) {
      if (active.current !== attempt || attempt.cancelled) return;
      reset(attempt);
      setPhase('ready');
      const name = error instanceof DOMException ? error.name : '';
      setNotice(name === 'NotAllowedError' ? 'マイクへのアクセスが許可されていません。'
        : name === 'NotFoundError' ? '利用できるマイクがありません。'
          : 'マイクを使えませんでした。ファイルを添付する方法も使えます。');
    }
  };

  const close = () => {
    if (attaching.current) return;
    onClose();
  };
  const tryAttach = async () => {
    if (!clip || attaching.current) return;
    attaching.current = true;
    setPhase('attaching');
    setNotice('');
    try {
      if (await onAttach(clip.file)) {
        if (mounted.current) onClose();
      } else if (mounted.current) {
        setPhase('preview');
        setNotice('追加できませんでした。録音はこの画面に残っています。');
      }
    } catch {
      if (!mounted.current) return;
      setPhase('preview');
      setNotice('追加できませんでした。録音はこの画面に残っています。');
    } finally {
      attaching.current = false;
    }
  };

  return createPortal(<ModalDialog label="録音を添付" size="voice-attachment" onClose={close}>
    <header><h3>録音を添付</h3>
      <button className="btn btn-ghost" type="button" onClick={close} disabled={phase === 'attaching'}>閉じる</button>
    </header>
    <p>1分まで録音できます。試聴までは端末内だけで処理します。「下書きに添付」でこのサーバーにアップロードし、チャットへ送るには別途「送信」を押します。</p>
    {phase === 'ready' && <button type="button" className="btn btn-primary" onClick={() => void start()}>録音を開始</button>}
    {phase === 'permission' && <p role="status">マイクの許可を待っています。</p>}
    {phase === 'recording' && <><p role="status" className="voice-recording-status">録音中</p>
      <button type="button" className="btn btn-primary" onClick={() => { if (active.current) stop(active.current); }}>録音を停止</button></>}
    {phase === 'finishing' && <p role="status">録音を処理中…</p>}
    {clip && (phase === 'preview' || phase === 'attaching') && <>
      <audio src={clip.url} controls preload="metadata" aria-label="録音を試聴" />
      <button type="button" className="btn btn-primary" disabled={attaching.current} onClick={() => void tryAttach()}>
        {phase === 'attaching' ? '添付中…' : '下書きに添付'}
      </button>
      <button type="button" className="btn btn-ghost" disabled={attaching.current} onClick={() => {
        clearPreview(); setClip(undefined); setNotice(''); setPhase('ready');
      }}>録音を破棄</button>
    </>}
    {notice && <p role="status">{notice}</p>}
  </ModalDialog>, document.body);
}
