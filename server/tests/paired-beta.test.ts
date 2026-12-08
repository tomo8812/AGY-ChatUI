import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import type { AuthenticatedSession } from '../src/auth/session.js';
import { mountBeta } from '../src/paired-beta.js';

const adminId = '2453d0ef-b54b-42ae-a9ba-c46c31960661';
const timeout = <T>(work: Promise<T>) => Promise.race([
  work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('socket did not close')), 2500).unref()),
]);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-beta-pair-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const stable = path.join(root, 'stable-web');
  const beta = path.join(root, 'beta-web');
  fs.mkdirSync(stable);
  fs.mkdirSync(path.join(beta, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(stable, 'index.html'), '<h1>Stable</h1>');
  fs.writeFileSync(path.join(beta, 'index.html'), '<h1>Beta</h1>');
  fs.writeFileSync(path.join(beta, 'assets', 'entry.js'), 'console.log("private beta fixture")');
  const app = Fastify();
  cleanups.push(() => app.close());
  await app.register(cookie);
  await app.register(multipart);
  await app.register(websocket);
  await app.register(fastifyStatic, { root: stable, prefix: '/', wildcard: false });
  let revoked = false;
  const betaData = path.join(root, 'beta-data');
  await app.register(async (scope) => {
    await mountBeta(scope, {
      dataRoot: betaData,
      sessionSecret: 'throwaway-beta-session-secret-for-tests',
      webDistDir: beta,
      publicOrigin: 'https://example.invalid',
      authorize(req): AuthenticatedSession | null {
        const cookie = req.cookies.agy_chat_sid;
        if (revoked || !['administrator', 'ordinary'].includes(cookie ?? '')) return null;
        return {
          user: { id: adminId, username: 'role-test', displayName: 'Role Test',
            role: cookie === 'administrator' ? 'admin' : 'user', createdAt: 0, updatedAt: 0 },
          sessionIdHash: 'fixture-session-hash', expiresAt: Date.now() + 20000,
        };
      },
    });
  }, { prefix: '/beta' });
  await app.ready();
  return { app, betaData, revoke() { revoked = true; } };
}

it('serves stable and beta HTML, static files and API on the same listener without exposing beta to visitors', async () => {
  const { app, betaData } = await fixture();
  expect((await app.inject('/')).body).toContain('Stable');
  for (const url of ['/beta', '/beta/', '/beta/workspace/example', '/beta/assets/entry.js', '/beta/api/health']) {
    expect((await app.inject(url)).statusCode, url).toBe(403);
    expect((await app.inject({ url, cookies: { agy_chat_sid: 'ordinary' } })).statusCode, url).toBe(403);
  }
  const cookies = { agy_chat_sid: 'administrator' };
  for (const url of ['/beta/', '/beta/assets/entry.js', '/beta/api/health']) {
    const res = await app.inject({ url, cookies });
    expect(res.statusCode, url).toBe(200);
    expect(res.headers['cache-control'], url).toBe('private, no-store');
  }
  const res = await app.inject({ url: '/beta/api/auth/bootstrap', cookies });
  expect(res.json().user).toMatchObject({ id: adminId, role: 'admin', username: 'role-test' });
  expect(res.json().agyProfile.profileDir).toBe(path.join(betaData, 'profiles', adminId, 'agy-home'));
  expect(fs.existsSync(path.join(betaData, 'preview.sqlite'))).toBe(true);
  for (const endpoint of ['register', 'login', 'logout', 'logout-all']) {
    const result = await app.inject({ method: 'POST', url: '/beta/api/auth/' + endpoint, cookies, body: {} });
    expect(result.statusCode, endpoint).toBe(403);
    expect(result.headers['set-cookie'], endpoint).toBeUndefined();
  }
  expect((await app.inject({ url: '/beta/api/not-real', cookies })).statusCode).toBe(404);
  expect((await app.inject({ url: '/beta/assets/not-real.js', cookies })).statusCode).toBe(404);
  expect((await app.inject({
    url: '/beta/api/health', cookies, headers: { origin: 'https://different-site.invalid' },
  })).statusCode).toBe(403);
});

it('revalidates the stable session on a beta WebSocket, including connections with no messages', async () => {
  const { app, revoke } = await fixture();
  const ws = await app.injectWS('/beta/api/ws', { headers: { cookie: 'agy_chat_sid=administrator' } });
  const closed = new Promise<number>((resolve) => ws.once('close', resolve));
  revoke();
  expect(await timeout(closed)).toBe(4403);
  await expect(app.injectWS('/beta/api/ws', { headers: { cookie: 'agy_chat_sid=administrator' } })).rejects.toThrow();
});
