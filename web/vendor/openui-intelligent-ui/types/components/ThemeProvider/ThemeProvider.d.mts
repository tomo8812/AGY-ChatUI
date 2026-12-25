import { Theme as Theme$1 } from "./defaultThemes.mjs";
import { ThemeMode } from "@openuidev/react-components";
import * as _$react from "react";
import { ReactNode } from "react";

//#region src/components/ThemeProvider/ThemeProvider.d.ts
/** Props for the library's {@link ThemeProvider}. */
type ThemeProviderProps = {
  /**
   * Active colour scheme. Defaults to the nearest library ThemeProvider's mode, then to a
   * react-components ThemeProvider's around the app, otherwise `"light"`.
   */
  mode?: ThemeMode; /** Partial overrides for light mode: react-components' keys and the library's `intelligent*` keys. */
  lightTheme?: Theme$1;
  /**
   * Partial overrides for dark mode. When omitted, `lightTheme` applies to both modes. A nested
   * provider's overrides apply on top of its parent's.
   */
  darkTheme?: Theme$1;
  children?: ReactNode;
};
/**
 * Themes the Intelligent UI library: light or dark, with overrides for react-components' keys and
 * the library's own `intelligent*` keys. It works like react-components' ThemeProvider, and is
 * scoped to its own children: it never writes to `body`.
 *
 * - Inside, a react-components ThemeProvider themes the react-components the library draws with
 *   (Button, Select, DatePicker, Chart…) from this provider's mode and keys. A react-components
 *   ThemeProvider around the app is ignored inside it.
 * - A nested provider takes its parent's mode unless it sets one, and builds on its parent's
 *   overrides.
 * - Without one, a response's root `Col` wraps itself in a default provider, in the mode of the
 *   react-components ThemeProvider around the app if there is one.
 */
declare function ThemeProvider$1({
  mode: suppliedMode,
  lightTheme,
  darkTheme,
  children
}: ThemeProviderProps): _$react.JSX.Element;
//#endregion
export { ThemeProvider$1 as ThemeProvider, ThemeProviderProps };
//# sourceMappingURL=ThemeProvider.d.mts.map