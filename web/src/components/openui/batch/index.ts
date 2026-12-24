import type { Library } from '@openuidev/react-lang';
import './shared/tokens.css';
import './answerRuns.css';
import {createLayoutComponents} from './layout';
import {createStructureComponents} from './structure';
import {createControlsComponents} from './controls';
import {createDrawingComponents} from './drawing';

export function addDeliveredViews(base: Required<Library>) {
  type Definition=Required<Library>["components"][string];
  const parts: Array<{add:Definition[],override:Definition[]}>=[createLayoutComponents(base), createStructureComponents(base), createControlsComponents(base), createDrawingComponents(base)];
  return base.extend({components:{add:parts.flatMap(p=>p.add),override:parts.flatMap(p=>p.override)}});
}
