import type { ComponentRenderProps, Library } from '@openuidev/react-lang';
import type { ComponentType } from 'react';
import { useIntelligentUiMobile } from './IntelligentUiMobile';
import { batchMobileNames } from '../batch';
import { konstaLayoutViews } from './konstaLayoutViews';
import { konstaControlViews } from './mobileControls';
import { KonstaCelebration, KonstaCelebrationHost } from './konstaCelebration';
import { konstaMediaViews } from './konstaMediaViews';

const responsiveLibraries = new WeakMap<Required<Library>, Required<Library>>();

/** Keep one schema, stream, store and host action path; select only the
 * presentation. The host extensions also select platform controls in place. */
export function createMobileLibrary(catalog: Required<Library>): Required<Library> {
  const existing = responsiveLibraries.get(catalog);
  if (existing) return existing;
  const views: Record<string, ComponentType<ComponentRenderProps>> = {
    ...konstaLayoutViews(catalog),
    ...konstaControlViews(catalog),
    ...konstaMediaViews(catalog),
    Celebration: KonstaCelebration,
  };
  const responsive = catalog.extend({components: {
    override: Object.entries(views).filter(([name])=>!batchMobileNames.has(name)).map(([name, Mobile]) => {
      const original = catalog.components[name];
      const Desktop = original.component;
      const rootPanel = ['Col','Row','Box','Card','Form'].includes(name);
      return {
        ...original,
        component: (received: ComponentRenderProps) => useIntelligentUiMobile()
          ? rootPanel && received.statementId === 'root'
            ? <KonstaCelebrationHost><Mobile {...received} /></KonstaCelebrationHost> : <Mobile {...received} />
          : <Desktop {...received} />,
      };
    }),
  }});
  responsiveLibraries.set(catalog, responsive);
  return responsive;
}
