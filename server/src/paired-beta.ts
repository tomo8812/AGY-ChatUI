import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createApp } from './app.js';
import type { AuthenticatedSession } from './auth/session.js';
import type { AppConfig } from './config.js';

export const pairedBetaApiVersion = 1;
const markerName = '.paired-beta-v1';
const dbName = 'preview.sqlite';

export interface PairedBetaOptions extends Partial<Pick<
  AppConfig, 'builtinSkillsDir' | 'nodeEnv' | 'agyMode' | 'mockAgentPath' | 'installDocRuntime'
>> {
  dataRoot: string;
  sessionSecret: string;
  webDistDir?: string;
  publicOrigin?: string | null;
  authorize: (req: FastifyRequest) => AuthenticatedSession | null;
}

function ensurePreviewDirectory(root: string): void {
  if (!path.isAbsolute(root)) throw new Error('The mounted beta data path must be absolute.');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || (rootStat.mode & 0o077) !== 0) {
    throw new Error('The mounted beta data root must be a private directory.');
  }
  const marker = path.join(root, markerName);
  if (fs.readdirSync(root).length === 0) fs.writeFileSync(marker, '1\n', { mode: 0o600, flag: 'wx' });
  if (!fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile() || fs.readFileSync(marker, 'utf8') !== '1\n') {
    throw new Error('The mounted beta cannot reuse a directory owned by another instance.');
  }
  for (const name of ['profiles', 'workspaces', 'projects', 'uploads', 'artifacts-cache', 'artifact-history']) {
    const entry = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error(`Invalid mounted beta directory: ${name}`);
  }
  for (const name of [dbName, `${dbName}-wal`, `${dbName}-shm`, `${dbName}-journal`]) {
    const entry = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error(`Invalid mounted beta database path: ${name}`);
  }
}

/** Check the artifact and reserve/reopen only a marked private beta root before registering routes. */
export function preparePairedBeta(options: PairedBetaOptions): { dataRoot: string; webDistDir: string } {
  if (options.sessionSecret.length < 32) throw new Error('The mounted beta needs an independent persistent secret.');
  const webDistDir = options.webDistDir ?? path.resolve(import.meta.dirname, '../../web/dist');
  if (!fs.statSync(path.join(webDistDir, 'index.html'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('The mounted beta frontend is missing.');
  }
  ensurePreviewDirectory(options.dataRoot);
  return { dataRoot: path.resolve(options.dataRoot), webDistDir };
}

/** Register actual dev routes on the owning Fastify instance's private /beta scope. */
export async function mountBeta(app: FastifyInstance, options: PairedBetaOptions): Promise<void> {
  if (app.prefix !== '/beta') throw new Error('Mount the beta on the /beta plugin prefix.');
  const { dataRoot, webDistDir } = preparePairedBeta(options);
  await createApp({
    adminBeta: true, mountPrefix: '/beta', allowPublicSignup: false, dataRoot, dbPath: path.join(dataRoot, dbName),
    sessionSecret: options.sessionSecret, webDistDir, publicOrigin: options.publicOrigin ?? null,
    maxConcurrentAcp: 1, maxAcpPerUser: 1,
    ...(options.builtinSkillsDir === undefined ? {} : { builtinSkillsDir: options.builtinSkillsDir }),
    ...(options.nodeEnv === undefined ? {} : { nodeEnv: options.nodeEnv }),
    ...(options.agyMode === undefined ? {} : { agyMode: options.agyMode }),
    ...(options.mockAgentPath === undefined ? {} : { mockAgentPath: options.mockAgentPath }),
    ...(options.installDocRuntime === undefined ? {} : { installDocRuntime: options.installDocRuntime }),
  }, { app, authorize: options.authorize });
}
