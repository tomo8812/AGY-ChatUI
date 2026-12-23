import React, {useState} from "react";
import {
  CONTROL_SIZES,
  normalizeEnum,
  normalizeNonNegativeInt,
  normalizeNonNegativeLength,
  normalizePositiveInt,
  type ControlSize,
  type CssLengthInput,
} from "../shared/normalize";


function mergeClassName(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

/* ==================== Input ==================== */

const INPUT_TYPES = ["text", "number", "email", "url", "password", "search"] as const;
export type InputType = (typeof INPUT_TYPES)[number];

export interface InputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size" | "onChange" | "type"> {
  type?: InputType | (string & {});
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, event: React.ChangeEvent<HTMLInputElement>) => void;
  size?: ControlSize | (string & {});
  variant?: "outline" | "soft" | (string & {});
  pill?: boolean;
  error?: boolean;
  startIcon?: React.ReactNode;
  endIcon?: React.ReactNode;
}

export function Input({
  type = "text",
  value: controlledValue,
  defaultValue,
  onChange,
  size = "xl",
  variant = "outline",
  pill = true,
  error = false,
  disabled = false,
  readOnly = false,
  startIcon,
  endIcon,
  minLength,
  maxLength,
  className,
  style,
  onFocus,
  onBlur,
  ...rest
}: InputProps) {
  const [focused, setFocused] = useState(false);
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue ?? "");
  const isControlled = controlledValue !== undefined;
  const currentValue = isControlled ? controlledValue : uncontrolledValue;

  const normalizedType = normalizeEnum(type, INPUT_TYPES, "text") ?? "text";
  const normalizedSize = normalizeEnum(size, CONTROL_SIZES, "xl") ?? "xl";
  const normalizedVariant = variant === "soft" ? "soft" : "outline";
  const safeMinLength = normalizeNonNegativeInt(minLength);
  const safeMaxLength = normalizeNonNegativeInt(maxLength);
  const isPassword = normalizedType === "password";

  return (
    <div
      className={mergeClassName("dil-input-wrapper", className)}
      data-agy-batch="controls"
      data-w-component=""
      data-variant={normalizedVariant}
      data-size={normalizedSize}
      data-focused={focused ? "true" : "false"}
      data-pill={pill ? "" : undefined}
      data-invalid={error ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
      style={style}
    >
      {startIcon ? <span className="dil-input-affix">{startIcon}</span> : null}
      <input
        data-agy-batch="controls"
      data-d-component="input"
        data-lpignore={isPassword ? undefined : "true"}
        data-1p-ignore={isPassword ? undefined : "true"}
        type={normalizedType}
        value={currentValue}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={error || undefined}
        minLength={safeMinLength}
        maxLength={safeMaxLength}
        className="dil-input"
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        onChange={(e) => {
          if (!isControlled) {
            setUncontrolledValue(e.target.value);
          }
          onChange?.(e.target.value, e);
        }}
        {...rest}
      />
      {endIcon ? <span className="dil-input-affix">{endIcon}</span> : null}
    </div>
  );
}

/* ==================== Textarea ==================== */

export interface TextareaProps
  extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange"> {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, event: React.ChangeEvent<HTMLTextAreaElement>) => void;
  rows?: number;
  height?: CssLengthInput;
  resize?: "none" | "vertical" | "horizontal" | "both";
  error?: boolean;
}

export function Textarea({
  value: controlledValue,
  defaultValue,
  onChange,
  rows = 3,
  height,
  resize,
  maxLength,
  minLength,
  error = false,
  disabled = false,
  readOnly = false,
  className,
  style,
  ...rest
}: TextareaProps) {
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue ?? "");
  const isControlled = controlledValue !== undefined;
  const currentValue = isControlled ? controlledValue : uncontrolledValue;

  const safeRows = normalizePositiveInt(rows, 3);
  const safeHeight = normalizeNonNegativeLength(height);
  const safeMinLength = normalizeNonNegativeInt(minLength);
  const safeMaxLength = normalizeNonNegativeInt(maxLength);

  const mergedStyle: React.CSSProperties = {
    ...(safeHeight !== undefined ? { height: safeHeight } : {}),
    ...(resize !== undefined ? { resize } : {}),
    ...style,
  };

  return (
    <textarea
      data-agy-batch="controls"
      data-d-component="textarea"
      data-lpignore="true"
      data-1p-ignore="true"
      data-invalid={error ? "" : undefined}
      rows={safeRows}
      value={currentValue}
      disabled={disabled}
      readOnly={readOnly}
      aria-invalid={error || undefined}
      minLength={safeMinLength}
      maxLength={safeMaxLength}
      className={mergeClassName("dil-textarea", className)}
      style={Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined}
      onChange={(e) => {
        if (!isControlled) {
          setUncontrolledValue(e.target.value);
        }
        onChange?.(e.target.value, e);
      }}
      {...rest}
    />
  );
}

/* ==================== Form ==================== */

export interface FormProps
  extends Omit<React.FormHTMLAttributes<HTMLFormElement>, "onSubmit"> {
  children?: React.ReactNode;
  direction?: "col" | "row" | "vertical" | "horizontal";
  gap?: CssLengthInput;
  onSubmit?: (
    values: Record<string, FormDataEntryValue>,
    event: React.FormEvent<HTMLFormElement>,
  ) => void;
}

export function Form({
  children,
  direction = "col",
  gap,
  onSubmit,
  className,
  style,
  ...rest
}: FormProps) {
  const normalizedDir = direction === "row" || direction === "horizontal" ? "row" : "col";
  const hasExplicitGap = gap !== undefined && gap !== null;
  const normalizedGap = normalizeNonNegativeLength(gap);

  const mergedStyle: React.CSSProperties = {
    ...(normalizedGap !== undefined ? { gap: normalizedGap } : {}),
    ...style,
  };

  return (
    <form
      data-agy-batch="controls"
      data-d-component="form"
      data-d-direction={normalizedDir}
      data-d-auto-spacing={hasExplicitGap ? undefined : ""}
      className={mergeClassName("dil-form agy-batch-layout", className)}
      style={Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (!onSubmit) return;
        const formData = new FormData(e.currentTarget);
        const values: Record<string, FormDataEntryValue> = {};
        formData.forEach((v, k) => {
          values[k] = v;
        });
        onSubmit?.(values, e);
      }}
      {...rest}
    >
      {children}
    </form>
  );
}
