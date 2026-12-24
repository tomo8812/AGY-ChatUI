import { type ButtonHTMLAttributes, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { type ControlSize, type SemanticColors, type Sizes, type Variants } from "../../types";
type CommonProps = {
    /**
     * Color for the button
     * @default secondary
     */
    color: SemanticColors<"primary" | "secondary" | "danger" | "success" | "info" | "discovery" | "caution" | "warning">;
    /**
     * Style variant for the Button
     * @default "solid"
     */
    variant?: Variants<"solid" | "soft" | "outline" | "ghost">;
    /**
     * Determines if the button should be a fully rounded pill shape
     * @default true
     */
    pill?: boolean;
    /**
     * Disables the button visually and from interactions
     * @default false
     */
    disabled?: boolean;
    /**
     * Controls the visual tone when the button is disabled. "relaxed" will use a default cursor instead of not-allowed.
     */
    disabledTone?: "relaxed";
    /**
     * Determines if the button should take up 100% of available width
     * @default false
     */
    block?: boolean;
    /**
     * Applies a negative margin using the current gutter to optically align the button
     * with surrounding content.
     */
    opticallyAlign?: "start" | "end";
    /**
     * Controls size of the button, specifically height, but also includes defaults for `gutterSize`, `iconSize`, `font-size`, etc.
     *
     * | 3xs     | 2xs     | xs      | sm      | md      | lg      | xl      | 2xl     | 3xl     |
     * | ------- | ------- | ------- | ------- | ------- | ------- | ------- | ------- | ------- |
     * | `22px`  | `24px`  | `26px`  | `28px`  | `32px`  | `36px`  | `40px`  | `44px`  | `48px`  |
     * @default md
     */
    size?: ControlSize;
    /**
     * Controls the size of icons within the button, defaults to value from `size`.
     *
     * | xs     | sm     | md     | lg     | xl     | 2xl    |
     * | ------ | ------ | ------ | ------ | ------ | ------ |
     * | `14px` | `16px` | `18px` | `20px` | `22px` | `24px` |
     */
    iconSize?: Sizes<"sm" | "md" | "lg" | "xl" | "2xl">;
    /**
     * Controls gutter on the edges of the button, defaults to value from `size`.
     *
     * | 3xs    | 2xs    | xs     | sm     | md     | lg     | xl     |
     * | ------ | ------ | ------ | ------ | ------ | ------ | ------ |
     * | `4px`  | `6px`  | `8px`  | `10px` | `12px` | `14px` | `16px` |
     */
    gutterSize?: Sizes<"3xs" | "2xs" | "xs" | "sm" | "md" | "lg" | "xl">;
    /** Custom class applied to the Button element */
    className?: string;
    /** Content rendered inside of the Button */
    children: React.ReactNode;
};
export type ButtonProps = CommonProps & {
    /**
     * Determines if the button should have matching width and height, based on the `size`.
     * @default false
     */
    uniform?: boolean;
    /**
     * Displays selected styles on the button, varying by `variant
     * @default false
     */
    selected?: boolean;
    /**
     * Displays loading indicator on top of button contents
     * @default false
     */
    loading?: boolean;
    /**
     * Determines whether the button should be made inert, without introducing visual change.
     * @default false
     */
    inert?: boolean;
    /** Ref for the button */
    ref?: React.Ref<HTMLButtonElement | null>;
} & ButtonHTMLAttributes<HTMLButtonElement>;
export declare const Button: (props: ButtonProps) => import("react/jsx-runtime").JSX.Element;
type ButtonLink = <T extends ComponentType<any> | "a" = AppsSDKUI.LinkComponent>(props: Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & CommonProps & {
    /**
     * Explicity specify that the link is an external link. This should be
     * automatically detected based on the URL, but in some cases (e.g.
     * my-app://foo) you may want to explicitly set this.
     */
    external?: boolean;
    /**
     * Override the default component used for the link. This is useful for
     * using a routing library, or SSR rendering.
     * purposes.
     *
     * @default 'a'
     */
    as?: T;
} & ComponentProps<T>) => ReactNode;
export declare const ButtonLink: ButtonLink;
export {};
