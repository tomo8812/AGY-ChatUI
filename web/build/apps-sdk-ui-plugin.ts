import type { Plugin } from 'vite';
import { sdkScopedClassName, verifySdkCssExports } from './sdk-ui-contract';

/** Ordinary CSS Modules naming/validation for the checked-in SDK source.
 * The SDK's own source owns all styles, controls and portal behavior. */
export function appsSdkUiPlugin(): Plugin {
  return {
    name: 'v87-apps-sdk-ui',
    config: () => ({
      css: {
        modules: {
          generateScopedName: sdkScopedClassName,
          getJSON: verifySdkCssExports,
        },
      },
      optimizeDeps: {
        exclude: ['@openai/apps-sdk-ui'],
        include: ['usehooks-ts', 'lodash/clamp', 'lodash/round', 'react-syntax-highlighter'],
      },
    }),
  };
}
