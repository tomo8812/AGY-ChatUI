import React, { memo, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  motion,
  useDragControls,
  useIsPresent,
  useReducedMotion,
} from "motion/react";
import { Tooltip } from "@openai/apps-sdk-ui/components/Tooltip";
import { ShimmerText } from "@openai/apps-sdk-ui/components/ShimmerText";
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  ChevronDownMd,
  ChevronRightMd,
  X,
} from "@openai/apps-sdk-ui/components/Icon";
import { LoadingIndicator } from "@openai/apps-sdk-ui/components/Indicator";
import { Select } from "@openai/apps-sdk-ui/components/Select";
import { Slider } from "@openai/apps-sdk-ui/components/Slider";
import { PortalHost } from "./portal";
import {
  hasModelName,
  resolveModelAndEffortView,
} from "../../../shared/model-label";

const levelNames = {
  none: "オフ",
  off: "オフ",
  minimal: "最小",
  min: "最小",
  low: "低",
  medium: "中",
  med: "中",
  high: "高",
  max: "最大",
  maximum: "最大",
  xhigh: "最高",
  ultra: "ウルトラ",
};
function asOption(o) {
  return {
    value: o.value,
    label: o.name || o.value,
    description: o.description,
    disabled: o.disabled,
  };
}
function asLevel(o) {
  return {
    ...asOption(o),
    label:
      levelNames[o.value.trim().toLowerCase()] ||
      levelNames[o.name?.trim().toLowerCase()] ||
      o.name ||
      o.value,
  };
}
// The SDK slider owns pointer capture, keyboard input and the discrete value.
// Between detents only the thumb and fill follow the pointer continuously.
// Save the previewed level once on release, never on a cancelled gesture.
function LevelSlider({ levels, index, disabled, preview, commit }) {
  const root = useRef(null);
  const gesture = useRef(null);
  const current = levels[index];
  useLayoutEffect(() => {
    const thumb = root.current?.querySelector('[role="slider"]');
    thumb?.setAttribute("aria-label", "思考レベル");
    thumb?.setAttribute("aria-valuetext", current.label);
  }, [current.label]);
  function track(e) {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    const x = Math.min(1, Math.max(0, (e.clientX - g.left) / g.width));
    root.current.style.setProperty("--pointer", 100 * x + "%");
  }
  function begin(e) {
    if (disabled || !e.isPrimary || e.button !== 0 || gesture.current) return;
    const { left, width } = root.current
      .querySelector(".Slider_Slider")
      .getBoundingClientRect();
    gesture.current = { left, width, pointer: e.pointerId, next: index };
    root.current.dataset.tracking = "";
    if (!e.target.closest('[role="slider"]')) track(e);
  }
  function finish(e, save) {
    if (gesture.current?.pointer !== e.pointerId) return;
    const { next } = gesture.current;
    gesture.current = null;
    if (root.current) {
      delete root.current.dataset.tracking;
      root.current.style.removeProperty("--pointer");
    }
    preview(null);
    if (save) commit(levels[next].value);
  }
  return (
    <div
      className="chat-effort"
      ref={root}
      style={{ "--position": (100 * index) / (levels.length - 1) + "%" }}
      onPointerDownCapture={begin}
      onPointerMoveCapture={track}
      onPointerUpCapture={(e) => finish(e, true)}
      onPointerCancelCapture={(e) => finish(e, false)}
      onLostPointerCapture={(e) => finish(e, false)}
    >
      <Slider
        label="思考レベル"
        min={0}
        max={levels.length - 1}
        step={1}
        value={index}
        disabled={disabled}
        onChange={(n) => {
          if (gesture.current) {
            gesture.current.next = n;
            preview(n);
          } else commit(levels[n].value);
        }}
      />
      <div className="reasoning-stops" aria-hidden="true">
        {levels.map(({ value }, i) => (
          <span key={value} data-filled={i <= index || undefined} />
        ))}
      </div>
    </div>
  );
}

// A full-width SDK Select trigger makes the label and current value a single
// accessible touch target. Keep the list in the native dialog's top layer.
function ChoiceText({ title, label }) {
  return (
    <span className="reasoning-choice-text">
      <span>{title}</span>
      <span>{label}</span>
    </span>
  );
}
function ChoiceRow({ title, options, value, disabled, onChange }) {
  const list = options.map((o) => ({ ...o, title }));
  if (!list.some((o) => o.value === value)) {
    list.unshift({ value: "", title, label: "選択", disabled: true });
    value = "";
  }
  return (
    <Select
      options={list}
      value={value}
      onChange={(o) => onChange(o.value)}
      TriggerView={ChoiceText}
      variant="ghost"
      size="3xl"
      pill={false}
      triggerClassName="reasoning-choice"
      optionClassName="reasoning-option"
      disabled={disabled}
      block
      align="end"
      listMinWidth={180}
      listWidth={224}
      searchPlaceholder="検索"
      searchEmptyMessage="該当する項目はありません"
    />
  );
}

function SettingsSheet({
  models,
  model,
  levels,
  level,
  canChangeModel,
  pending,
  disabled,
  change,
  back,
  dismiss,
  error,
}) {
  const controls = useDragControls();
  const reduced = useReducedMotion();
  const locked = disabled || !!pending;
  return (
    <motion.section
      className="reasoning-sheet"
      initial={{ y: reduced ? 0 : "110%" }}
      animate={{ y: 0 }}
      exit={{ y: reduced ? 0 : "110%" }}
      transition={
        reduced
          ? { duration: 0 }
          : { type: "tween", duration: 0.32, ease: [0.2, 0.85, 0.18, 1] }
      }
      drag="y"
      dragControls={controls}
      dragListener={false}
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: 0.04, bottom: 0.95 }}
      dragMomentum={false}
      onDragEnd={(_, info) => {
        if (info.offset.y > 80 || (info.velocity.y > 540 && info.offset.y > 12))
          dismiss();
      }}
    >
      <div className="reasoning-grip" onPointerDown={(e) => controls.start(e)}>
        <span aria-hidden="true" />
        <Button
          className="reasoning-title"
          variant="ghost"
          size="2xl"
          onClick={back}
          aria-label="詳細設定から戻る"
        >
          詳細設定
          <ChevronRightMd aria-hidden />
        </Button>
      </div>
      <div className="reasoning-fields">
        <div className="reasoning-options">
          {models.length > 0 && (
            <ChoiceRow
              title="モデル"
              options={models}
              value={model}
              disabled={locked || !canChangeModel}
              onChange={(v) => change("model", v)}
            />
          )}
          {levels.length > 0 && (
            <ChoiceRow
              title="応答モード"
              options={levels}
              value={level}
              disabled={locked}
              onChange={(v) => change("effort", v)}
            />
          )}
        </div>
        <ChangeStatus pending={pending} error={error} />
      </div>
    </motion.section>
  );
}

function ChangeStatus({ pending, error }) {
  return pending ? (
    <div role="status" className="reasoning-status">
      <LoadingIndicator size={16} />
      変更中
    </div>
  ) : error ? (
    <Alert role="alert" color="danger" variant="soft" description={error} />
  ) : null;
}

function PickerDialog({
  id,
  trigger,
  title,
  index,
  preview,
  level,
  levels,
  pending,
  error,
  disabled,
  change,
  dismiss,
  scopeLabel,
  ...props
}) {
  const [detail, setDetail] = useState(index < 0 || levels.length < 2);
  const [host, setHost] = useState(null);
  const dialog = useRef(null);
  const backdropPress = useRef(false);
  const reduced = useReducedMotion();
  const sheet = detail || index < 0 || levels.length < 2;
  // The dialog owns the final unmount. Its children can finish or interrupt
  // their own exits even if the user backs out twice in quick succession.
  const present = useIsPresent();
  const canGoBack = index >= 0 && levels.length > 1;
  const goBack = () => (sheet && canGoBack ? setDetail(false) : dismiss());
  useLayoutEffect(() => {
    const el = dialog.current,
      opener = trigger.current;
    setHost(el);
    el.showModal();
    return () => {
      el.close();
      opener?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const el = dialog.current;
    // Radix exposes the thumb after mounting. Keep keyboard focus on it
    // across saves, and restore it when returning from the details sheet.
    const frame = requestAnimationFrame(() => {
      const target = el.querySelector(
        sheet ? ".reasoning-title" : '[role="slider"]',
      );
      if (el.open) target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [sheet]);
  return (
    <motion.dialog
      ref={dialog}
      id={id}
      className="reasoning-dialog"
      data-view={sheet ? "settings" : "slider"}
      aria-label={sheet ? "詳細設定" : "思考レベル"}
      aria-modal="true"
      aria-description={scopeLabel}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        goBack();
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? 0 : sheet ? 0.28 : 0.16 }}
    >
      <PortalHost.Provider value={host}>
        <div
          className="reasoning-scrim"
          aria-hidden="true"
          onPointerDown={() => {
            backdropPress.current =
              !dialog.current.querySelector('[role="listbox"]');
          }}
          onPointerCancel={() => {
            backdropPress.current = false;
          }}
          onClick={() => {
            if (backdropPress.current) dismiss();
            backdropPress.current = false;
          }}
        />
        <AnimatePresence initial={false}>
          {!present ? null : sheet ? (
            <SettingsSheet
              key="settings"
              {...props}
              level={level}
              levels={levels}
              pending={pending}
              disabled={disabled}
              change={change}
              error={error}
              back={goBack}
              dismiss={dismiss}
            />
          ) : (
            <motion.div
              key="slider"
              className="reasoning-panel"
              initial={{ opacity: 0, scale: reduced ? 1 : 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: reduced ? 1 : 0.96 }}
              transition={{ duration: reduced ? 0 : 0.15 }}
            >
              <Button
                className="reasoning-model"
                variant="ghost"
                size="2xl"
                aria-label={title + " " + levels[index].label + " の詳細設定"}
                onClick={() => setDetail(true)}
              >
                <span className="reasoning-model-name">{title}</span>
                <span className="reasoning-mode">{levels[index].label}</span>
                <ChevronRightMd aria-hidden />
              </Button>
              <LevelSlider
                levels={levels}
                index={index}
                preview={preview}
                disabled={disabled}
                commit={(v) => change("effort", v)}
              />
              <ChangeStatus pending={pending} error={error} />
            </motion.div>
          )}
        </AnimatePresence>
        <Button
          aria-label="閉じる"
          variant="ghost"
          color="secondary"
          uniform
          size="2xl"
          className="reasoning-close"
          onClick={dismiss}
        >
          <X aria-hidden />
        </Button>
      </PortalHost.Provider>
    </motion.dialog>
  );
}

export const EffortPicker = memo(function EffortPicker({
  options,
  value,
  modelOptions,
  selectedModelId,
  optionsModelId,
  modelIsSavedOnly,
  effortIsSavedOnly,
  loading,
  disabled,
  scopeLabel,
  open,
  onOpenChange,
  changeError,
  onChange,
  onChangeModel,
}) {
  const trigger = useRef(null);
  const id = useId();
  const saving = useRef(null);
  const queued = useRef(null);
  // Do not carry a queued change across a switch to a different conversation.
  useLayoutEffect(
    () => () => {
      queued.current = null;
    },
    [],
  );
  const [pending, setPending] = useState(null);
  const [draft, preview] = useState(null);
  const [error, setError] = useState("");
  const catalog = (modelOptions ?? []).filter(hasModelName);
  const rawModel = modelIsSavedOnly ? "" : selectedModelId;
  const resolved = resolveModelAndEffortView(
    catalog,
    rawModel,
    options ?? [],
    effortIsSavedOnly ? "" : value,
  );
  const models = resolved.modelOptions.map((option) => ({
    ...asOption(option),
    label: option.name,
    description: option.group?.name
      ? [option.group.name, option.description].filter(Boolean).join(" · ")
      : option.description,
  }));
  const levels = resolved.effortOptions.map(asLevel);
  // Only the acknowledged session/default may change the selected model.
  const model = resolved.selectedModelId;
  const level =
    pending?.kind === "effort" ? pending.value : resolved.selectedEffortValue;
  const index =
    draft != null && levels[draft]
      ? draft
      : levels.findIndex((o) => o.value === level);
  const name = resolved.selectedModelName;
  const compact = resolved.selectedModelCompact;
  const title = compact || "モデルを選択";
  const mode = levels[index]?.label || (levelNames[level] ?? level);
  const waiting = loading && (!name || !optionsModelId);
  const interactive = levels.length > 0 || !!(models.length && onChangeModel);
  const description = waiting
    ? "モデルを読み込み中"
    : [name || "モデルを選択", mode && "思考レベル " + mode].filter(Boolean).join(" · ");
  function dismiss() {
    preview(null);
    onOpenChange(false);
  }
  async function change(kind, next) {
    if (disabled || !next) return;
    if (saving.current) {
      // Key repeat or quick taps can outrun a PATCH. Display the latest
      // choice now but wait for the previous save before committing it.
      if (kind === "effort" && saving.current === kind) {
        queued.current = next;
        setPending({ kind, value: next });
      }
      return;
    }
    if (next === { model, effort: level }[kind]) return;
    saving.current = kind;
    setError("");
    setPending({ kind, value: next });
    try {
      const save = {
        model: onChangeModel,
        effort: resolved.mode === "model-variant" ? onChangeModel : onChange,
      }[kind];
      let target = next;
      while (target) {
        await save(target);
        target = queued.current === target ? null : queued.current;
        queued.current = null;
      }
    } catch {
      setError("設定を保存できませんでした。もう一度お試しください。");
    } finally {
      queued.current = null;
      saving.current = null;
      setPending(null);
    }
  }
  return (
    <>
      <Tooltip content={[scopeLabel, description].filter(Boolean).join(" · ")} side="top">
        <Button
          ref={trigger}
          variant="ghost"
          size="lg"
          className="effort-trigger-btn"
          onPointerDown={(e) => {
            if (document.activeElement instanceof HTMLTextAreaElement)
              e.preventDefault();
          }}
          onClick={() => onOpenChange(!open)}
          disabled={disabled || !interactive}
          aria-expanded={interactive ? open : undefined}
          aria-haspopup={interactive ? "dialog" : undefined}
          aria-controls={open ? id : undefined}
          aria-busy={!!pending || waiting || undefined}
          aria-label={description}
        >
          {waiting ? (
            <ShimmerText as="span">読み込み中</ShimmerText>
          ) : (
            <>
              <span className="effort-trigger-label">{title}</span>
              {mode && <span className="effort-trigger-level">{mode}</span>}
              {interactive && (
                <ChevronDownMd aria-hidden className="effort-level-chevron" />
              )}
            </>
          )}
        </Button>
      </Tooltip>
      {createPortal(
        <AnimatePresence>
          {open && (
            <PickerDialog
              key={id}
              {...{
                id,
                trigger,
                title,
                index,
                level,
                levels,
                models,
                model,
                preview,
                pending,
                disabled,
                scopeLabel,
                change,
                dismiss,
              }}
              canChangeModel={!!onChangeModel}
              error={error || changeError}
            />
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
});
