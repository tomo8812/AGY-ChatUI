import { type ControlSize, type Sizes, type Variants } from "../../types";
export type InputProps = {
    /**
     * Visual style of the input
     * @default outline
     */
    variant?: Variants<"outline" | "soft">;
    /**
     * Controls the size of the input
     *
     * | 3xs     | 2xs     | xs      | sm      | md      | lg      | xl      | 2xl     | 3xl     |
     * | ------- | ------- | ------- | ------- | ------- | ------- | ------- | ------- | ------- |
     * | `22px`  | `24px`  | `26px`  | `28px`  | `32px`  | `36px`  | `40px`  | `44px`  | `48px`  |
     *
     * @default md
     */
    size?: ControlSize;
    /**
     * Controls gutter on the edges of the input, defaults to value from `size`.
     *
     * | 2xs    | xs     | sm     | md     | lg     | xl     |
     * | ------ | ------ | ------ | ------ | ------ | ------ |
     * | `6px`  | `8px`  | `10px` | `12px` | `14px` | `16px` |
     */
    gutterSize?: Sizes<"2xs" | "xs" | "sm" | "md" | "lg" | "xl">;
    /**
     * Disables the select visually and from interactions
     * @default false
     */
    disabled?: boolean;
    /**
     * Mark the input as invalid
     * @default false
     */
    invalid?: boolean;
    /**
     * Allow autofill extensions to appear in the input
     * @default true when type="password", name is present, or autoComplete is provided
     */
    allowAutofillExtensions?: boolean;
    /**
     * Select all contents of the input when mounted.
     * @default false
     */
    autoSelect?: boolean;
    /** Callback invoked when the input is autofilled by the browser */
    onAutofill?: () => void;
    /** Content rendered at the start of the input */
    startAdornment?: React.ReactNode;
    /** Content rendered at the end of the input */
    endAdornment?: React.ReactNode;
    /**
     * Determines if the button should be a fully rounded pill shape
     * @default false
     */
    pill?: boolean;
    /**
     * Applies a negative margin using the current gutter to optically align the input
     * with surrounding content.
     */
    opticallyAlign?: "start" | "end";
    /** Ref for the input */
    ref?: React.Ref<HTMLInputElement | null>;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "disabled" | "size">;
export declare const Input: (props: InputProps) => import("react/jsx-runtime").JSX.Element;
