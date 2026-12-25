import * as V87ChatKit from '../../../v87/chat.jsx';
import { ShellButton } from '../../mobile/MobileShell';
import { WorkspaceCard } from '../WorkspaceChrome';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PreviewUnavailableFallback,
  TargetInspectionErrorBanner,
  TimeRangeTargetControl,
  useRegisteredPinModes,
} from '../../shared-ui/pin';
import { ResponsiveCommandBar } from '../../shared-ui/layout/ResponsiveCommandBar';
import { buildArtifactContentUrl } from '../../../utils/viewerCache';
import { supportsOperation } from '../../../api/workspace';
import type { WorkspaceModuleProps } from '../types';

export function MediaModule({
  artifact,
  capabilities,
  mode,
  editingLocked,
  onDraft,
  onTarget,
  beginTargetSelection,
  jumpTarget,
}: WorkspaceModuleProps) {
  const isVideo = artifact.previewKind === 'video';
  const src = useMemo(() => buildArtifactContentUrl(artifact), [artifact]);
  const downloadUrl = useMemo(() => buildArtifactContentUrl(artifact, { download: true }), [artifact]);
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const savedPlaybackRef = useRef<{ time: number; wasPlaying: boolean } | null>(null);

  const [durationSec, setDurationSec] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [startSec, setStartSec] = useState<number>(0);
  const [endSec, setEndSec] = useState<number>(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  const pin = useRegisteredPinModes({
    format: 'media',
    filename: artifact.filename,
    previewKind: artifact.previewKind,
    capabilities,
    beginWorkspaceSelection: beginTargetSelection,
    scope: mode,
    jumpTarget,
  });

  const latestPlaybackRef = useRef<{ time: number; wasPlaying: boolean }>({ time: 0, wasPlaying: false });
  const prevSrcRef = useRef(src);

  // Snapshot previous playback position BEFORE React commits the new `src` to <audio>/<video>,
  // preventing the browser's src-change reset (currentTime=0 / fast loadedmetadata) from racing useEffect.
  if (prevSrcRef.current !== src) {
    prevSrcRef.current = src;
    const latest = latestPlaybackRef.current;
    if (latest.time > 0 || latest.wasPlaying) {
      savedPlaybackRef.current = { ...latest };
    }
  }

  const recordPlayback = () => {
    if (savedPlaybackRef.current) return;
    const el = mediaRef.current;
    if (!el || !Number.isFinite(el.currentTime)) return;
    latestPlaybackRef.current = { time: el.currentTime, wasPlaying: !el.paused && !el.ended };
  };

  // Preserve playback position across realtime revision updates (UX-05 state #8).
  useEffect(() => {
    setLoadError(null);
    const el = mediaRef.current;
    const saved = savedPlaybackRef.current;
    if (el && saved && el.readyState >= 1 && Number.isFinite(el.duration) && el.duration > 0) {
      el.currentTime = Math.min(saved.time, el.duration);
      if (saved.wasPlaying) {
        void el.play().catch(() => {});
      }
      savedPlaybackRef.current = null;
    }
  }, [src]);

  useEffect(() => {
    if (mediaRef.current) {
      mediaRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    const sel = jumpTarget?.selector;
    if (!sel || (sel.kind !== 'video_time_range' && sel.kind !== 'audio_time_range')) return;
    if (typeof sel.startSec === 'number') {
      setStartSec(sel.startSec);
      if (mediaRef.current) mediaRef.current.currentTime = sel.startSec;
    }
    if (typeof sel.endSec === 'number') setEndSec(sel.endSec);
  }, [jumpTarget]);

  const handleLoadedMetadata = () => {
    const el = mediaRef.current;
    if (!el) return;
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? Number(el.duration.toFixed(2)) : 0;
    setDurationSec(dur);
    if (endSec <= 0 && dur > 0) {
      setEndSec(dur);
    }
    el.playbackRate = playbackRate;
    const saved = savedPlaybackRef.current;
    if (saved && dur > 0) {
      el.currentTime = Math.min(saved.time, dur);
      if (saved.wasPlaying) {
        void el.play().catch(() => {});
      }
      savedPlaybackRef.current = null;
    }
  };

  async function confirmTimeRange() {
    const activeMode = pin.activeMode;
    if (artifact.revision === undefined || !activeMode) return;
    const isCurrent = pin.selection.begin();
    try {
      const meta = await pin.inspectTarget<{
        durationSeconds?: number;
        sha256?: string;
        revision?: number;
      }>(artifact, {}, activeMode);
      if (!isCurrent()) return;
      const expectedDurationSec =
        typeof meta.durationSeconds === 'number' && Number.isFinite(meta.durationSeconds) && meta.durationSeconds > 0
          ? meta.durationSeconds
          : durationSec;
      const expectedMediaSha256 = meta.sha256 ?? artifact.sha256;
      if (!expectedDurationSec || expectedDurationSec <= 0 || !expectedMediaSha256) {
        pin.setPinError('メディアの再生時間情報を取得できませんでした。');
        return;
      }
      const clampedStart = Math.max(0, Math.min(startSec, expectedDurationSec));
      const clampedEnd = Math.max(clampedStart, Math.min(endSec, expectedDurationSec));
      if (clampedEnd <= clampedStart) {
        pin.setPinError('終了時刻は開始時刻より大きくしてください。');
        return;
      }
      const kind = isVideo ? 'video_time_range' : 'audio_time_range';
      onTarget({
        baseRevision: artifact.revision,
        label: `${clampedStart.toFixed(1)}秒 – ${clampedEnd.toFixed(1)}秒`,
        selector: {
          kind,
          startSec: clampedStart,
          endSec: clampedEnd,
          expectedDurationSec,
          expectedMediaSha256,
        },
        range: { startSec: clampedStart, endSec: clampedEnd },
        selectedContentSnapshot: `${artifact.filename} (${clampedStart.toFixed(1)}s - ${clampedEnd.toFixed(1)}s)`,
      });
      pin.clearPinError();
    } catch {
      if (isCurrent()) pin.setPinError('選択対象の識別情報を作成できませんでした。');
    }
  }

  const canTrim = supportsOperation(capabilities, 'media.trim');
  const trimValid =
    Number.isFinite(startSec) &&
    Number.isFinite(endSec) &&
    startSec >= 0 &&
    endSec > startSec &&
    (durationSec <= 0 || endSec <= durationSec);
  const applyTrim = () => {
    if (artifact.revision === undefined || editingLocked || !canTrim || !trimValid) return;
    onDraft(
      artifact.revision,
      {
        key: 'media-trim',
        label: `トリミング (${startSec.toFixed(1)}秒 – ${endSec.toFixed(1)}秒)`,
        operation: { op: 'media.trim', startSec, endSec },
      },
      'media-trim'
    );
  };

  const setFromCurrent = (which: 'start' | 'end') => {
    const t = Number((mediaRef.current?.currentTime ?? 0).toFixed(1));
    if (which === 'start') setStartSec(t);
    else setEndSec(t);
  };

  return (
    <div className="workspace-media-shell">
      {mode === 'pin' ? (
        <div className="workspace-toolbar">
          <TimeRangeTargetControl
            startSec={startSec}
            endSec={endSec}
            durationSec={durationSec}
            onChangeStart={setStartSec}
            onChangeEnd={setEndSec}
            disabled={durationSec <= 0}
            onConfirm={() => void confirmTimeRange()}
          />
          <ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" onClick={() => setFromCurrent('start')}>
            現在位置を開始に設定
          </ShellButton>
          <ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" onClick={() => setFromCurrent('end')}>
            現在位置を終了に設定
          </ShellButton>
        </div>
      ) : mode === 'edit' && (
        <ResponsiveCommandBar
          primary={
            <>
              <label className="workspace-bound">
                再生速度
                <V87ChatKit.Choice
                  aria-label="再生速度"
                  value={playbackRate}
                  onChange={(e) => setPlaybackRate(Number(e.target.value))}
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                    <option key={r} value={r}>
                      {r}x
                    </option>
                  ))}
                </V87ChatKit.Choice>
              </label>
              {mode === 'edit' && canTrim && (
                <>
                  <label className="workspace-bound">
                    開始(秒)
                    <V87ChatKit.Field
                      type="number"
                      min={0}
                      max={durationSec || undefined}
                      step={0.1}
                      value={Number.isFinite(startSec) ? startSec : ''}
                      disabled={editingLocked}
                      onChange={(e) => setStartSec(e.target.valueAsNumber)}
                    />
                  </label>
                  <label className="workspace-bound">
                    終了(秒)
                    <V87ChatKit.Field
                      type="number"
                      min={0}
                      max={durationSec || undefined}
                      step={0.1}
                      value={Number.isFinite(endSec) ? endSec : ''}
                      disabled={editingLocked}
                      onChange={(e) => setEndSec(e.target.valueAsNumber)}
                    />
                  </label>
                  <ShellButton mobileVariant="secondary" mobileSize="small"
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={editingLocked || !trimValid}
                    onClick={applyTrim}
                  >
                    トリミングを追加
                  </ShellButton>
                </>
              )}
            </>
          }
        />
      )}

      {pin.pinError && <TargetInspectionErrorBanner message={pin.pinError} onDismiss={pin.clearPinError} />}

      {loadError ? (
        <PreviewUnavailableFallback mimeType={artifact.mimeType}
          filename={artifact.filename}
          downloadUrl={downloadUrl}
          reason={loadError}
          onRetry={() => setLoadError(null)}
        />
      ) : (
        <div className="workspace-media-stage">
          {isVideo ? (
            <video
              ref={(el) => {
                mediaRef.current = el;
              }}
              controls
              playsInline
              preload="metadata"
              src={src}
              className="workspace-video-player"
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={recordPlayback}
              onPlay={recordPlayback}
              onPause={recordPlayback}
              onSeeked={recordPlayback}
              onError={() => setLoadError('動画を再生できませんでした。')}
            />
          ) : (
            <WorkspaceCard className="workspace-audio-card">
              <audio
                aria-label={artifact.filename}
                ref={(el) => {
                  mediaRef.current = el;
                }}
                controls
                preload="metadata"
                src={src}
                className="workspace-audio-player"
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={recordPlayback}
                onPlay={recordPlayback}
                onPause={recordPlayback}
                onSeeked={recordPlayback}
                onError={() => setLoadError('音声を再生できませんでした。')}
              />
            </WorkspaceCard>
          )}
        </div>
      )}
    </div>
  );
}
