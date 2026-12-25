import React, { memo, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
} from "motion/react";
import { Tooltip } from "@openai/apps-sdk-ui/components/Tooltip";
import { ShimmerText } from "@openai/apps-sdk-ui/components/ShimmerText";
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  ChevronDownMd,
  ChevronRightMd,
} from "@openai/apps-sdk-ui/components/Icon";
import { LoadingIndicator } from "@openai/apps-sdk-ui/components/Indicator";
import { Select } from "@openai/apps-sdk-ui/components/Select";
import { Slider } from "@openai/apps-sdk-ui/components/Slider";
import { PopupDialog, DraggablePopupSheet } from "./popup-sheet";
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
function LevelSlider({levels,index,disabled,preview,commit}) {
  return <Slider className="chat-effort" label="思考レベル"
    min={0} max={levels.length-1} step={1} value={index} disabled={disabled}
    detents={levels.map(level=>level.label)} onPreview={preview}
    onChange={n=>commit(levels[n].value)}/>;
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
  const locked = disabled || !!pending;
  return (
    <DraggablePopupSheet view="settings" onDismiss={dismiss} title={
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
    }>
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
    </DraggablePopupSheet>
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
  const reduced=useReducedMotion();
  const sheet=detail||index<0||levels.length<2;
  const canGoBack=index>=0&&levels.length>1;
  const goBack=()=>sheet&&canGoBack?setDetail(false):dismiss();
  return (
    <PopupDialog id={id} trigger={trigger} view={sheet?"settings":"slider"}
      label={sheet?"詳細設定":"思考レベル"} scopeLabel={scopeLabel}
      onCancel={goBack} onDismiss={dismiss}>
          {sheet ? (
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
              className="reasoning-panel" data-dialog-surface="" tabIndex={-1} data-popup-view="slider"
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
    </PopupDialog>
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
