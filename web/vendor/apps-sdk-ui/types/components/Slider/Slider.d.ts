import { Slider as RadixSlider } from "radix-ui";
import { type ElementRef, type FocusEventHandler, type ReactNode } from "react";
export type SliderMark = {
    value: number;
    label: string;
};
export type SliderProps = {
    /**
     * The current value of the slider
     */
    value: number;
    /**
     * The minimum value the slider can have
     */
    min: number;
    /**
     * The maximum value the slider can have
     */
    max: number;
    /**
     * The step increment between slider values
     */
    step: number;
    /**
     * Value that will be offered as a "reset to default" option
     */
    resetValue?: number;
    /**
     * String that will be displayed in the tooltip
     * @default Reset to default
     */
    resetTooltip?: string;
    /**
     * Unit to display next to the slider value (e.g., ms, px)
     */
    unit?: string;
    /**
     * Unit to display to the right of the slider value (e.g., $)
     */
    prefixUnit?: string;
    /**
     * Optional label for the slider, which can be a string or React node.
     */
    label?: ReactNode;
    /**
     * List of marks to display below the slider track
     */
    marks?: SliderMark[];
    /**
     * Color of the slider track
     */
    trackColor?: string;
    /**
     * Color of the slider progress along the track
     */
    rangeColor?: string;
    compact?: boolean;
    detents?: string[];
    onPreview?: (value: number | null)=>void;
    className?: string;
    disabled?: boolean;
    /**
     * Callback function invoked when the slider value changes.
     *
     * @param value - The new value of the slider.
     */
    onChange: (value: number) => void;
    onBlur?: FocusEventHandler<HTMLInputElement>;
    onFocus?: FocusEventHandler<HTMLInputElement>;
    ref?: React.Ref<ElementRef<typeof RadixSlider.Root> | null>;
};
export declare const Slider: import("react").MemoExoticComponent<(props: SliderProps) => import("react/jsx-runtime").JSX.Element>;
