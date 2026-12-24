import { css } from "@openuidev/react-components";
import { tokens } from "../../shared/tokens";

export const THUMB = "var(--_openui-intelligent-slider-thumb-size, 18px)";

export const names = {
  root: "openui-intelligent-slider",
  head: "openui-intelligent-slider-head",
  label: "openui-intelligent-slider-label",
  output: "openui-intelligent-slider-output",
  range: "openui-intelligent-slider-range",
  marks: "openui-intelligent-slider-marks",
  mark: "openui-intelligent-slider-mark",
} as const;

/** A 24px pill track with an 18px thumb inside a 40px hit area. */
export const sliderStyles = {
  root: css`
    font-variation-settings: normal;
    --_openui-intelligent-slider-thumb-size: 18px;
    display: flex;
    flex-direction: column;
    min-width: 0;
  `,
  head: css`
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
    line-height: 1.4;
  `,
  label: css`
    color: ${tokens.ink};
    overflow-wrap: anywhere;
  `,
  output: css`
    color: ${tokens.ink};
    font-size: 12px;
    font-weight: 560;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  `,
  range: css`
    box-sizing: border-box;
    appearance: none;
    -webkit-appearance: none;
    display: block;
    width: 100%;
    min-width: 0;
    height: 40px;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    &::-webkit-slider-runnable-track {
      height: 24px;
      border: 3px solid transparent;
      border-radius: 999px;
      background: ${tokens.rangeTrack};
    }
    &::-webkit-slider-thumb {
      appearance: none;
      -webkit-appearance: none;
      width: ${THUMB};
      height: ${THUMB};
      margin: 0;
      border: 0;
      border-radius: 50%;
      background: ${tokens.rangeThumb};
    }
    &::-moz-range-track {
      height: 24px;
      border-radius: 999px;
      background: ${tokens.rangeTrack};
    }
    &::-moz-range-thumb {
      width: ${THUMB};
      height: ${THUMB};
      border: 0;
      border-radius: 50%;
      background: ${tokens.rangeThumb};
    }
    &::-moz-range-progress {
      background: transparent;
    }
    &:focus-visible {
      outline: 2px solid ${tokens.focus};
      outline-offset: 2px;
      border-radius: 12px;
    }
  `,
  // The native input paints its own inset track and thumb, rather than
  // rendering another track underneath an invisible interactive control.
  richRange: css`
    --rich-range-thumb: 22px;
    --rich-range-track-ink: color-mix(in srgb,var(--text-secondary) 61%,var(--bg-surface));
    --rich-range-fill-ink: var(--control-active-edge);
    --rich-range-thumb-ink: var(--control-active-edge);
    appearance: none;
    -webkit-appearance: none;
    display: block;
    grid-area: range;
    inline-size: 100%;
    min-inline-size: var(--rich-range-thumb);
    block-size: 36px;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 999px;
    /* Rounded caps on the actual native input keep the original 6px
       rail and progress silhouette without decorative DOM. Background
       position percentages refer to the free space after the 6px cap. */
    --rich-fill-width: calc((100% - var(--rich-range-thumb)) * var(--rich-range-progress));
    --rich-cap-width: min(6px, var(--rich-fill-width));
    background:
      radial-gradient(ellipse closest-side,var(--rich-range-fill-ink) 98%,transparent) left 11px center / var(--rich-cap-width) 6px no-repeat,
      radial-gradient(ellipse closest-side,var(--rich-range-fill-ink) 98%,transparent) left calc(11px + max(0px,(100% - 16px)*var(--rich-range-progress) - 6px)) center / var(--rich-cap-width) 6px no-repeat,
      linear-gradient(var(--rich-range-fill-ink),var(--rich-range-fill-ink)) left 14px center / max(0px,calc(var(--rich-fill-width) - 6px)) 6px no-repeat,
      radial-gradient(circle closest-side,var(--rich-range-track-ink) 98%,transparent) left 11px center / 6px 6px no-repeat,
      radial-gradient(circle closest-side,var(--rich-range-track-ink) 98%,transparent) right 11px center / 6px 6px no-repeat,
      linear-gradient(var(--rich-range-track-ink),var(--rich-range-track-ink)) center / calc(100% - 28px) 6px no-repeat;
    cursor: grab;
    &:active { cursor: grabbing; }
    &:disabled { cursor: default; opacity: .55; }
    &::-webkit-slider-runnable-track {
      block-size: var(--rich-range-thumb);
      border: 0;
      background: transparent;
    }
    &::-webkit-slider-thumb {
      appearance: none;
      -webkit-appearance: none;
      inline-size: var(--rich-range-thumb);
      block-size: var(--rich-range-thumb);
      border: 0;
      background:
        radial-gradient(circle,var(--rich-range-thumb-ink) 6px,transparent 6.2px) center top / 12px 12px no-repeat,
        linear-gradient(var(--rich-range-thumb-ink),var(--rich-range-thumb-ink)) center / 12px 10px no-repeat,
        radial-gradient(circle,var(--rich-range-thumb-ink) 6px,transparent 6.2px) center bottom / 12px 12px no-repeat;
    }
    &::-moz-range-track { block-size: 22px; background: transparent; border: 0; }
    &::-moz-range-progress { background: transparent; }
    &::-moz-range-thumb { inline-size: 12px; block-size: 22px; border:0; border-radius:999px; background: var(--rich-range-thumb-ink); }
    &:focus-visible { outline: 2px solid var(--focus-ring,var(--link-color)); outline-offset: 2px; --rich-range-thumb-ink: var(--focus-ring,var(--link-color)); }
    @media (pointer: coarse) { block-size:44px; }
    @media (forced-colors: active) {
      --rich-range-track-ink: GrayText;
      --rich-range-fill-ink: Highlight;
      --rich-range-thumb-ink: CanvasText;
      forced-color-adjust: none;
      &:focus-visible { outline:2px solid Highlight; }
    }
  `,
  marks: css`
    position: relative;
    height: 18px;
    margin-top: -2px;
    color: ${tokens.muted};
    font-size: 11px;
    line-height: 18px;
  `,
  mark: css`
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    &[data-edge="start"] {
      transform: translateX(-9px);
    }
    &[data-edge="end"] {
      transform: translateX(calc(-100% + 9px));
    }
  `,
};
