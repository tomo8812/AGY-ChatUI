import React, { createContext, useContext, useId, useState } from "react";
import {
  BUTTON_SIZES,
  BUTTON_VARIANTS,
  CONTROL_SIZES,
  normalizeEnum,
  type ButtonSize,
  type ButtonVariant,
  type ControlSize,
} from "../shared/normalize";


function mergeClassName(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

/* ==================== Button ==================== */

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  children?: React.ReactNode;
  variant?: ButtonVariant | (string & {});
  color?:
    | "primary"
    | "secondary"
    | "success"
    | "warning"
    | "danger"
    | "info"
    | "discovery"
    | (string & {});
  size?: ButtonSize | (string & {});
  pill?: boolean;
  block?: boolean;
  fullWidth?: boolean;
  loading?: boolean;
  loadingIndicator?: React.ReactNode;
}

export function Button({
  children,
  variant = "solid",
  color = "primary",
  size = "lg",
  pill = true,
  block = false,
  fullWidth = false,
  disabled = false,
  loading = false,
  loadingIndicator,
  type = "button",
  className,
  ...rest
}: ButtonProps) {
  const normalizedVariant = normalizeEnum(variant, BUTTON_VARIANTS, "solid") ?? "solid";
  const normalizedSize = normalizeEnum(size, BUTTON_SIZES, "lg") ?? "lg";
  const normalizedColor = color && color.trim() ? color.trim() : "primary";
  const isBlock = block || fullWidth;
  const isDisabled = disabled || loading;

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-disabled={isDisabled ? "true" : undefined}
      tabIndex={isDisabled ? -1 : rest.tabIndex}
      data-agy-batch="controls"
      data-d-component="button"
      data-color={normalizedColor}
      data-variant={normalizedVariant}
      data-size={normalizedSize}
      data-pill={pill ? "" : undefined}
      data-block={isBlock ? "" : undefined}
      data-d-block={isBlock ? "" : undefined}
      data-disabled={disabled && !loading ? "" : undefined}
      data-loading={loading ? "" : undefined}
      className={mergeClassName("dil-button", className)}
      {...rest}
    >
      {loading ? (
        <span className="dil-button-spinner" aria-hidden="true">
          {loadingIndicator ?? <span className="dil-button-spinner-ring" />}
        </span>
      ) : null}
      <span className="dil-button-content">{children}</span>
    </button>
  );
}

/* ==================== Checkbox ==================== */

export interface CheckboxProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: React.ReactNode;
  name?: string;
  value?: string;
  required?: boolean;
}

export function Checkbox({
  checked: controlledChecked,
  defaultChecked = false,
  onChange,
  label,
  disabled = false,
  name,
  value = "on",
  required = false,
  id: providedId,
  className,
  onClick,
  ...rest
}: CheckboxProps) {
  const generatedId = useId();
  const id = providedId ?? generatedId;
  const [uncontrolledChecked, setUncontrolledChecked] = useState(defaultChecked);
  const isControlled = controlledChecked !== undefined;
  const checked = isControlled ? controlledChecked : uncontrolledChecked;

  const toggle = () => {
    if (disabled) return;
    const next = !checked;
    if (!isControlled) {
      setUncontrolledChecked(next);
    }
    onChange?.(next);
  };

  const buttonEl = (
    <button
      type="button"
      role="checkbox"
      id={id}
      aria-checked={checked}
      aria-required={required || undefined}
      data-state={checked ? "checked" : "unchecked"}
      data-disabled={disabled ? "" : undefined}
      data-agy-batch="controls"
      data-d-component="checkbox"
      disabled={disabled}
      value={value}
      className={mergeClassName("dil-checkbox", className)}
      onClick={(e) => {
        toggle();
        onClick?.(e);
      }}
      {...rest}
    >
      {checked ? (
        <span
          data-state="checked"
          className="dil-checkbox-indicator"
          style={{ pointerEvents: "none" }}
        >
          <svg viewBox="0 0 12 12" width="10" height="10" fill="none" aria-hidden="true">
            <path
              d="M2.25 6.25L4.75 8.75L9.75 3.25"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      ) : null}
    </button>
  );

  if (label === undefined || label === null) {
    return (
      <>
        {buttonEl}
        {name ? (
          <input
            type="checkbox"
            name={name}
            value={value}
            checked={checked}
            disabled={disabled}
            required={required}
            readOnly
            tabIndex={-1}
            aria-hidden="true"
            className="dil-sr-only"
          />
        ) : null}
      </>
    );
  }

  return (
    <div
      className="dil-checkbox-field"
      data-has-label=""
      data-orientation="left"
      data-disabled={disabled ? "" : undefined}
    >
      {buttonEl}
      <label htmlFor={id} className="dil-checkbox-label">
        {label}
      </label>
      {name ? (
        <input
          type="checkbox"
          name={name}
          value={value}
          checked={checked}
          disabled={disabled}
          required={required}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          className="dil-sr-only"
        />
      ) : null}
    </div>
  );
}

/* ==================== RadioGroup & Radio ==================== */

interface RadioGroupContextValue {
  value: string | undefined;
  select: (nextValue: string) => void;
  disabled: boolean;
  name: string;
  tabStop: string | undefined;
}

const RadioGroupContext = createContext<RadioGroupContextValue | null>(null);

export interface RadioGroupProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> {
  children?: React.ReactNode;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  direction?: "row" | "col" | "horizontal" | "vertical";
  disabled?: boolean;
  required?: boolean;
  name?: string;
}

export function RadioGroup({
  children,
  value: controlledValue,
  defaultValue,
  onChange,
  direction = "row",
  disabled = false,
  required = false,
  name: providedName,
  className,
  style,
  "aria-label": ariaLabel = "Options",
  ...rest
}: RadioGroupProps) {
  const generatedName = useId();
  const name = providedName ?? generatedName;
  const [uncontrolledValue, setUncontrolledValue] = useState<string | undefined>(defaultValue);
  const isControlled = controlledValue !== undefined;
  const currentValue = isControlled ? controlledValue : uncontrolledValue;

  // Options may be empty, disabled, or a stale value may not appear in
  // the new option list. Keep one reachable tab stop in every enabled set.
  const available = React.Children.toArray(children)
    .filter((c): c is React.ReactElement<RadioProps> => React.isValidElement<RadioProps>(c) && !c.props.disabled);
  const tabStop=(available.find(c=>c.props.value===currentValue)??available[0])?.props.value;
  const normalizedDir = direction === "vertical" || direction === "col" ? "col" : "row";

  const select = (nextValue: string) => {
    if (disabled) return;
    if (!isControlled) {
      setUncontrolledValue(nextValue);
    }
    onChange?.(nextValue);
  };

  return (
    <RadioGroupContext.Provider value={{ value: currentValue, select, disabled, name, tabStop }}>
      <div
        role="radiogroup"
        aria-required={required ? "true" : "false"}
        aria-label={ariaLabel}
        data-agy-batch="controls"
      data-d-component="radio-group"
        data-direction={normalizedDir}
        data-spacing="default"
        data-disabled={disabled ? "" : undefined}
        onKeyDown={groupKeys}
        className={mergeClassName("dil-radio-group", className)}
        style={{ outline: "none", ...style }}
        {...rest}
      >
        {children}
      </div>
    </RadioGroupContext.Provider>
  );
}

export interface RadioProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  value: string;
  children?: React.ReactNode;
  label?: React.ReactNode;
  disabled?: boolean;
}

export function Radio({
  value,
  children,
  label,
  disabled = false,
  className,
  ...rest
}: RadioProps) {
  const ctx = useContext(RadioGroupContext);
  const generatedId = useId();
  const id = `${value}-${generatedId}`;
  const isDisabled = Boolean(disabled || ctx?.disabled);
  const isChecked = ctx?.value === value;

  const handleSelect = () => {
    if (isDisabled || !ctx) return;
    ctx.select(value);
  };

  return (
    <div
      data-agy-batch="controls"
      data-d-component="radio"
      className={mergeClassName("dil-radio", className)}
      {...rest}
    >
      <label
        htmlFor={id}
        className="dil-radio-label"
        data-spacing="default"
        data-disabled={isDisabled ? "" : undefined}
      >
        <div className="dil-radio-control">
          <button
            type="button"
            role="radio"
            id={id}
            aria-checked={isChecked}
            data-state={isChecked ? "checked" : "unchecked"}
            data-disabled={isDisabled ? "" : undefined}
            value={value}
            disabled={isDisabled}
            tabIndex={isDisabled || ctx?.tabStop!==value ? -1 : 0}
            className="dil-radio-button"
            onClick={handleSelect}
          >
            {isChecked ? <span className="dil-radio-dot" aria-hidden="true" /> : null}
          </button>
        </div>
        <span className="dil-radio-text">{children ?? label}</span>
      </label>
    </div>
  );
}

/* ==================== SegmentedControl ==================== */

export interface SegmentedControlOption {
  value: string;
  label: React.ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> {
  options: SegmentedControlOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  size?: ControlSize | (string & {});
  variant?: ButtonVariant | (string & {});
  pill?: boolean;
  disabled?: boolean;
}

export function SegmentedControl({
  options,
  value: controlledValue,
  defaultValue,
  onChange,
  size = "lg",
  variant = "ghost",
  pill = true,
  disabled = false,
  className,
  "aria-label": ariaLabel = "Options",
  ...rest
}: SegmentedControlProps) {
  const [uncontrolledValue, setUncontrolledValue] = useState<string | undefined>(defaultValue);
  const isControlled = controlledValue !== undefined;
  const currentValue = isControlled ? controlledValue : uncontrolledValue;

  const normalizedSize = normalizeEnum(size, CONTROL_SIZES, "lg") ?? "lg";
  const normalizedVariant = normalizeEnum(variant, BUTTON_VARIANTS, "ghost") ?? "ghost";

  const handleSelect = (opt: SegmentedControlOption) => {
    if (disabled || opt.disabled) return;
    if (!isControlled) {
      setUncontrolledValue(opt.value);
    }
    onChange?.(opt.value);
  };

  return (
    <div
      data-agy-batch="controls"
      data-d-component="segmented-control"
      className={mergeClassName("dil-segmented-control", className)}
      {...rest}
    >
      <div
        dir="ltr"
        role="radiogroup"
        aria-label={ariaLabel}
        data-pill={pill ? "" : undefined}
        data-variant={normalizedVariant}
        data-size={normalizedSize}
        data-disabled={disabled ? "" : undefined}
        onKeyDown={groupKeys}
        className="dil-segmented-group"
        style={{ outline: "none" }}
      >
        {options.map((opt) => {
          const isSelected = currentValue === opt.value;
          const isOptDisabled = Boolean(disabled || opt.disabled);
          const accessibleLabel =
            opt.ariaLabel ?? (typeof opt.label === "string" ? opt.label : opt.value);

          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={isSelected}
              aria-label={accessibleLabel}
              data-agy-batch="controls"
      data-d-component="segmented-control-option"
              data-state={isSelected ? "on" : "off"}
              data-disabled={isOptDisabled ? "" : undefined}
              disabled={isOptDisabled}
              tabIndex={isOptDisabled || (options.some(o => !o.disabled && o.value === currentValue) ? !isSelected : opt !== options.find(o=>!o.disabled)) ? -1 : 0}
              className="dil-segmented-option"
              onClick={() => handleSelect(opt)}
            >
              <span className="dil-segmented-option-label">{opt.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}


function groupKeys(e: React.KeyboardEvent<HTMLDivElement>){
  const keys=['ArrowDown','ArrowRight','ArrowUp','ArrowLeft','Home','End'];
  if(!keys.includes(e.key)) return;
  const radios=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)'));
  const current=radios.indexOf(e.target as HTMLButtonElement);
  if(current<0||!radios.length)return;
  const n=e.key==='Home'?0:e.key==='End'?radios.length-1:(current+(keys.indexOf(e.key)<2?1:-1)+radios.length)%radios.length;
  e.preventDefault();radios[n]!.focus();radios[n]!.click();
}
