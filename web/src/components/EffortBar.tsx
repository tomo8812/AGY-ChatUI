import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { AcpSelectOption } from '../types';
import { CheckIcon, ChevronIcon } from './Icons';
import './account-controls.css';
import './model-sheet-ios.css';

/** The desktop header and the composer open a single native-options picker. */
export const DesktopModelSlot = React.createContext<HTMLElement | null>(null);

interface EffortBarProps {
  options: AcpSelectOption[];
  value: string;
  modelOptions?: AcpSelectOption[];
  selectedModelId?: string;
  optionsModelId?: string | null;
  modelIsSavedOnly?: boolean;
  effortIsSavedOnly?: boolean;
  disabled?: boolean;
  scopeLabel?: string;
  open: boolean;
  composerRef?: React.RefObject<HTMLTextAreaElement | null>;
  composerComposingRef?: React.RefObject<boolean>;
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

/** Keep keyboard navigation in the picker, never scroll the chat or page. */
function revealPickerControl(panel: HTMLElement, control: HTMLElement) {
  if (control === panel) return;
  for (let clip = control.parentElement; clip && panel.contains(clip); clip = clip.parentElement) {
    if (clip.clientHeight === 0 || clip.scrollHeight <= clip.clientHeight ||
        !['auto', 'scroll', 'overlay'].includes(getComputedStyle(clip).overflowY)) continue;
    const bounds = clip.getBoundingClientRect();
    const scale = bounds.height / Math.max(1, clip.offsetHeight) || 1;
    const top = bounds.top + clip.clientTop * scale;
    const bottom = top + clip.clientHeight * scale;
    const rect = control.getBoundingClientRect();
    const delta = rect.top < top ? rect.top - top : Math.max(0, rect.bottom - bottom);
    if (Math.abs(delta) > 0.5) clip.scrollTop += delta / scale;
  }
}

function focusPickerControl(panel: HTMLElement, control: HTMLElement) {
  control.focus({ preventScroll: true });
  revealPickerControl(panel, control);
}

function isDesktopLayout(): boolean {
  return document.documentElement.dataset.layoutMode !== 'mobile';
}

function subscribeLayoutMode(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-layout-mode'] });
  return () => observer.disconnect();
}

function ownsVisiblePhoneKeyboard(composer: HTMLTextAreaElement | null | undefined): composer is HTMLTextAreaElement {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  const width = window.innerWidth;
  return Boolean(composer?.isConnected && document.activeElement === composer &&
    root.dataset.layoutMode === 'mobile' && root.dataset.deviceClass === 'mobile-touch' &&
    root.dataset.keyboardOpen === 'true' && width >= 375 && width <= 430 && window.innerHeight > width &&
    viewport && viewport.scale <= 1.02 && window.innerHeight - viewport.height > 3);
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
  scopeLabel,
  open,
  composerRef,
  composerComposingRef,
  onOpenChange,
  changeError,
  onChange,
  onChangeModel,
}) => {
  const [view, setView] = useState<'effort' | 'model'>('effort');
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [pendingChange, setPendingChange] = useState<{ kind: 'model' | 'effort'; target: string } | null>(null);
  const [requestedModel, setRequestedModel] = useState<string | null>(null);
  const [retainedComposer, setRetainedComposer] = useState<HTMLTextAreaElement | null>(null);
  const touchComposer = useRef<HTMLTextAreaElement | null>(null);
  const fullModelReturn = useRef<HTMLTextAreaElement | null>(null);
  const [retiringSheet, setRetiringSheet] = useState<{ left: number; top: number; width: number; height: number; buttonTop: number; buttonLeft: number; buttonWidth: number } | null>(null);
  const retiringTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (retiringTimer.current !== null) window.clearTimeout(retiringTimer.current);
  }, []);
  const changeInFlight = useRef(false);

  const isDesktop = useSyncExternalStore(subscribeLayoutMode, isDesktopLayout);
  const nativePhone = !isDesktop && typeof document !== 'undefined' &&
    document.documentElement.dataset.deviceClass === 'mobile-touch';
  const triggerRef = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLButtonElement>(null);
  const headerSlot = React.useContext(DesktopModelSlot);
  const [fromHeader, setFromHeader] = useState(false);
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
  const modelName = selectedModelOpt?.name || selectedModelId || 'モデル未確認';
  const modelDisplayName = modelIsSavedOnly ? `${modelName}（保存値・未確認）` : modelName;

  const foundIndex = safeOptions.findIndex((option) => option.value === value);
  const committedIndex = effortIsSavedOnly ? -1 : foundIndex;
  const openFullModel = useCallback(() => {
    if (ownsVisiblePhoneKeyboard(composerRef?.current)) fullModelReturn.current = composerRef.current;
    setView('model');
  }, [composerRef]);

  const canRetainComposer = !disabled && !isDesktop && safeOptions.length > 1 && committedIndex >= 0;
  const keepsComposer = Boolean(retainedComposer && view === 'effort' && canRetainComposer);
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
  const currentEffortLabel = value ? formatEffortLabel(safeOptions[foundIndex], value) : '未確認';
  const committedLabel = effortIsSavedOnly ? `${currentEffortLabel}（保存値・未確認）`
    : value || hasEffortOptions ? currentEffortLabel : '';
  const previewLabel = dragRatio === null && requestedEffortIndex < 0 ? committedLabel
    : formatEffortLabel(previewOption, previewOption?.value ?? value);
  const triggerText = [modelDisplayName, committedLabel ? `思考: ${committedLabel}` : ''].filter(Boolean).join(' · ');
  const headerText = modelDisplayName;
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

  const updatePcPosition = useCallback(() => {
    const trigger = (fromHeader && headerRef.current) || triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const viewport = window.visualViewport;
    const margin = 12;
    const gap = 10;
    const l = (viewport?.offsetLeft ?? 0) + margin;
    const t = (viewport?.offsetTop ?? 0) + margin;
    const r = l + (viewport?.width ?? window.innerWidth) - margin * 2;
    const b = t + (viewport?.height ?? window.innerHeight) - margin * 2;
    const anchor = trigger.getBoundingClientRect();
    const aboveEnd = Math.min(b, anchor.top - gap);
    const belowStart = Math.max(t, anchor.bottom + gap);
    const aboveRoom = Math.max(0, aboveEnd - t);
    const belowRoom = Math.max(0, b - belowStart);
    const desiredHeight = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;
    const above = aboveRoom >= desiredHeight || aboveRoom >= belowRoom;
    const width = Math.max(1, Math.min(268, r - l));
    const left = Math.max(l, Math.min(fromHeader ? anchor.left : anchor.right - width, r - width));
    const px = (value: number) => `${Math.round(value)}px`;
    panel.style.setProperty('--effort-anchor-x', px(left));
    panel.style.setProperty('--effort-anchor-width', px(width));
    panel.style.setProperty('--effort-anchor-top', above ? 'auto' : px(belowStart));
    panel.style.setProperty('--effort-anchor-bottom', above ? px(window.innerHeight - aboveEnd) : 'auto');
    panel.style.setProperty('--effort-anchor-height', px(above ? aboveRoom : belowRoom));
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && panel.contains(focused)) revealPickerControl(panel, focused);
  }, [fromHeader]);

  useLayoutEffect(() => {
    if (open && isDesktop) updatePcPosition();
  }, [open, isDesktop, view, hasEffortOptions, safeModelOptions.length, visibleChangeError, configuring, updatePcPosition]);

  const dismiss = useCallback(() => {
    fullModelReturn.current = null;
    onOpenChange(false);
    if (!keepsComposer || document.activeElement !== retainedComposer) {
      ((fromHeader && headerRef.current) || triggerRef.current)?.focus({ preventScroll: true });
    }
    setRetainedComposer(null);
  }, [keepsComposer, onOpenChange, retainedComposer, fromHeader]);

  useEffect(() => {
    if (!requestedModel) return;
    if (visibleChangeError) {
      setRequestedModel(null);
    } else if (!configuring && !modelIsSavedOnly && selectedModelId === requestedModel && optionsModelId === requestedModel) {
      // Options from the acknowledged model can explicitly have no slider.
      setRequestedModel(null);
      if (open && fromHeader) dismiss();
      else if (open && hasEffortOptions) setView('effort');
    }
  }, [requestedModel, visibleChangeError, selectedModelId, optionsModelId, modelIsSavedOnly, hasEffortOptions, configuring, open, fromHeader, dismiss]);

  useLayoutEffect(() => {
    if (open && fromHeader && (!isDesktop || !headerSlot || !canSwitchModel)) {
      onOpenChange(false);
      if (headerSlot) triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open, fromHeader, isDesktop, headerSlot, canSwitchModel, onOpenChange]);

  const completeMobileSheet = (event: React.MouseEvent<HTMLButtonElement>) => {
    const sheet = panelRef.current;
    if (sheet && !window.matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) {
      const box = sheet.getBoundingClientRect();
      const done = event.currentTarget.getBoundingClientRect();
      setRetiringSheet({ left: box.left, top: box.top, width: box.width, height: box.height,
        buttonTop: done.top - box.top, buttonLeft: done.left - box.left, buttonWidth: done.width });
      if (retiringTimer.current !== null) window.clearTimeout(retiringTimer.current);
      retiringTimer.current = window.setTimeout(() => {
        retiringTimer.current = null;
        setRetiringSheet(null);
      }, 240);
    }
    const owner = fullModelReturn.current;
    fullModelReturn.current = null;
    onOpenChange(false);
    setRetainedComposer(null);
    // Restore only the composer that opened the deeper picker. Keeping this
    // within the Done gesture allows the OS to reopen its keyboard.
    if (owner?.isConnected && composerRef?.current === owner && !owner.disabled &&
        !owner.readOnly && !owner.closest('[inert]')) owner.focus({ preventScroll: true });
    else triggerRef.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open || !retainedComposer) return;
    const verifyOwner = () => {
      if (!keepsComposer || composerRef?.current !== retainedComposer ||
          !ownsVisiblePhoneKeyboard(retainedComposer)) setRetainedComposer(null);
    };
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const observer = new MutationObserver(verifyOwner);
    const onFocusIn = (event: FocusEvent) => {
      if (event.target === retainedComposer) return;
      // Explicit keyboard/AT focus into the panel takes over its modal
      // navigation. Focus elsewhere should not be pulled back into it.
      if (event.target instanceof Node && !panelRef.current?.contains(event.target)) onOpenChange(false);
      setRetainedComposer(null);
    };
    observer.observe(root, { attributes: true, attributeFilter: ['data-layout-mode', 'data-device-class', 'data-keyboard-open'] });
    viewport?.addEventListener('resize', verifyOwner);
    window.addEventListener('resize', verifyOwner);
    document.addEventListener('focusin', onFocusIn);
    verifyOwner();
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', verifyOwner);
      window.removeEventListener('resize', verifyOwner);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [composerRef, keepsComposer, onOpenChange, open, retainedComposer]);

  useEffect(() => {
    if (!open) {
      fullModelReturn.current = null;
      setRetainedComposer(null);
      setFromHeader(false);
      setDragRatio(null);
      setView(hasEffortOptions ? 'effort' : 'model');
      activePointerIdRef.current = null;
      isThumbDragRef.current = false;
      dragHasMovedRef.current = false;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      // A composing key belongs to the marked text, not the overlay.
      if (keepsComposer && (composerComposingRef?.current || e.isComposing || e.keyCode === 229)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (view === 'model' && hasEffortOptions && !(isDesktop && fromHeader)) {
          setView('effort');
        } else {
          dismiss();
        }
      } else if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const panel = panelRef.current;
        if (!panel) return;
        const controls = Array.from(panel.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
        )).filter(control => control.getClientRects().length > 0 && !control.closest('[inert]'));
        const focusedIndex = controls.findIndex(control => control === document.activeElement);
        const next = focusedIndex < 0 ? (e.shiftKey ? controls.length - 1 : 0)
          : (focusedIndex + (e.shiftKey ? -1 : 1) + controls.length) % controls.length;
        e.preventDefault();
        if (keepsComposer) setRetainedComposer(null);
        focusPickerControl(panel, controls[next] ?? panel);
      }
    };
    const onResize = () => {
      if (isDesktop) updatePcPosition();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', onResize);
    viewport?.addEventListener('scroll', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      viewport?.removeEventListener('resize', onResize);
      viewport?.removeEventListener('scroll', onResize);
    };
  }, [composerComposingRef, open, view, hasEffortOptions, isDesktop, fromHeader, keepsComposer, updatePcPosition, dismiss]);

  useLayoutEffect(() => {
    if (!open || keepsComposer) return;
    const panel = panelRef.current;
    const focused = document.activeElement;
    if (!panel) return;
    if (focused instanceof HTMLElement && focused !== panel && panel.contains(focused) && !focused.closest('[inert]')) {
      revealPickerControl(panel, focused);
      return;
    }
    if (disabled) {
      panel.focus({ preventScroll: true });
      return;
    }
    const target = view === 'model' || !hasEffortOptions
      ? panel.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')
        ?? panel.querySelector<HTMLButtonElement>('[role="option"]')
      : panel.querySelector<HTMLButtonElement>('.effort-level-switch-btn:not(:disabled)');
    const input = panel.querySelector<HTMLInputElement>('input:not(:disabled)');
    const directChoice = panel.querySelector<HTMLButtonElement>('.effort-model-item:not(:disabled)');
    focusPickerControl(panel, target ?? input ?? directChoice ?? panel);
  }, [open, view, hasEffortOptions, disabled, isDesktop, keepsComposer]);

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
      const picker = panelRef.current;
      if (buttons.length === 0 || !picker) return;
      const focus = (index: number) => {
        const button = buttons[index];
        if (button) focusPickerControl(picker, button);
      };
      const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % buttons.length;
        focus(nextIdx);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx =
          currentIdx < 0 ? buttons.length - 1 : (currentIdx - 1 + buttons.length) % buttons.length;
        focus(prevIdx);
      } else if (e.key === 'Home') {
        e.preventDefault();
        focus(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        focus(buttons.length - 1);
      }
    };

    return (
      <div
        key="model-list"
        className="effort-model-list"
        role="listbox"
        aria-label="モデルを選択"
        onKeyDown={handleModelListKeyDown}
      >
        {safeModelOptions.map((opt) => {
          const isSelected = !modelIsSavedOnly && opt.value === selectedModelId;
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
                else if (fromHeader) dismiss();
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
  const nativeModelSheet = nativePhone && !keepsComposer;
  const nestedModelPane = nativeModelSheet && activeView === 'model' && hasEffortOptions;
  const nativeDone = <button type="button" className="effort-native-model-done" onClick={completeMobileSheet}>完了</button>;
  const scope = scopeLabel && <div className="effort-scope-line">{scopeLabel}</div>;
  const errorNotice = visibleChangeError && <p className="effort-change-error" role="alert">{visibleChangeError}</p>;
  const modelStatus = pendingChange?.kind === 'model'
    ? <span className="effort-model-status" role="status">モデルを変更中</span> : null;
  const effortLabel = (
    <p className="effort-current-label">
      推論レベル: <strong>{previewLabel}</strong>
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
              data-keyboard-quick={keepsComposer ? 'true' : undefined}
              data-native-model-sheet={nativeModelSheet ? 'true' : undefined}
              role="presentation"
              onPointerDown={e => {
                if (keepsComposer && e.target === e.currentTarget) e.preventDefault();
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) dismiss();
              }}
            >
              <div
                ref={panelRef}
                className="effort-overlay-stage"
                role="dialog"
                aria-modal={keepsComposer ? undefined : true}
                tabIndex={-1}
                aria-label={activeView === 'model' ? 'モデル選択' : '推論レベル (Effort)'}
                onClick={(e) => e.stopPropagation()}
              >
                {activeView === 'effort' || nestedModelPane ? (
                  <div key="effort" className="effort-mobile-effort-view effort-view-anim">
                    {nativeModelSheet && <div className="effort-native-model-heading">
                      <div className="effort-native-model-handle" aria-hidden="true" />
                      <span>モデル設定</span>
                    </div>}
                    <div className="effort-native-model-content" inert={nestedModelPane}>
                      {scope}
                      <button
                        type="button"
                        className={`effort-overlay-label-row effort-level-switch-btn ${canSwitchModel ? 'clickable' : ''}`}
                        onPointerDown={event => {
                          // A touch on the heading must stay in the quick
                          // layout until click actually opens the model dialog.
                          if (keepsComposer && event.pointerType === 'touch' && event.isPrimary) event.preventDefault();
                        }}
                        onClick={() => {
                          if (canSwitchModel) openFullModel();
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
                      {!nestedModelPane && errorNotice}
                    </div>
                    {nativeModelSheet && <div inert={nestedModelPane}>{nativeDone}</div>}
                    {nestedModelPane && <div className="effort-native-model-child">
                          <button type="button" className="effort-mobile-back-btn" onClick={() => setView('effort')}>
                            <ChevronIcon size={14} dir="left" /><span>モデル</span>
                          </button>
                          {modelStatus}
                          {renderModelList()}
                          {errorNotice}
                        </div>}
                  </div>
                ) : (
                  <div key="model" className="effort-mobile-model-card effort-view-anim">
                    {nativeModelSheet && <div className="effort-native-model-heading">
                      <div className="effort-native-model-handle" aria-hidden="true" />
                      <span>モデル設定</span>
                    </div>}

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
                    {nativeModelSheet && nativeDone}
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
      {isDesktop && canSwitchModel && headerSlot && createPortal(
        <button ref={headerRef} className="header-model-trigger" type="button" disabled={disabled} aria-disabled={configuring || undefined}
          aria-haspopup="dialog" aria-expanded={open && fromHeader} aria-label={'モデルを切り替え: ' + modelDisplayName}
          title={scopeLabel ? scopeLabel + ': ' + modelDisplayName : modelDisplayName}
          onClick={() => {
            if (interactionDisabled) return;
            setFromHeader(true);
            setView('model');
            onOpenChange(true);
          }}>
          <span className="truncate">{modelName}</span>
          {modelIsSavedOnly && <small>未確認</small>}
          <ChevronIcon size={15} dir={open && fromHeader ? 'up' : 'down'} />
        </button>,
        headerSlot,
      )}
      <button
        ref={triggerRef}
        type="button"
        className={`effort-trigger-btn ${open && !(isDesktop && fromHeader) ? 'active' : ''}`}
        onPointerDown={event => {
          touchComposer.current = null;
          if (!open && event.pointerType === 'touch' && event.isPrimary && canRetainComposer &&
              !pendingChange && ownsVisiblePhoneKeyboard(composerRef?.current)) {
            // As with the composer attachment tray, keep the existing keyboard
            // owner through this pointer activation, rather than refocusing it.
            event.preventDefault();
            touchComposer.current = composerRef.current;
          }
        }}
        onPointerCancel={() => { touchComposer.current = null; }}
        onClick={event => {
          if (!disabled && canOpen) {
            if (!open && retiringTimer.current !== null) {
              window.clearTimeout(retiringTimer.current);
              retiringTimer.current = null;
              setRetiringSheet(null);
            }
            setFromHeader(false);
            const owner = touchComposer.current;
            setRetainedComposer(!open && event.detail > 0 && ownsVisiblePhoneKeyboard(owner) ? owner : null);
            setView(pendingChange?.kind === 'model' || !hasEffortOptions ? 'model' : 'effort');
            onOpenChange(!open);
          }
          touchComposer.current = null;
        }}
        disabled={disabled || !canOpen}
        aria-expanded={canOpen ? open && !(isDesktop && fromHeader) : undefined}
        aria-haspopup={canOpen ? 'dialog' : undefined}
        aria-busy={configuring || undefined}
        aria-label={triggerText}
        title={scopeLabel ? `${scopeLabel}: ${triggerText}` : triggerText}
      >
        <span className="effort-trigger-label">{modelName}</span>
        {modelIsSavedOnly && !effortIsSavedOnly && <span className="effort-trigger-status">モデル未確認</span>}
        {committedLabel && (effortIsSavedOnly ? (
          // The saved level is retained in the accessible label and details.
          // Do not show an apparently confirmed value when the suffix can clip.
          <span className="effort-trigger-level effort-trigger-status">{modelIsSavedOnly ? '未確認' : '思考未確認'}</span>
        ) : (
          <span className="effort-trigger-level"><span className="effort-level-prefix">思考: </span>{committedLabel}</span>
        ))}
        {canOpen && <ChevronIcon size={12} dir={open && !(isDesktop && fromHeader) ? 'up' : 'down'} className="effort-level-chevron" />}
      </button>

      {overlayNode}
      {retiringSheet && !open && typeof document !== 'undefined' && createPortal(
        <div className="effort-native-model-retiring" aria-hidden="true"
          style={{ left: retiringSheet.left, top: retiringSheet.top, width: retiringSheet.width, height: retiringSheet.height }}>
          <span className="effort-native-model-handle" />
          <span className="effort-native-model-done"
            style={{ top: retiringSheet.buttonTop, left: retiringSheet.buttonLeft, width: retiringSheet.buttonWidth }}>完了</span>
        </div>, document.body)}
    </>
  );
});
