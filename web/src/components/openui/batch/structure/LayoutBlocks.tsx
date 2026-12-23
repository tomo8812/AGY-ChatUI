import React from "react";
import {
  CAROUSEL_SNAP_VALUES,
  POPOVER_ALIGNS,
  POPOVER_SIDES,
  TABLE_ALIGN_VALUES,
  normalizeEnum,
  normalizeNonNegativeLength,
  normalizeRadius,
  normalizeSurfaceColor,
  type CarouselSnap,
  type CssLengthInput,
  type PopoverAlign,
  type PopoverSide,
  type TableAlign,
} from "../shared/normalize";


function mergeClassName(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

/* ==================== Blockquote ==================== */

export interface BlockquoteProps extends React.BlockquoteHTMLAttributes<HTMLQuoteElement> {
  children?: React.ReactNode;
}

export function Blockquote({ children, className, ...rest }: BlockquoteProps) {
  return (
    <blockquote
      data-agy-batch="structure" data-d-component="blockquote"
      className={mergeClassName("dil-blockquote", className)}
      {...rest}
    >
      {children}
    </blockquote>
  );
}

/* ==================== Pressable ==================== */

export interface PressableProps extends React.HTMLAttributes<HTMLElement> {
  children?: React.ReactNode;
  disabled?: boolean;
  type?: "button" | "submit" | "reset";
  nestedControls?: boolean;
  padding?: CssLengthInput;
  background?: string;
  radius?: CssLengthInput;
  border?: boolean | string;
}

export function Pressable({
  children,
  padding,
  nestedControls = false,
  background,
  radius,
  border,
  disabled = false,
  className,
  style,
  type = "button",
  ...rest
}: PressableProps) {
  const normalizedPadding = normalizeNonNegativeLength(padding);
  const normalizedBg = normalizeSurfaceColor(background);
  const normalizedRadius = normalizeRadius(radius);

  const mergedStyle = {
    ...(normalizedPadding !== undefined
      ? {
          "--w-box-gutter-block-start": normalizedPadding,
          "--w-box-gutter-block-end": normalizedPadding,
          "--w-box-gutter-inline-start": normalizedPadding,
          "--w-box-gutter-inline-end": normalizedPadding,
          paddingBlock: normalizedPadding,
          paddingInline: normalizedPadding,
        }
      : {}),
    ...(normalizedBg !== undefined
      ? {
          "--smoothing-background-color": normalizedBg,
          backgroundColor: normalizedBg,
        }
      : {}),
    ...(normalizedRadius !== undefined ? { borderRadius: normalizedRadius } : {}),
    ...(border
      ? { border: typeof border === "string" ? border : "1px solid var(--color-border)" }
      : {}),
    ...style,
  } as React.CSSProperties;

  const Tag = nestedControls ? "div" : "button";
  return (
    <Tag
      type={nestedControls ? undefined : type}
      role={nestedControls ? "button" : undefined}
      tabIndex={nestedControls ? (disabled ? -1 : 0) : undefined}
      disabled={nestedControls ? undefined : disabled}
      aria-disabled={disabled || undefined}
      data-agy-batch="structure" data-d-component="pressable"
      data-d-direction="col"
      data-d-auto-spacing=""
      data-d-has-border={border ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
      className={mergeClassName("dil-pressable", className)}
      style={Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined}
      {...rest}
    >
      {children}
    </Tag>
  );
}

/* ==================== Carousel / CarouselItem ==================== */

export interface CarouselProps extends React.HTMLAttributes<HTMLDivElement> {
  children?: React.ReactNode;
  gap?: CssLengthInput;
  snap?: CarouselSnap | (string & {});
}

export function Carousel({
  children,
  gap,
  snap = "proximity",
  className,
  style,
  "aria-label": ariaLabel = "カルーセル",
  ...rest
}: CarouselProps) {
  const normalizedSnap = normalizeEnum(snap, CAROUSEL_SNAP_VALUES, "proximity") ?? "proximity";
  const normalizedGap =
    normalizeNonNegativeLength(gap) ?? "calc(var(--spacing, 0.25rem) * 2)";

  const mergedStyle: React.CSSProperties = {
    gap: normalizedGap,
    ...style,
  };

  return (
    <div
      tabIndex={0}
      onKeyDown={e=>{
        if(e.target!==e.currentTarget || (e.key!=="ArrowLeft" && e.key!=="ArrowRight"))return;
        const rail=e.currentTarget, sign=e.key==="ArrowRight"?1:-1;
        const pos=rail.getBoundingClientRect().left;
        const starts=Array.from(rail.children,c=>c.getBoundingClientRect().left-pos);
        const step=sign===1?starts.find(x=>x>1):starts.filter(x=>x< -1).pop();
        if(step!=null){rail.scrollBy({left:step,behavior:"auto"});e.preventDefault();}
      }}
      role="list"
      aria-label={ariaLabel}
      data-agy-batch="structure" data-d-component="carousel"
      data-d-snap={normalizedSnap}
      className={mergeClassName("dil-carousel", className)}
      style={mergedStyle}
      {...rest}
    >
      {children}
    </div>
  );
}

export interface CarouselItemProps extends React.HTMLAttributes<HTMLDivElement> {
  children?: React.ReactNode;
  width?: CssLengthInput;
  snapAlign?: TableAlign | (string & {});
  variant?: "none" | "surface" | (string & {});
}

export function CarouselItem({
  children,
  width,
  snapAlign = "start",
  variant = "none",
  className,
  style,
  ...rest
}: CarouselItemProps) {
  const normalizedWidth = normalizeNonNegativeLength(width);
  const normalizedSnapAlign = normalizeEnum(snapAlign, TABLE_ALIGN_VALUES, "start") ?? "start";

  const mergedStyle: React.CSSProperties = {
    flex: "0 0 auto",
    ...(normalizedWidth !== undefined
      ? { minWidth: normalizedWidth, width: normalizedWidth }
      : {}),
    ...style,
  };

  return (
    <div
      role="listitem"
      data-d-component="carousel-item"
      data-d-direction="col"
      data-d-auto-spacing=""
      data-d-snap-align={normalizedSnapAlign}
      data-d-variant={variant}
      className={mergeClassName("dil-carousel-item", className)}
      style={mergedStyle}
      {...rest}
    >
      {children}
    </div>
  );
}
