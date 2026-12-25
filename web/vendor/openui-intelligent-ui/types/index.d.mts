import { IntelligentTheme, Theme } from "./components/ThemeProvider/defaultThemes.mjs";
import { ThemeProvider, ThemeProviderProps } from "./components/ThemeProvider/ThemeProvider.mjs";
import { componentGroups, library } from "./lib/library.mjs";
import { additionalRules, examples, promptOptions } from "./lib/prompt-options/index.mjs";
import { intelligentComponents } from "./lib/defineComponents.mjs";
export { type IntelligentTheme, type Theme, ThemeProvider, type ThemeProviderProps, additionalRules, componentGroups, examples, intelligentComponents, library, promptOptions };
export declare function prepareTableMatrix(props:{columns?:unknown;rows?:unknown;columnAlignment?:unknown},renderNode:(value:unknown)=>import("react").ReactNode):{columns:string[];numericColumns:boolean[];rows:import("react").ReactNode[][]};
