import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { authenticateRequest } from './auth/session.js';
import type { AppConfig } from './config.js';
import type { AppDatabase } from './db/database.js';

const betaPrefix = '/beta';

export function isBetaPath(url: string): boolean {
  const route = url.split('?', 1)[0];
  return route === betaPrefix || route.startsWith(betaPrefix + '/');
}

export async function registerPairedBeta(app: FastifyInstance, config: AppConfig, db: AppDatabase): Promise<boolean> {
  if (config.pairedBetaWebDist === null) return false;
  const dir = config.pairedBetaWebDist ?? path.join(import.meta.dirname, 'beta-ui', 'web', 'dist');
  const entry = path.join(dir, 'index.html');
  const assets = path.join(dir, 'assets');
  let html: string;
  try {
    if (!fs.lstatSync(entry).isFile() || !fs.lstatSync(assets).isDirectory()) return false;
    const entries = fs.readdirSync(assets, { withFileTypes: true });
    if (!entries.length || entries.some((entry) => !entry.isFile())) return false;
    html = fs.readFileSync(entry, 'utf8');
    const names = new Set(entries.map((entry) => entry.name));
    const references = Array.from(html.matchAll(/(?:src|href)="\/beta\/assets\/([^"]+)"/g), ([, name]) => name);
    if (!references.length || references.some((name) => !names.has(name))) return false;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      app.log.error({ err }, 'Paired beta frontend is not ready; keeping the stable UI available.');
    }
    return false;
  }

  await app.register(async (scope) => {
    scope.addHook('onRequest', async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      if (authenticateRequest(req, db, { touch: false })?.user.role !== 'admin') {
        return reply.code(403).send({ error: 'BETA_ADMIN_REQUIRED', message: 'ベータ版は管理者限定です。' });
      }
    });
    // Older stable service workers attempted to put any successful navigation
    // under '/'. Cache.put rejects Vary: *, even on those workers.
    scope.get('/', { prefixTrailingSlash: 'both' }, async (_req, reply) => (
      reply.header('Vary', '*').type('text/html; charset=utf-8').send(html)
    ));
    // Serve only Vite assets. No beta service worker, API, WebSocket, or data directory.
    await scope.register(fastifyStatic, {
      root: assets,
      prefix: '/assets/',
      wildcard: false,
      index: false,
      cacheControl: false,
      etag: false,
      lastModified: false,
      setHeaders: (reply) => reply.header('Cache-Control', 'private, no-store'),
    });
  }, { prefix: betaPrefix });
  return true;
}
