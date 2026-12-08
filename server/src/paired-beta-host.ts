import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authenticateRequest, type AuthenticatedSession } from './auth/session.js';
import type { AppConfig } from './config.js';
import type { AppDatabase } from './db/database.js';

interface MountOptions {
  dataRoot: string;
  sessionSecret: string;
  builtinSkillsDir: string;
  publicOrigin: string | null;
  nodeEnv: string;
  agyMode: AppConfig['agyMode'];
  mockAgentPath?: string;
  installDocRuntime: string;
  authorize: (request: FastifyRequest) => AuthenticatedSession | null;
}

interface BetaModule {
  pairedBetaApiVersion: number;
  preparePairedBeta?: (options: MountOptions) => void;
  mountBeta: (scope: FastifyInstance, options: MountOptions) => Promise<unknown>;
}

const betaPrefix = '/beta';

export function isBetaPath(url: string): boolean {
  const route = url.split('?', 1)[0];
  return route === betaPrefix || route.startsWith(betaPrefix + '/');
}

function canonicalPath(value: string): string {
  const absolute = path.resolve(value);
  try {
    return fs.realpathSync.native(absolute);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || absolute === path.dirname(absolute)) throw err;
    return path.join(canonicalPath(path.dirname(absolute)), path.basename(absolute));
  }
}

function contains(root: string, value: string): boolean {
  const relative = path.relative(root, value);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function allowedUpgradeOrigin(request: FastifyRequest, config: AppConfig): boolean {
  if (request.headers.origin === undefined) return true;
  const expected = config.publicOrigin ?? `${request.protocol}://${request.host}`;
  try {
    return request.headers.origin === new URL(expected).origin;
  } catch {
    return false;
  }
}

export async function registerPairedBeta(app: FastifyInstance, config: AppConfig, db: AppDatabase): Promise<boolean> {
  if (config.pairedBetaModule === null) return false;
  const file = config.pairedBetaModule ?? path.join(import.meta.dirname, 'beta', 'server', 'dist', 'paired-beta.js');
  if (!fs.existsSync(file)) return false;

  let beta: Partial<BetaModule>;
  try {
    beta = await import(pathToFileURL(path.resolve(file)).href) as Partial<BetaModule>;
  } catch (err) {
    app.log.error({ err }, 'Paired beta could not be loaded; keeping the stable UI available.');
    return false;
  }
  if (beta.pairedBetaApiVersion !== 1 || typeof beta.mountBeta !== 'function') {
    app.log.error('Paired beta uses an unsupported mount interface; keeping the stable UI available.');
    return false;
  }

  const dataRoot = path.resolve(config.pairedBetaDataRoot ?? path.join(config.dataRoot, 'paired-beta'));
  try {
    const realBeta = canonicalPath(dataRoot);
    const sharedStatePaths = [config.dbPath, config.profilesRoot, config.workspacesRoot, config.projectsRoot,
      config.uploadsRoot, config.artifactsCacheRoot, config.artifactHistoryRoot, config.webDistDir];
    if (contains(realBeta, canonicalPath(config.dataRoot)) || sharedStatePaths.some((entry) => {
      const real = canonicalPath(entry);
      return contains(real, realBeta) || contains(realBeta, real);
    })) {
      app.log.error('Paired beta cannot use a directory overlapping stable application data.');
      return false;
    }
  } catch (err) {
    app.log.error({ err }, 'Paired beta data path could not be verified.');
    return false;
  }
  const sessionSecret = crypto.createHmac('sha256', config.sessionSecret).update('agy-paired-beta-storage:v1').digest('hex');
  const authorize = (request: FastifyRequest) => {
    const s = authenticateRequest(request, db, { touch: false });
    return s?.user.role === 'admin' ? s : null;
  };

  const options: MountOptions = { dataRoot, sessionSecret, builtinSkillsDir: config.builtinSkillsDir,
    publicOrigin: config.publicOrigin, nodeEnv: config.nodeEnv, agyMode: config.agyMode,
    ...(config.agyMode === 'mock' ? { mockAgentPath: config.mockAgentPath } : {}),
    installDocRuntime: config.installDocRuntime, authorize };
  try {
    beta.preparePairedBeta?.(options);
  } catch (err) {
    app.log.error({ err }, 'Paired beta is not ready; keeping the stable UI available.');
    return false;
  }

  const mount = beta.mountBeta;
  await app.register(async (scope) => {
    // This belongs to the stable server, independently of the beta's own checks.
    // Runs for WebSocket upgrades as well as HTML, files and API routes.
    scope.addHook('onRequest', async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      if (!authorize(req) || !allowedUpgradeOrigin(req, config)) {
        return reply.code(403).send({ error: 'BETA_ADMIN_REQUIRED', message: 'ベータ版は管理者限定です。' });
      }
    });
    scope.addHook('onSend', async (_req, reply, payload) => {
      reply.header('Cache-Control', 'private, no-store');
      return payload;
    });
    await mount(scope, options);
  }, { prefix: betaPrefix });
  return true;
}
