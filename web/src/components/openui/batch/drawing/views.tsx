import React, { useEffect, useRef, useState } from "react";
import { resolveIcon, type IconName } from "./icons";
import {
  extractUrlDisplayLabel,
  extractViewBoxAspectRatio,
  normalizeIconColor,
  normalizeIconSize,
  normalizeNonNegativeLength,
  type CssLengthInput,
} from "../shared/normalize";
import "./drawing.css";

function mergeClassName(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

async function copyTextSafely(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Ignore clipboard API failure in restricted contexts
  }
  return false;
}

function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearTimeout(timer.current); }; }, []);
  return [copied, async (text:string, onCopy?: (text:string)=>void) => {
    if (!(await copyTextSafely(text)) || !mounted.current) return;
    onCopy?.(text); setCopied(true); clearTimeout(timer.current);
    timer.current = setTimeout(()=>setCopied(false),1500);
  }] as const;
}

/* ==================== Icon ==================== */

export interface IconProps extends Omit<React.SVGProps<SVGSVGElement>, "color"> {
  name: IconName | (string & {});
  size?: "xs" | "sm" | "md" | "lg" | "xl" | CssLengthInput;
  color?:
    | "default"
    | "primary"
    | "secondary"
    | "tertiary"
    | "info"
    | "success"
    | "warning"
    | "danger"
    | "discovery"
    | "pink"
    | (string & {});
}

export function Icon({ name, size, color, className, style, ...rest }: IconProps) {
  const Glyph = resolveIcon(name);
  const normalizedSize = normalizeIconSize(typeof size === "string" && ["xs","sm","md","lg","xl"].includes(size) ? size : undefined);
  const normalizedColor = normalizeIconColor(typeof color==="string" ? color : undefined);

  const mergedStyle: React.CSSProperties = {
    ...(normalizedColor !== undefined ? { color: normalizedColor } : {}),
    ...(normalizedSize.width !== undefined ? { width: normalizedSize.width } : {}),
    ...(normalizedSize.height !== undefined ? { height: normalizedSize.height } : {}),
    display: "inline-block",
    verticalAlign: normalizedSize.verticalAlign,
    ...style,
  };

  return (
    <Glyph
      size="1em"
      aria-hidden={rest["aria-label"] ? undefined : "true"}
      data-agy-batch="drawing" data-d-component="icon"
      data-d-inline=""
      className={mergeClassName("dil-icon", className)}
      style={mergedStyle}
      {...rest}
    />
  );
}

/* ==================== SVG ==================== */

export interface SVGProps extends Omit<React.SVGProps<SVGSVGElement>, "width" | "height"> {
  children?: React.ReactNode;
  width?: CssLengthInput;
  height?: CssLengthInput;
  viewBox?: string;
  preserveAspectRatio?: string;
}

export function SVG({
  children,
  width,
  height,
  viewBox = "0 0 40 40",
  preserveAspectRatio,
  className,
  style,
  ...rest
}: SVGProps) {
  const hasWidthProp = width !== undefined && width !== null;
  const normalizedWidth = hasWidthProp ? normalizeNonNegativeLength(typeof width==="number"||typeof width==="string"?width:undefined) : "100%";
  const normalizedHeight = normalizeNonNegativeLength(typeof height==="number"||typeof height==="string"?height:undefined);
  const aspectRatio = extractViewBoxAspectRatio(viewBox);

  const mergedStyle: React.CSSProperties = {
    ...(aspectRatio ? { aspectRatio } : {}),
    color: "var(--color-text-prose)",
    ...(normalizedWidth !== undefined ? { width: normalizedWidth } : {}),
    ...(normalizedHeight !== undefined ? { height: normalizedHeight } : {}),
    ...style,
  };

  return (
    <svg
      data-agy-batch="drawing" data-d-component="svg"
      viewBox={viewBox}
      preserveAspectRatio={preserveAspectRatio}
      fill="currentColor"
      className={mergeClassName("dil-svg", className)}
      style={mergedStyle}
      {...rest}
    >
      {children}
    </svg>
  );
}

/* ==================== CodeBlock ==================== */

export interface CodeBlockProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onCopy"> {
  code?: string;
  children?: React.ReactNode;
  language?: string;
  title?: string;
  showLineNumbers?: boolean;
  wrap?: boolean;
  copyable?: boolean;
  onCopy?: (code: string) => void;
}

export function CodeBlock({
  code,
  children,
  language,
  title,
  showLineNumbers = false,
  wrap = false,
  copyable = true,
  onCopy,
  className,
  ...rest
}: CodeBlockProps) {
  const [copied, copy] = useCopyFeedback();
  const codeText = typeof code==="string" ? code : typeof children==="string" ? children : "";
  const lines = showLineNumbers ? codeText.split("\n") : [];

  const handleCopy = () => {
    void copy(codeText, onCopy);
  };

  return (
    <div
      data-agy-batch="drawing" data-d-component="code-block"
      data-language={language || undefined}
      data-wrap={wrap ? "" : undefined}
      className={mergeClassName("dil-code-block", className)}
      {...rest}
    >
      {title || language || copyable ? (
        <div className="dil-code-block-header">
          <span className="dil-code-block-meta">{title ?? language ?? "code"}</span>
          {copyable ? (
            <button
              type="button"
              className="dil-code-block-copy"
              onClick={handleCopy}
              aria-label="コードをコピー"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          ) : null}
        </div>
      ) : null}

      <pre className="dil-code-block-pre">
        <code className="dil-code-block-code" data-d-component="code">
          {showLineNumbers
            ? lines.map((line, index) => (
                <span key={index} className="dil-code-line">
                  <span className="dil-code-line-no" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span className="dil-code-line-text">{line}</span>
                </span>
              ))
            : code !== undefined
              ? code
              : children}
        </code>
      </pre>
    </div>
  );
}

/* ==================== WritingBlock ==================== */

export interface WritingBlockProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "onCopy"> {
  title?: string;
  value?: string;
  defaultValue?: string;
  children?: React.ReactNode;
  editable?: boolean;
  copyable?: boolean;
  onChange?: (value: string) => void;
  onCopy?: (value: string) => void;
}

export function WritingBlock({
  title,
  value: controlledValue,
  defaultValue,
  children,
  editable = false,
  copyable = true,
  onChange,
  onCopy,
  className,
  ...rest
}: WritingBlockProps) {
  const initialText =
    defaultValue ?? (typeof children === "string" ? children : "");
  const [uncontrolledValue, setUncontrolledValue] = useState(initialText);
  const [copied, copy] = useCopyFeedback();

  const isControlled = controlledValue !== undefined;
  const [edited,setEdited] = useState(false);
  // The streamed source remains live until the reader explicitly edits a local draft.
  const textValue = isControlled ? controlledValue : edited ? uncontrolledValue : initialText;

  const handleCopy = () => {
    void copy(textValue, onCopy);
  };

  return (
    <div
      data-agy-batch="drawing" data-d-component="writing-block"
      data-editable={editable ? "" : undefined}
      className={mergeClassName("dil-writing-block", className)}
      {...rest}
    >
      {title || copyable ? (
        <div className="dil-writing-block-header">
          <span className="dil-writing-block-title">{title ?? ""}</span>
          {copyable ? (
            <button
              type="button"
              className="dil-code-block-copy"
              onClick={handleCopy}
              aria-label="本文をコピー"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="dil-writing-block-body">
        {editable ? (
          <textarea
            aria-label={title ?? "WritingBlock"}
            className="dil-writing-block-editor"
            value={textValue}
            rows={4}
            onChange={(e) => {
              if (!isControlled) {
                setEdited(true); setUncontrolledValue(e.target.value);
              }
              onChange?.(e.target.value);
            }}
          />
        ) : children !== undefined && controlledValue === undefined ? (
          children
        ) : (
          <div className="dil-writing-block-text">{textValue}</div>
        )}
      </div>
    </div>
  );
}

// URL input must never authorize a new transport in a rendered answer.
export function isWebUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:"; } catch { return false; }
}
/* ==================== Link ==================== */

export interface LinkProps extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "color"> {
  href: string;
  children?: React.ReactNode;
  color?: string;
  external?: boolean;
  underline?: "dotted" | "solid" | "none";
}

export function Link({
  href,
  children,
  color,
  external = true,
  underline = "dotted",
  target,
  rel,
  className,
  style,
  ...rest
}: LinkProps) {
  if (!isWebUrl(href)) return <span>{children}</span>;
  const normalizedColor = normalizeIconColor(typeof color==="string" ? color : undefined);
  const displayContent =
    children !== undefined && children !== null && children !== ""
      ? children
      : extractUrlDisplayLabel(href);

  const decorationAttr =
    underline === "dotted"
      ? "underline-dotted"
      : underline === "solid"
        ? "underline"
        : "none";

  return (
    <a
      data-agy-batch="drawing" data-d-component="link"
      href={href}
      target={target ?? (external ? "_blank" : undefined)}
      rel={rel ?? (external ? "noopener noreferrer" : undefined)}
      className={mergeClassName("dil-link", className)}
      style={{ ...(normalizedColor ? { color: normalizedColor } : {}), ...style }}
      {...rest}
    >
      <span
        data-d-inline=""
        data-d-text-decoration={decorationAttr}
        className="dil-link-text"
      >
        {displayContent}
      </span>
    </a>
  );
}
