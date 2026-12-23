import {V1Action} from '../V1MobileChrome';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import './rich-audio-player.css';

interface RichAudioPlayerProps {
  /** Already authorized and resolved by the caller. */
  src: string;
  label?: string;
}

const tailMargin = (duration: number) => Math.min(0.02, duration / 2);
const isAtEnd = (time: number, duration: number) =>
  Number.isFinite(duration) && duration > 0 && duration - time <= tailMargin(duration) + 0.0001;

function timeLabel(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor(total / 60) % 60;
  const remainder = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
}

/** Defer every playback operation to the original browser audio element. */
export function RichAudioPlayer(props: RichAudioPlayerProps) {
  return <AudioSource key={props.src} {...props} />;
}

function AudioSource({ src, label }: RichAudioPlayerProps) {
  const audio = useRef<HTMLAudioElement>(null);
  const mode = useRef<HTMLButtonElement>(null);
  const mediaId = useId();
  const [native, setNative] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [notice, setNotice] = useState('');
  const title = label?.trim() || '音声';
  const seekable = duration > 0;

  const updateTiming = useCallback((media: HTMLAudioElement) => {
    setDuration(Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0);
    setElapsed(Number.isFinite(media.currentTime) ? Math.max(0, media.currentTime) : 0);
  }, []);

  const showFallback = useCallback((text: string) => {
    const activeCustom = document.activeElement?.closest('.rich-audio-custom');
    if (activeCustom?.parentElement === mode.current?.closest('.rich-audio-player')) {
      mode.current?.focus({ preventScroll: true });
    }
    setNotice(text);
    setNative(true);
    const media = audio.current;
    setPlaying(Boolean(media && !media.paused && !media.ended));
  }, []);

  useEffect(() => {
    const media = audio.current;
    if (!media) return;
    const timed = () => updateTiming(media);
    const started = () => setPlaying(true);
    const audible = () => { setPlaying(true); setNotice(''); };
    const paused = () => setPlaying(false);
    const ended = () => { paused(); timed(); };
    const failed = () => showFallback('音声を読み込めませんでした。標準プレーヤーをお試しください。');
    const events = {
      loadedmetadata: timed, durationchange: timed, timeupdate: timed, seeked: timed,
      play: started, playing: audible, pause: paused, ended, error: failed,
    };
    Object.entries(events).forEach(([name, listener]) => media.addEventListener(name, listener));
    // A cached resource can publish metadata or an error before this mount
    // effect attaches. The element remains the source of truth either way.
    if (media.error) failed();
    else timed();
    return () => Object.entries(events).forEach(([name, listener]) => media.removeEventListener(name, listener));
  }, [showFallback, updateTiming]);

  const togglePlayback = () => {
    const media = audio.current;
    if (!media) return;
    if (!media.paused) {
      media.pause();
      return;
    }
    // Call the native play method directly in the activation event so Safari
    // can use the gesture. No automatic retry or playback on mount.
    try {
      if (isAtEnd(media.currentTime, media.duration)) media.currentTime = 0;
      void media.play().catch(error => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        showFallback('再生を開始できませんでした。標準プレーヤーをお試しください。');
      });
    } catch {
      showFallback('再生を開始できませんでした。標準プレーヤーをお試しください。');
    }
  };

  const seek = (requested: number) => {
    const media = audio.current;
    const end = media?.duration;
    if (!media || !Number.isFinite(requested) || end === undefined || !Number.isFinite(end) || end <= 0) return;
    try {
      // A seek to the exact EOF can make Safari request a byte at the
      // resource length (outside the file). Land just inside the file.
      media.currentTime = Math.min(end - tailMargin(end), Math.max(0, requested));
      updateTiming(media);
    } catch {
      showFallback('再生位置を変更できませんでした。標準プレーヤーをお試しください。');
    }
  };

  const seekByKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = audio.current?.currentTime ?? elapsed;
    const positions: Record<string, number | undefined> = {
      ArrowLeft: current - 5, ArrowDown: current - 5,
      ArrowRight: current + 5, ArrowUp: current + 5,
      Home: 0, End: duration,
    };
    const next = positions[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    seek(next);
  };

  const current = seekable ? Math.min(elapsed, duration) : elapsed;
  const displayTime = isAtEnd(current, duration) ? duration : current;
  const progress = seekable ? displayTime / duration : 0;
  return <div className="rich-audio-player" role="group" aria-label={title}>
    <div className="rich-audio-heading">
      <span className="rich-audio-title">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 13v-1a9 9 0 0 1 18 0v1M3 13h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5ZM21 13h-3a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-5Z" />
        </svg>
        <span>{title}</span>
      </span>
      <V1Action ref={mode} type="button" onClick={() => setNative(value => !value)}
        className="rich-audio-mode" aria-expanded={native} aria-controls={mediaId}
        aria-label={native ? '通常表示に戻す' : '標準プレーヤー'}>
        {native ? '通常' : '標準'}
      </V1Action>
    </div>
    {!native && <div className="rich-audio-custom">
      <V1Action type="button" className="rich-audio-play" aria-label={playing ? '一時停止' : '再生'} onClick={togglePlayback}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          {playing ? <path d="M6.5 4.5h4v15h-4zm7 0h4v15h-4z" /> : <path d="M8 5.2v13.6l11-6.8z" />}
        </svg>
      </V1Action>
      <div className="rich-audio-timeline">
        <div className="rich-audio-times" aria-hidden="true">
          <span>{timeLabel(displayTime)}</span>
          <span>{seekable ? timeLabel(duration) : '−:−−'}</span>
        </div>
        <input type="range" aria-label="再生位置" aria-valuetext={`${timeLabel(displayTime)} / ${timeLabel(duration)}`}
          min={0} max={seekable ? duration : 1} step="any" value={displayTime} disabled={!seekable}
          style={{ '--rich-audio-progress': progress } as CSSProperties}
          onChange={event => seek(event.currentTarget.valueAsNumber)} onKeyDown={seekByKey} />
      </div>
    </div>}
    {notice && <p className="rich-audio-notice" role="status">{notice}</p>}
    <audio id={mediaId} ref={audio} src={src} controls hidden={!native} preload="metadata" aria-label={title} />
  </div>;
}
