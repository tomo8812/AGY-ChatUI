import { Popover as RadixPopover } from "radix-ui";
import { type MouseEventHandler, type PointerEventHandler, type ReactNode } from "react";
export type PopoverProps = {
    /** Sets controlled visibility state */
    open?: boolean;
    /** Callback invoked when visibility state changes */
    onOpenChange?: (nextState: boolean) => void;
    showOnHover?: boolean;
    hoverOpenDelay?: number;
    children: React.ReactNode;
};
export declare const Popover: {
    ({ open: controlledOpen, onOpenChange: controlledOnOpenChange, showOnHover, hoverOpenDelay, children, }: PopoverProps): import("react/jsx-runtime").JSX.Element;
    Trigger: ({ children, onPointerDown, onClick, }: {
        children: React.ReactNode;
        onPointerDown?: PointerEventHandler;
        onClick?: MouseEventHandler;
    }) => import("react/jsx-runtime").JSX.Element;
    Content: (props: PopoverContentProps) => import("react/jsx-runtime").JSX.Element;
};
export type PopoverContentProps = {
    children: ReactNode;
    "aria-label"?: string;
    /**
     * Whether to avoid collisions with vieport/scroll containersw.
     * @default true
     */
    avoidCollisions?: boolean;
    /**
     * Set the `width` of the popover, in pixels.
     * @default auto
     */
    width?: number | "auto";
    /**
     * Set the `min-width` of the popover, in pixels.
     * @default 300
     */
    minWidth?: number | "auto";
    /**
     * Set the `max-width` of the popover, in pixels.
     */
    maxWidth?: number;
    /**
     * Background style for the popover
     * @default default
     */
    /**
     * The preferred side of the trigger to render against when open. Will be reversed when collisions occur.
     * @default bottom
     */
    side?: RadixPopover.PopoverContentProps["side"];
    /**
     * The distance in pixels from the trigger.
     * @default 8
     */
    sideOffset?: RadixPopover.PopoverContentProps["sideOffset"];
    /**
     * The preferred alignment against the trigger. May change when collisions occur.
     * @default center
     */
    align?: RadixPopover.PopoverContentProps["align"];
    /**
     * An offset in pixels from the "start" or "end" alignment options.
     * @default 0
     */
    alignOffset?: RadixPopover.PopoverContentProps["alignOffset"];
    /**
     * Whether the popover surface should be translucent.
     * @default false
     */
    translucent?: boolean;
    /** Additional class name to apply to the popover content, you usually don't want to set this, but ag-grid needs it to render a custom editor properly */
    className?: string;
    /**
     * Auto focus the popover content when it is opened.
     * @default true
     */
    autoFocus?: boolean;
};
