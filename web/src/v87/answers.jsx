import {BatchButton,BatchRadio,BatchRadioGroup,BatchInput,useControlPresentation} from "./batch/controls.jsx";
export {ControlsProvider} from "./batch/controls.jsx";
import React, { useState, useEffect, useId, useRef } from "react";

import { PortalHost } from "./portal";
import { DateTime } from "luxon";
import useEmblaCarousel from "embla-carousel-react";
import { HexColorPicker } from "react-colorful";
import confetti from "canvas-confetti";
import { Flashcard as FlipCard, CardStage } from "./flashcard";
import { ArrowLeft, ArrowRight } from "@openai/apps-sdk-ui/components/Icon";
import { Graph } from "./graph";
import { AppsSDKUIProvider } from "@openai/apps-sdk-ui/components/AppsSDKUIProvider";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { DatePicker } from "@openai/apps-sdk-ui/components/DatePicker";
import { Select } from "@openai/apps-sdk-ui/components/Select";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { Textarea } from "@openai/apps-sdk-ui/components/Textarea";
import { LoadingIndicator } from "@openai/apps-sdk-ui/components/Indicator";
import { SegmentedControl } from "@openai/apps-sdk-ui/components/SegmentedControl";
import { FlowCode } from "./flow-code-math.jsx";
export { FlowMath, FlowInlineContext } from "./flow-code-math.jsx";
export { renderAnswerRuns } from "../components/openui/batch/answerRuns";
export { FlowText } from "./flow-text.jsx";
export { AnswerTable, AnswerDivider } from "./text-table-divider.jsx";
export { AnswerCard } from "./card-view.jsx";
export { AnswerBadge, inspectBadge } from "./badge-view.jsx";
import { Slider } from "@openai/apps-sdk-ui/components/Slider";
import { Popover } from "@openai/apps-sdk-ui/components/Popover";
import { CodeBlock } from "@openai/apps-sdk-ui/components/CodeBlock";
export { Button };
export function Surface({ dark, children }) {
  const [host, setHost] = useState(null);
  useEffect(() => {
    const el = document.createElement("div");
    el.className = "oi-sdk oi-layer";
    document.body.append(el);
    setHost(el);
    return () => el.remove();
  }, []);
  const theme = dark ? "dark" : "light";
  useEffect(() => {
    if (host) host.dataset.theme = theme;
  }, [host, theme]);
  return (
    <AppsSDKUIProvider linkComponent="a">
      <PortalHost.Provider value={host}>
        <Theme.Provider value={theme}>
          <div className="oi-sdk" data-theme={theme}>
            {children}
          </div>
        </Theme.Provider>
      </PortalHost.Provider>
    </AppsSDKUIProvider>
  );
}
function Field({ id, label, required, error, children }) {
  return (
    <div className="oi-field">
      {label && (
        <label htmlFor={id}>
          {label}
          {required ? " *" : ""}
        </label>
      )}
      {children}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
function Editor({
  id: provided,
  timeInput,
  colorInput,
  label,
  placeholder,
  required,
  error,
  numeric,
  rows,
  value,
  change,
  blur,
}) {
  const uid = useId(),
    id = provided || uid,
    Control = rows ? Textarea : Input;
  const update = (value) => change({ currentTarget: { value } });
  // Plain OpenLang text fields retain their authored input type. Only
  // explicit HTML time/color controls request the specialized editors.
  return (
    <Field {...{ label, required, error, id }}>
      {colorInput && (
        <HexColorPicker
          color={/^#[a-f0-9]{6}$/i.test(value) ? value : "#000000"}
          onChange={update}
        />
      )}
      {timeInput ? (
        <div className="oi-time">
          {[24, 60].map((count, i) => (
            <Select
              key={count}
              block
              id={i ? id + "m" : id}
              value={value.split(":")[i] || ""}
              searchPlaceholder={i ? "分を検索" : "時を検索"}
              options={Array.from({ length: count }, (_, n) => {
                const label = String(n).padStart(2, "0");
                return { label, value: label };
              })}
              onChange={(opt) => {
                const parts = (value || "00:00").split(":");
                parts[i] = opt.value;
                update(parts.join(":"));
                blur();
              }}
            />
          ))}
        </div>
      ) : (
        <Control
          {...{ id, placeholder, rows, value }}
          aria-label={label || placeholder}
          inputMode={numeric ? "decimal" : undefined}
          onChange={change}
          onBlur={blur}
          aria-invalid={!!error}
        />
      )}
    </Field>
  );
}
function date(v) {
  if (!v) return;
  const d = DateTime.fromISO(v);
  return d.isValid ? d : undefined;
}
function FlashDeck({ items }) {
  const [index, update] = useState(0);
  const start = useRef(null);
  const current = index % items.length;
  function move(delta) {
    update((i) => (i + delta + items.length) % items.length);
  }
  return (
    <CardStage deck>
      <div className="oi-deck-count" aria-live="polite">
        {current + 1} / {items.length}
      </div>
      <div
        className="oi-track"
        role="region"
        aria-label="フラッシュカード"
        onKeyDown={(e) => {
          if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
          e.preventDefault();
          const track = e.currentTarget;
          move(e.key === "ArrowLeft" ? -1 : 1);
          requestAnimationFrame(() =>
            track.querySelector(".oi-card")?.focus({ preventScroll: true }),
          );
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) {
            start.current = null;
            return;
          }
          start.current = [e.clientX, e.clientY];
          e.target.setPointerCapture(e.pointerId);
        }}
        onPointerCancel={() => {
          start.current = null;
        }}
        onPointerUp={(e) => {
          if (!start.current) return;
          const [x, y] = start.current;
          start.current = null;
          const dx = e.clientX - x;
          if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - y) * 1.5)
            move(dx < 0 ? 1 : -1);
        }}
      >
        <React.Fragment key={current}>{items[current]}</React.Fragment>
      </div>
      <div className="oi-deck-nav">
        <Button
          variant="outline"
          size="xl"
          aria-label="前のカード"
          onClick={() => move(-1)}
        >
          <ArrowLeft /> 前へ
        </Button>
        <Button
          variant="outline"
          size="xl"
          aria-label="次のカード"
          onClick={() => move(1)}
        >
          次へ <ArrowRight />
        </Button>
      </div>
    </CardStage>
  );
}
export function AnswerCarousel({ items, deck, ...p }) {
  if (deck && items.length > 1) return <FlashDeck items={items} />;
  return <ItemCarousel items={items} p={p} />;
}
function ItemCarousel({ items, p }) {
  const [ref, api] = useEmblaCarousel({ align: "start", dragFree: true });
  return (
    <div
      ref={ref}
      className="oi-track"
      role="region"
      aria-label="カルーセル"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "ArrowRight") api?.scrollNext();
        else if (e.key === "ArrowLeft") api?.scrollPrev();
        else return;
        e.preventDefault();
      }}
    >
      <div style={{ display: "flex", gap: (p.gap ?? 3) * 4 }}>
        {items.map((item, i) => (
          <div
            key={i}
            style={{
              minWidth: 0,
              flex:
                "0 0 min(85%, " +
                Math.max(80, Math.min(640, p.itemWidth ?? 240)) +
                "px)",
            }}
          >
            {item}
          </div>
        ))}
      </div>
    </div>
  );
}
// The renderer receives ordinary React props only. Binding, event dispatch,
// validation and expression evaluation stay inside OpenUI.
export { Graph, FlipCard };
export function AnswerButton({ Icon, icon, children, uniform, ...props }) {
  const config=useControlPresentation();
  if(!uniform)return <BatchButton {...props} pill={config.pill} loading={config.loading}
    aria-busy={config.loading || undefined} aria-label={config.loading && typeof children==="string" ? children : props["aria-label"]}
    loadingIndicator={config.loading ? <LoadingIndicator size={14} /> : null}>
    {icon && <Icon name={icon} size={18}/>}{children}
  </BatchButton>;
  return (
    <Button
      color="primary"
      {...props}
      variant={props.variant ?? (uniform ? "ghost" : "solid")}
      uniform={uniform}
    >
      {icon && <Icon name={icon} size={18} />}
      {children}
    </Button>
  );
}
export function AnswerCode({ code, language }) {
  return <FlowCode code={code} language={language} Block={CodeBlock}/>;
}
export function AnswerPopover({ trigger, children }) {
  return (
    <Popover>
      <Popover.Trigger>
        <button type="button">{trigger}</button>
      </Popover.Trigger>
      <Popover.Content aria-label="詳細">
        <div style={{ padding: 14, maxWidth: "min(340px,85vw)" }}>
          {children}
        </div>
      </Popover.Content>
    </Popover>
  );
}
export function AnswerField({ label, required, error, children }) {
  const id = useId();
  return (
    <Field {...{ id, label, required, error }}>
      {React.cloneElement(children, { id })}
    </Field>
  );
}
export function AnswerInput(props) { return <BatchInput {...props}/>; }
export function AnswerCheckbox({label,checked,disabled,onChange,lineThrough,required,error}){
  const id=useId();
  return <Field {...{id,required,error}}><Checkbox data-agy-batch="controls" data-d-component="checkbox" {...{id,checked,disabled,required}} onCheckedChange={onChange} label={checked&&lineThrough?<s>{label}</s>:label}/></Field>;
}
export function AnswerRadio({label,required,error,variant,options,disabled,...props}){
  const config=useControlPresentation(),id=useId();
  return <Field {...{id,label,required,error}}><BatchRadioGroup {...props} disabled={disabled||config.disabled} required={required}
    aria-label={label||"選択"} direction={config.direction??(variant&&variant!=="pills"?"col":"row")}>
    {options.map(o=><BatchRadio key={o.value} value={o.value} disabled={o.disabled===true}>
      {o.label}{o.description&&<small> {o.description}</small>}
    </BatchRadio>)}
  </BatchRadioGroup></Field>;
}
export function AnswerSegments({options,disabled,block,...props}){
  const config=useControlPresentation();
  return <SegmentedControl {...props} data-agy-batch="controls" data-d-component="segmented-control"
    disabled={disabled||config.disabled} block={block} aria-label="選択">
    {options.map(o=><SegmentedControl.Option key={o.value} value={o.value}
      data-d-component="segmented-control-option" disabled={o.disabled===true}>{o.label}</SegmentedControl.Option>)}
  </SegmentedControl>;
}
export function AnswerSelect({ onValueChange, placeholder, ...props }) {
  const config=useControlPresentation();
  return (
    <span data-agy-batch="controls" data-agy-batch-picker="" data-d-component="select"><Select
      dropdownIconType="chevronDown"
      block
      {...props}
      disabled={props.disabled||config.disabled}
      size="xl" pill
      placeholder={placeholder ?? "Select..."}
      onChange={(o) => onValueChange(o.value)}
    /></span>
  );
}
export function AnswerDate({
  id,
  min,
  max,
  disabled,
  clearable,
  selectedSingleDate,
  setSelectedSingleDate,
  Calendar,
  ...props
}) {
  const lower = date(min),
    upper = date(max);
  if (lower && upper && +lower >= +upper)
    return (
      <Calendar
        {...{
          id,
          disabled,
          clearable,
          selectedSingleDate,
          setSelectedSingleDate,
          ...props,
        }}
      />
    );
  return (
    <span data-agy-batch="controls" data-agy-batch-picker="" data-d-component="date-picker"><DatePicker
      {...{ id, disabled, clearable }}
      min={lower}
      // The SDK tests an exclusive time interval; OpenLang specifies a date.
      max={upper && upper.toISODate() === max ? upper.endOf("day") : upper}
      value={
        selectedSingleDate ? DateTime.fromJSDate(selectedSingleDate) : null
      }
      triggerDateFormat="yy/MM/dd"
      placeholder="Select date..." size="xl" pill
      onChange={(d) => setSelectedSingleDate(d?.toJSDate())}
      block
    /></span>
  );
}
export function AnswerSlider({ Original, ...props }) {
  const { min, max, step, marks } = props;
  const ticks = marks ?? [];
  if (
    max <= min ||
    (step != null && step <= 0) ||
    ticks.some((m) => m.value < min || m.value > max) ||
    new Set(ticks.map((m) => m.value)).size !== ticks.length
  )
    return <Original {...props} />;
  // The SDK fires onChange on mount for NaN or out-of-range props.
  // Position only the thumb while the binding initializes. Never write back.
  const display = Number.isFinite(props.value)
    ? Math.max(min, Math.min(max, props.value))
    : min;
  return <div data-agy-batch="controls" data-d-component="slider" data-agy-slider-compact={!props.label&&!props.unit&&!ticks.length?"":undefined}><Slider {...props} value={display} step={step ?? 1} /></div>;
}
export function AnswerCelebration({ when, paused }) {
  const before = useRef();
  useEffect(() => {
    if (paused) return;
    if (before.current === false && when)
      confetti({
        disableForReducedMotion: true,
        particleCount: 92,
        spread: 85,
        origin: { y: 0.65 },
      });
    before.current = when;
  }, [paused, when]);
  return null;
}

// Only mount the Web renderer’s filtered React nodes. Never inject response markup.
import { createPortal } from "react-dom";
import * as Range from "@radix-ui/react-slider";
export { Select };
const Theme = React.createContext("light");
export function Frame({ children, title, height }) {
  const [body, mount] = useState(null),
    theme = React.useContext(Theme);
  const [auto, resize] = useState(160);
  useEffect(() => {
    if (!body) return;
    body.ownerDocument.documentElement.dataset.theme = theme;
    body.dataset.theme = theme;
    const observer = new ResizeObserver(() =>
      resize(
        Math.min(1600, Math.max(64, body.getBoundingClientRect().height + 2)),
      ),
    );
    observer.observe(body);
    return () => observer.disconnect();
  }, [body, theme]);
  return (
    <>
      <iframe
        title={title || "HTML"}
        sandbox="allow-same-origin"
        style={{
          width: "100%",
          border: 0,
          height: height > 0 ? Math.min(1600, height) : auto,
        }}
        srcDoc={
          '<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/answers.css"></head><body style="margin:0"></body></html>'
        }
        onLoad={(e) => mount(e.currentTarget.contentDocument.body)}
      />
      {body &&
        createPortal(
          <div className="oi-sdk agy-openui-html-content" data-theme={theme}>
            {children}
          </div>,
          body,
        )}
    </>
  );
}
export function HtmlInput(p) {
  const { type, defaultValue, min, max, step, disabled, readOnly, id } = p;
  const [value, set] = useState(
    String(defaultValue ?? (type === "color" ? "#000000" : "")),
  );
  const uid = useId();
  if (disabled || readOnly || p.required || p.minLength || p.maxLength)
    return <input {...p} />;
  if (
    type === "time" &&
    !min &&
    !max &&
    !step &&
    (!value || /^\d\d:\d\d$/.test(value))
  )
    return (
      <Editor
        id={id}
        timeInput
        value={value}
        change={(e) => set(e.currentTarget.value)}
        blur={() => {}}
      />
    );
  if (type === "date" && (!min || !max || min < max))
    return (
      <DatePicker
        id={id || uid}
        value={date(value) || null}
        min={date(min)}
        max={date(max)}
        clearable
        onChange={(d) => set(d?.toISODate() || "")}
        triggerDateFormat="yyyy/MM/dd"
      />
    );
  if (type === "color")
    return (
      <Editor
        id={id}
        colorInput
        value={value}
        change={(e) => set(e.currentTarget.value)}
        blur={() => {}}
      />
    );
  const low = Number(min ?? 0),
    high = Number(max ?? 100);
  if (type === "range" && low < high && (!step || Number(step) > 0)) {
    const v = value === "" ? (low + high) / 2 : Number(value);
    return (
      <Range.Root
        className="oi-range"
        min={low}
        max={high}
        step={Number(step) || 1}
        value={[Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : low]}
        onValueChange={([n]) => set(String(n))}
      >
        <Range.Track>
          <Range.Range />
        </Range.Track>
        <Range.Thumb id={id} aria-label={p["aria-label"] || p.title || "値"} />
      </Range.Root>
    );
  }
  if (type === "checkbox")
    return (
      <Checkbox
        id={id}
        data-checkbox-shape={p["data-checkbox-shape"]}
        defaultChecked={p.defaultChecked}
      />
    );
  if (["text", "email", "search", "number"].includes(type))
    return <Input {...p} />;
  return <input {...p} />;
}

export * from "./chat.jsx";

export { RouteDetails, RouteLookup, mapCredits } from "./walking.jsx";
export { useTravelRoute } from "./route-engine.jsx";
export { paintMap } from "./map-colors.js";

export { MapControls } from "./map-controls.jsx";

export { MapChatLayout, MapChatMessage, MapChatComposer, useMapExpansion, MapChatComposerSlot, useMapDialog } from "./map-chat.jsx";

export { useMapResults, MapOpenNowFilter, ExpandedMapResults } from "./map-results.jsx";

export { SvgMapCredits } from "./walking.jsx";
export {useSvgMapFrame,mapFitPadding} from "./map-frame.jsx";

export {AnswerBox} from "./box-view.jsx";

export * from './batch/layout.jsx';
export * from './batch/structure.jsx';
export * from './batch/controls.jsx';
export * from './batch/drawing.jsx';
