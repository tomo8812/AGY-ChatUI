import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AcpSelectOption } from '../types';
import { CheckIcon, ChevronIcon } from './Icons';
import './account-controls.css';

interface EffortBarProps {
  options: AcpSelectOption[];
  value: string;
  modelOptions?: AcpSelectOption[];
  selectedModelId?: string;
  optionsModelId?: string | null;
  modelIsSavedOnly?: boolean;
  effortIsSavedOnly?: boolean;
  disabled?: boolean;
  loading?: boolean;
  scopeLabel?: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  changeError?: string;
  onChange: (value: string) => Promise<void> | void;
  onChangeModel?: (modelId: string) => Promise<void> | void;
}

const EFFORT_LABELS_JA: Record<string, string> = {
  none: 'オフ',
  off: 'オフ',
  minimal: '最小',
  min: '最小',
  low: '低',
  medium: '中',
  med: '中',
  high: '高',
  max: '最大',
  maximum: '最大',
  xhigh: '最高',
};

export function formatEffortLabel(opt: AcpSelectOption | undefined, fallbackValue: string): string {
  if (!opt) {
    return EFFORT_LABELS_JA[fallbackValue.toLowerCase()] ?? fallbackValue;
  }
  const byValue = EFFORT_LABELS_JA[opt.value.trim().toLowerCase()];
  if (byValue) return byValue;
  const byName = EFFORT_LABELS_JA[opt.name.trim().toLowerCase()];
  if (byName) return byName;
  return opt.name;
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth > 860 : true
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 861px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return isDesktop;
}

export const EffortBar: React.FC<EffortBarProps> = React.memo(({
  options,
  value,
  modelOptions = [],
  selectedModelId = '',
  optionsModelId,
  modelIsSavedOnly = false,
  effortIsSavedOnly = false,
  disabled = false,
  loading = false,
  scopeLabel,
  open,
  onOpenChange,
  changeError,
  onChange,
  onChangeModel,
}) => {
  const [view, setView] = useState<'effort' | 'model'>('effort');
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [pendingChange, setPendingChange] = useState<{ kind: 'model' | 'effort'; target: string } | null>(null);
  const [requestedModel, setRequestedModel] = useState<string | null>(null);
  const changeInFlight = useRef(false);
  const [pcAnchorStyle, setPcAnchorStyle] = useState<React.CSSProperties>({});

  const isDesktop = useIsDesktop();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const isThumbDragRef = useRef(false);
  const dragStartXRef = useRef(0);
  const dragHasMovedRef = useRef(false);

  const safeOptions = options ?? [];
  const safeModelOptions = modelOptions ?? [];
  const canSwitchModel = safeModelOptions.length > 0 && Boolean(onChangeModel);
  const hasEffortOptions = safeOptions.length > 0;

  const selectedModelOpt = safeModelOptions.find((option) => option.value === selectedModelId);
  // Preserve native option identities. Only the compact trigger drops the provider prefix.
  const modelName = modelIsSavedOnly ? '' : selectedModelOpt?.name || selectedModelId;
  const providerlessName = modelName.replace(/^gemini[\s_-]+/i, '');
  // Keep the native spelling and any variant qualifier; add a separator for
  // this family even when a native label is packed or has trailing whitespace.
  const hydragenLabel = /^(?:gemini[\s_-]*)?4[\s_\u200b-]*(hydrag(?:en|on))(?=$|[^\p{L}\p{N}])(.*)$/iu
    .exec(providerlessName.trim());
  const shortName = hydragenLabel
    ? `4 ${hydragenLabel[1][0].toUpperCase()}${hydragenLabel[1].slice(1).toLowerCase()}${hydragenLabel[2]}`
    : providerlessName.replace(/^(\d+)[\s_-]+(?=[a-z])/i, '$1');
  const waiting = loading && (!modelName || !optionsModelId);

  const foundIndex = safeOptions.findIndex((option) => option.value === value);
  const committedIndex = effortIsSavedOnly ? -1 : foundIndex;
  const maxIndex = Math.max(1, safeOptions.length - 1);
  const configuring = pendingChange !== null;
  const interactionDisabled = disabled || configuring;

  const requestedEffortIndex = pendingChange?.kind === 'effort'
    ? safeOptions.findIndex(option => option.value === pendingChange.target)
    : -1;
  const previewIndex = dragRatio !== null && safeOptions.length > 1
    ? Math.max(0, Math.min(safeOptions.length - 1, Math.round(dragRatio * maxIndex)))
    : requestedEffortIndex >= 0 ? requestedEffortIndex : committedIndex;
  const previewOption = safeOptions[previewIndex];
  const committedLabel = !effortIsSavedOnly && value ? formatEffortLabel(safeOptions[foundIndex], value) : '';
  const previewLabel = dragRatio === null && requestedEffortIndex < 0 ? committedLabel
    : formatEffortLabel(previewOption, previewOption?.value ?? value);
  const triggerText = waiting ? 'モデルを読み込み中' :
    [modelName || 'モデルを選択', committedLabel ? `思考: ${committedLabel}` : ''].filter(Boolean).join(' · ');
  const headerText = modelName || 'モデルを選択';
  const visibleChangeError = !configuring ? changeError : null;

  const change = async (kind: 'model' | 'effort', next: string) => {
    if (disabled || changeInFlight.current) return;
    changeInFlight.current = true;
    setPendingChange({ kind, target: next });
    if (kind === 'model') setRequestedModel(next);
    try {
      if (kind === 'model') await onChangeModel?.(next);
      else await onChange(next);
    } catch {
      // The owner displays the actionable error. This UI never treats an
      // unacknowledged value as a selection.
    } finally {
      changeInFlight.current = false;
      setPendingChange(null);
    }
  };

  const ratio =
    dragRatio !== null
      ? dragRatio
      : safeOptions.length <= 1
        ? 1
        : previewIndex / maxIndex;

  useEffect(() => {
    if (!requestedModel) return;
    if (visibleChangeError) {
      setRequestedModel(null);
    } else if (!configuring && !modelIsSavedOnly && selectedModelId === requestedModel && optionsModelId === requestedModel) {
      // Options from the acknowledged model can explicitly have no slider.
      setRequestedModel(null);
      if (open && hasEffortOptions) setView('effort');
    }
  }, [requestedModel, visibleChangeError, selectedModelId, optionsModelId, modelIsSavedOnly, hasEffortOptions, configuring, open]);

  const updatePcPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const rect = trigger.getBoundingClientRect();
    const right = Math.max(12, window.innerWidth - rect.right);
    const bottom = Math.max(12, window.innerHeight - rect.top + 10);
    setPcAnchorStyle({
      right: `${Math.round(right)}px`,
      bottom: `${Math.round(bottom)}px`,
    });
  }, []);

  useLayoutEffect(() => {
    if (open && isDesktop) {
      updatePcPosition();
    }
  }, [open, isDesktop, view, updatePcPosition]);

  const dismiss = useCallback(() => {
    onOpenChange(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, [onOpenChange]);

  useEffect(() => {
    if (!open) {
      setDragRatio(null);
      setView(hasEffortOptions ? 'effort' : 'model');
      activePointerIdRef.current = null;
      isThumbDragRef.current = false;
      dragHasMovedRef.current = false;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (view === 'model' && hasEffortOptions) {
          setView('effort');
        } else {
          dismiss();
        }
      } else if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const panel = panelRef.current;
        if (!panel) return;
        const controls = Array.from(panel.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
        )).filter(control => control.getClientRects().length > 0);
        const focusedIndex = controls.findIndex(control => control === document.activeElement);
        const next = focusedIndex < 0 ? (e.shiftKey ? controls.length - 1 : 0)
          : (focusedIndex + (e.shiftKey ? -1 : 1) + controls.length) % controls.length;
        e.preventDefault();
        (controls[next] ?? panel).focus({ preventScroll: true });
      }
    };
    const onResize = () => {
      if (isDesktop) updatePcPosition();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open, view, hasEffortOptions, isDesktop, updatePcPosition, dismiss]);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    const panel = panelRef.current;
    const target = view === 'model' || !hasEffortOptions
      ? panel?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')
        ?? panel?.querySelector<HTMLButtonElement>('[role="option"]')
      : panel?.querySelector<HTMLButtonElement>('.effort-level-switch-btn:not(:disabled)');
    const input = panel?.querySelector<HTMLInputElement>('input:not(:disabled)');
    const directChoice = panel?.querySelector<HTMLButtonElement>('.effort-model-item:not(:disabled)');
    (target ?? input ?? directChoice ?? panel)?.focus({ preventScroll: true });
  }, [open, view, hasEffortOptions, disabled]);

  const canOpen = hasEffortOptions || canSwitchModel;

  const thumbDiameter = isDesktop ? 36 : 44;

  const getThumbPad = (): number => {
    const thumbEl = thumbRef.current;
    if (thumbEl) {
      const thumbW = thumbEl.getBoundingClientRect().width;
      if (thumbW > 0) return thumbW / 2;
    }
    return thumbDiameter / 2;
  };

  const computeRatioFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el || safeOptions.length <= 1) return 1;
    const rect = el.getBoundingClientRect();
    const thumbPad = getThumbPad();
    const usable = Math.max(1, rect.width - thumbPad * 2);
    const raw = (clientX - (rect.left + thumbPad)) / usable;
    return Math.max(0, Math.min(1, raw));
  };

  const isHitOnThumb = (clientX: number, clientY: number): boolean => {
    const thumbEl = thumbRef.current;
    if (!thumbEl) return false;
    const rect = thumbEl.getBoundingClientRect();
    const pad = 6;
    return (
      clientX >= rect.left - pad &&
      clientX <= rect.right + pad &&
      clientY >= rect.top - pad &&
      clientY <= rect.bottom + pad
    );
  };

  const commitIndex = (idx: number) => {
    if (interactionDisabled || safeOptions.length <= 1) return;
    const clamped = Math.max(0, Math.min(safeOptions.length - 1, idx));
    const target = safeOptions[clamped];
    if (target && target.value !== value) void change('effort', target.value);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (interactionDisabled || safeOptions.length <= 1) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    activePointerIdRef.current = e.pointerId;
    dragStartXRef.current = e.clientX;
    dragHasMovedRef.current = false;
    isThumbDragRef.current = isHitOnThumb(e.clientX, e.clientY);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    if (!isThumbDragRef.current) return;

    if (!dragHasMovedRef.current && Math.abs(e.clientX - dragStartXRef.current) < 3) {
      return;
    }
    dragHasMovedRef.current = true;
    const nextRatio = computeRatioFromClientX(e.clientX);
    setDragRatio(nextRatio);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }

    const wasThumbDrag = isThumbDragRef.current && dragHasMovedRef.current;
    isThumbDragRef.current = false;
    dragHasMovedRef.current = false;

    if (wasThumbDrag) {
      const finalRatio = computeRatioFromClientX(e.clientX);
      const nearestIdx = Math.round(finalRatio * maxIndex);
      commitIndex(nearestIdx);
      setDragRatio(null);
    } else {
      const clickRatio = computeRatioFromClientX(e.clientX);
      const targetIdx = Math.round(clickRatio * maxIndex);
      setDragRatio(null);
      commitIndex(targetIdx);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    isThumbDragRef.current = false;
    dragHasMovedRef.current = false;
    setDragRatio(null);
  };

  const renderSlider = () => {
    if (!hasEffortOptions) return null;
    // A range input always has a value. Without a confirmed index, offer
    // native choices directly instead of drawing a fictitious minimum.
    if (committedIndex < 0) return (
      <div className="effort-model-list" role="group" aria-label="利用できる推論レベル">
        {safeOptions.map(opt => (
          <button
            type="button"
            className="effort-model-item"
            key={opt.value}
            disabled={interactionDisabled}
            onClick={() => void change('effort', opt.value)}
          >
            <span className="effort-choice-copy">
              <span className="effort-model-name">{formatEffortLabel(opt, opt.value)}</span>
              {opt.description && <span className="effort-choice-description">{opt.description}</span>}
            </span>
          </button>
        ))}
      </div>
    );
    return (
      <div className={`effort-pill-shell ${isDesktop ? 'is-compact' : ''}`}>
        <div
          ref={trackRef}
          className={`effort-pill-track ${dragRatio !== null ? 'is-dragging' : ''}`}
          style={{ '--effort-thumb-size': `${thumbDiameter}px`, '--effort-ratio': ratio } as React.CSSProperties}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
        >
          <div className="effort-pill-fill" aria-hidden="true" />

          <div className="effort-pill-dots" aria-hidden="true">
            {safeOptions.map((opt, idx) => {
              const dotRatio = safeOptions.length <= 1 ? 1 : idx / maxIndex;
              const isCovered = dotRatio <= ratio + 0.001;
              return (
                <span
                  key={opt.value}
                  className={`effort-pill-dot ${isCovered ? 'covered' : ''}`}
                  style={{
                    left: `calc(var(--effort-thumb-size) / 2 + ${dotRatio} * (100% - var(--effort-thumb-size)))`,
                  }}
                />
              );
            })}
          </div>

          <div
            ref={thumbRef}
            className="effort-pill-thumb"
            aria-hidden="true"
          />

          <input
            type="range"
            className="effort-pill-sr-range"
            aria-label="推論レベル (Effort)"
            aria-valuetext={previewLabel}
            min={0}
            max={Math.max(0, safeOptions.length - 1)}
            step={1}
            value={previewIndex}
            disabled={disabled || safeOptions.length <= 1}
            aria-disabled={configuring || undefined}
            onChange={(e) => {
              const nextIdx = Number.parseInt(e.target.value, 10);
              commitIndex(nextIdx);
            }}
          />
        </div>
      </div>
    );
  };

  const renderModelList = () => {
    const handleModelListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      const buttons = Array.from(
        e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="option"]')
      );
      if (buttons.length === 0) return;
      const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % buttons.length;
        buttons[nextIdx]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx =
          currentIdx < 0 ? buttons.length - 1 : (currentIdx - 1 + buttons.length) % buttons.length;
        buttons[prevIdx]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        buttons[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        buttons[buttons.length - 1]?.focus();
      }
    };

    return (
      <div
        className="effort-model-list"
        role="listbox"
        aria-label="モデルを選択"
        onKeyDown={handleModelListKeyDown}
      >
        {safeModelOptions.map((opt) => {
          const isSelected = !waiting && !modelIsSavedOnly && opt.value === selectedModelId;
          const isApplying = pendingChange?.kind === 'model' && pendingChange.target === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`effort-model-item ${isSelected ? 'selected' : ''}`}
              disabled={disabled}
              aria-disabled={configuring || undefined}
              onClick={() => {
                if (interactionDisabled) return;
                if (!isSelected) void change('model', opt.value);
                else if (hasEffortOptions) setView('effort');
              }}
            >
              <span className="effort-choice-copy">
                <span className="effort-model-name">{opt.name}</span>
                {opt.description && <span className="effort-choice-description">{opt.description}</span>}
              </span>
              <span className="effort-model-check">
                {isApplying
                  ? <span className="owui-tool-spinner" aria-hidden="true" />
                  : isSelected ? <CheckIcon size={15} aria-hidden="true" /> : null}
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  const activeView = view === 'model' || !hasEffortOptions ? 'model' : 'effort';
  const scope = scopeLabel && <div className="effort-scope-line">{scopeLabel}</div>;
  const errorNotice = visibleChangeError && <p className="effort-change-error" role="alert">{visibleChangeError}</p>;
  const modelStatus = pendingChange?.kind === 'model'
    ? <span className="effort-model-status" role="status">モデルを変更中</span> : null;
  const effortLabel = (
    <p className="effort-current-label">
      推論レベル{previewLabel && <>: <strong>{previewLabel}</strong></>}
      {pendingChange?.kind === 'effort' && <span className="effort-pending" role="status"> 変更中</span>}
    </p>
  );


  const overlayNode =
    open && typeof document !== 'undefined'
      ? createPortal(
          isDesktop ? (
            <div
              className="effort-pc-backdrop"
              role="presentation"
              onClick={dismiss}
            >
              <div
                ref={panelRef}
                className="effort-pc-popover"
                style={pcAnchorStyle}
                role="dialog"
                aria-modal="true"
                tabIndex={-1}
                aria-label={activeView === 'model' ? 'モデル選択' : '推論レベル (Effort)'}
                onClick={(e) => e.stopPropagation()}
              >
                {activeView === 'effort' ? (
                  <div key="effort" className="effort-pc-content effort-view-anim">
                    {scope}
                    <button
                      type="button"
                      className={`effort-level-switch-btn ${canSwitchModel ? 'clickable' : ''}`}
                      onClick={() => {
                        if (canSwitchModel) setView('model');
                      }}
                      disabled={!canSwitchModel || interactionDisabled}
                      title={canSwitchModel ? 'クリックしてモデルを切替' : undefined}
                    >
                      <span className="effort-level-text">{headerText}</span>
                      {canSwitchModel && <ChevronIcon size={13} dir="right" className="effort-level-chevron" />}
                    </button>
                    {effortLabel}
                    {renderSlider()}
                    {errorNotice}
                  </div>
                ) : (
                  <div key="model" className="effort-pc-model-content effort-view-anim">
                    {scope}
                    {modelStatus}
                    {renderModelList()}
                    {errorNotice}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div
              className="effort-overlay-backdrop"
              role="presentation"
              onClick={(e) => {
                if (e.target === e.currentTarget) dismiss();
              }}
            >
              <div
                ref={panelRef}
                className="effort-overlay-stage"
                role="dialog"
                aria-modal="true"
                tabIndex={-1}
                aria-label={activeView === 'model' ? 'モデル選択' : '推論レベル (Effort)'}
                onClick={(e) => e.stopPropagation()}
              >
                {activeView === 'effort' ? (
                  <div key="effort" className="effort-mobile-effort-view effort-view-anim">
                    {scope}
                    <button
                      type="button"
                      className={`effort-overlay-label-row effort-level-switch-btn ${canSwitchModel ? 'clickable' : ''}`}
                      onClick={() => {
                        if (canSwitchModel) setView('model');
                      }}
                      disabled={!canSwitchModel || interactionDisabled}
                    >
                      <span className="effort-overlay-label">{headerText}</span>
                      {canSwitchModel && <ChevronIcon size={15} dir="right" className="effort-level-chevron" />}
                    </button>

                    {effortLabel}
                    {renderSlider()}

                    {previewOption?.description && (
                      <div className="effort-overlay-desc">{previewOption.description}</div>
                    )}
                    {errorNotice}
                  </div>
                ) : (
                  <div key="model" className="effort-mobile-model-card effort-view-anim">
                    {scope}
                    {modelStatus}
                    {hasEffortOptions && (
                      <div className="effort-mobile-model-head">
                        <button
                          type="button"
                          className="effort-mobile-back-btn"
                          onClick={() => setView('effort')}
                        >
                          <ChevronIcon size={14} dir="left" />
                          <span>{headerText}</span>
                        </button>
                      </div>
                    )}
                    {renderModelList()}
                    {errorNotice}
                  </div>
                )}
              </div>
            </div>
          ),
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        onPointerDown={event => {
          // On WebKit, losing textarea focus on press would collapse the
          // toolbar before the subsequent click can open the picker.
          if (document.activeElement instanceof HTMLTextAreaElement) event.preventDefault();
        }}
        type="button"
        className={`effort-trigger-btn ${open ? 'active' : ''}`}
        onClick={() => {
          if (!disabled && canOpen) {
            setView(pendingChange?.kind === 'model' || !hasEffortOptions ? 'model' : 'effort');
            onOpenChange(!open);
          }
        }}
        disabled={disabled || !canOpen}
        aria-expanded={canOpen ? open : undefined}
        aria-haspopup={canOpen ? 'dialog' : undefined}
        aria-busy={configuring || waiting || undefined}
        aria-label={triggerText}
        title={scopeLabel ? `${scopeLabel}: ${triggerText}` : triggerText}
      >
        {waiting ? (
          <span className="composer-model-skeleton" aria-hidden="true" />
        ) : (
          <>
            <span className="effort-trigger-label">{shortName || 'モデル'}</span>
            {committedLabel && <span className="effort-trigger-level">{committedLabel}</span>}
            {canOpen && <ChevronIcon size={12} dir={open ? 'up' : 'down'} className="effort-level-chevron" />}
          </>
        )}
      </button>

      {overlayNode}
    </>
  );
});
