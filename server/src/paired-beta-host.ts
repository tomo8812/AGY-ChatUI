import fs from 'node:fs';
import path from 'node:path';
import { contentType } from 'mime-types';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authenticateRequest } from './auth/session.js';
import type { AppConfig } from './config.js';
import type { AppDatabase } from './db/database.js';

const betaPrefix = '/beta';
const betaTag = /^beta-v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const assetName = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/;
const fileLimit = 32 * 1024 * 1024;
interface BetaInfo {
  channel: 'beta';
  apiVersion: 1;
  version: string;
  tag: string;
  commitSha: string;
}
interface Frontend { dir: string; html: string; info: BetaInfo | null }

export function isBetaPath(url: string): boolean {
  const route = url.split('?', 1)[0];
  return route === betaPrefix || route.startsWith(betaPrefix + '/');
}

function openRegular(file: string, limit: number): { fd: number; size: number } | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const s = fs.fstatSync(fd);
    if (s.isFile() && s.size > 0 && s.size <= limit) return { fd, size: s.size };
  } catch { /* An unavailable beta file is never served. */ }
  if (fd !== undefined) fs.closeSync(fd);
  return null;
}
function readSmall(file: string, limit: number): string | null {
  const opened = openRegular(file, limit);
  if (!opened) return null;
  try { return fs.readFileSync(opened.fd, 'utf8'); }
  catch { return null; }
  finally { fs.closeSync(opened.fd); }
}
function readObject(file: string): Record<string, unknown> | null {
  const s = readSmall(file, 8192);
  if (!s) return null;
  try {
    const value: unknown = JSON.parse(s);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
function readableDir(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory(); }
  catch { return false; }
}
function readFrontend(dir: string, info?: BetaInfo): Frontend | null {
  if (!readableDir(dir) || !readableDir(path.join(dir, 'assets'))) return null;
  const html = readSmall(path.join(dir, 'index.html'), 1024 * 1024);
  if (!html) return null;
  const references = Array.from(html.matchAll(/(?:src|href)=["']\/beta\/assets\/([^"']+)["']/g), ([, name]) => name);
  if (!references.length || !references.every(name => {
    if (!assetName.test(name)) return false;
    const f = openRegular(path.join(dir, 'assets', name), fileLimit);
    if (!f) return false;
    fs.closeSync(f.fd);
    return true;
  })) return null;
  return { dir, html: info ? html.replace(/<\/head>/i, `<meta name="agy-beta-release" content="${info.tag}"></head>`) : html, info: info ?? null };
}

export async function registerPairedBeta(app: FastifyInstance, config: AppConfig, db: AppDatabase): Promise<() => boolean> {
  if (config.pairedBetaWebDist === null) return () => false;
  const bundled = readFrontend(config.pairedBetaWebDist ?? path.join(import.meta.dirname, 'beta-ui', 'web', 'dist'));
  const updates = path.join(config.dataRoot, 'beta-ui-releases');
  const releases = path.join(updates, 'releases');
  const load = (tag: unknown): Frontend | null => {
    if (typeof tag !== 'string' || !betaTag.test(tag)) return null;
    const dir = path.join(releases, tag);
    if (!readableDir(dir)) return null;
    const info = readObject(path.join(dir, 'BUILD_INFO.json'));
    if (!info || info.channel !== 'beta' || info.apiVersion !== 1 || info.tag !== tag ||
        info.version !== tag.slice(6) || typeof info.commitSha !== 'string' || !/^[0-9a-f]{40}$/.test(info.commitSha)) return null;
    return readFrontend(dir, { channel: 'beta', apiVersion: 1, version: tag.slice(6), tag, commitSha: info.commitSha });
  };
  function available() {
    const pointer = readableDir(updates) && readableDir(releases) ? readObject(path.join(updates, 'active.json')) : null;
    const current = load(pointer?.current);
    const previous = pointer?.previous !== pointer?.current ? load(pointer?.previous) : null;
    return { frontend: current ?? previous ?? bundled, sources: [current, previous, bundled] };
  }

  await app.register(async (scope) => {
    const resolved = new WeakMap<FastifyRequest, ReturnType<typeof available>>();
    scope.addHook('onRequest', async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      if (authenticateRequest(req, db, { touch: false })?.user.role !== 'admin') {
        return reply.code(403).send({ error: 'BETA_ADMIN_REQUIRED', message: 'ベータ版は管理者限定です。' });
      }
      const snapshot = available();
      if (!snapshot.frontend) return reply.code(404).send({ error: 'BETA_UNAVAILABLE' });
      resolved.set(req, snapshot);
    });
    // Cache.put rejects Vary: * even in older stable service workers.
    scope.get('/', { prefixTrailingSlash: 'both' }, async (req, reply) => {
      const frontend = resolved.get(req)?.frontend;
      if (!frontend) return reply.code(404).send({ error: 'BETA_UNAVAILABLE' });
      return reply.header('Vary', '*').type('text/html; charset=utf-8').send(frontend.html);
    });
    scope.get('/version.json', async (req, reply) => {
      const frontend = resolved.get(req)?.frontend;
      if (!frontend) return reply.code(404).send({ error: 'BETA_UNAVAILABLE' });
      return frontend.info ?? { channel: 'beta', bundled: true };
    });
    scope.get<{ Params: { filename: string } }>('/assets/:filename', async (req, reply) => {
      const file = req.params.filename;
      if (!assetName.test(file)) return reply.code(404).send({ error: 'ASSET_NOT_FOUND' });
      for (const source of resolved.get(req)?.sources ?? []) {
        if (!source) continue;
        const asset = path.join(source.dir, 'assets', file);
        const opened = openRegular(asset, fileLimit);
        if (!opened) continue;
        reply.type(contentType(file) || 'application/octet-stream')
          .header('X-Content-Type-Options', 'nosniff')
          .header('Content-Length', opened.size);
        if (req.method === 'HEAD') {
          fs.closeSync(opened.fd);
          return reply.send();
        }
        return reply.send(fs.createReadStream(asset, { fd: opened.fd, autoClose: true }));
      }
      return reply.code(404).send({ error: 'ASSET_NOT_FOUND' });
    });
  }, { prefix: betaPrefix });
  return () => Boolean(available().frontend);
}
