import path from 'node:path';
import type { AppConfig } from '../config.js';

/** The only shared custom skill store. Profile, project and chat trees are not migration sources. */
export function globalSkillRoot(config: Pick<AppConfig, 'dataRoot'>, enabled = true): string {
  return path.join(config.dataRoot, 'global', enabled ? 'skills' : 'skills-disabled');
}
