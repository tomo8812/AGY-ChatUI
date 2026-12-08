import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import WebSocket from 'ws';
import { hashPassword, hashSessionToken } from '../src/auth/password.js';
import { createTestServer, TestApiClient } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const login = { username: 'beta-admin', password: 'test-password-01234' };

function deniedUpgrade(url: string, cookie: string): Promise<number | string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url.replace(/^http/, 'ws') + '/api/ws', { headers: { Cookie: cookie } });
    ws.on('error', reject);
    ws.once('unexpected-response', (_request, res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    ws.once('open', () => {
      ws.close();
      resolve('unexpected upgrade');
    });
  });
}

it('keeps bootstrap registration closed and enforces the beta role for HTTP and WebSocket', async () => {
  const beta = await createTestServer({ adminBeta: true, installDocRuntime: 'off' });
  cleanups.push(beta.cleanup);
  const admin = new TestApiClient(beta.baseUrl);
  cleanups.push(async () => admin.closeWs());
  const visitor = new TestApiClient(beta.baseUrl);
  const boot = await visitor.request('GET', '/api/auth/bootstrap');
  expect(boot.data).toMatchObject({ adminBeta: true, authenticated: false, userCount: 0, allowPublicSignup: false });
  expect((await visitor.request('POST', '/api/auth/register', login)).status).toBe(403);
  expect(beta.ctx.db.countUsers()).toBe(0);
  expect((await visitor.request('GET', '/api/sync/snapshot')).status).toBe(401);
  expect(await deniedUpgrade(beta.baseUrl, '')).toBe(401);

  const passwordHash = await hashPassword(login.password);
  beta.ctx.db.createUser({ id: 'beta-admin', username: 'beta-admin', displayName: 'Admin', role: 'admin',
    passwordHash, profileDir: path.join(beta.dataRoot, 'profiles', 'beta-admin') });
  beta.ctx.db.createUser({ id: 'ordinary', username: 'ordinary', displayName: 'Ordinary', role: 'user',
    passwordHash, profileDir: path.join(beta.dataRoot, 'profiles', 'ordinary') });
  const nonAdmin = await visitor.request('POST', '/api/auth/login', { ...login, username: 'ordinary' });
  expect(nonAdmin.status).toBe(403);
  expect(nonAdmin.headers.getSetCookie()).toHaveLength(0);

  const token = 'legacy-session-fixture';
  beta.ctx.db.createWebSession({ userId: 'ordinary', sessionIdHash: hashSessionToken(token),
    expiresAt: Date.now() + 30_000, userAgent: 'test-fixture' });
  const cookie = `agy_chat_sid=${token}`;
  expect(await deniedUpgrade(beta.baseUrl, cookie)).toBe(403);
  expect((await visitor.request('GET', '/api/sync/snapshot', undefined, {headers: {Cookie: cookie}})).status).toBe(403);
  expect((await visitor.request('GET', '/api/auth/bootstrap', undefined, {headers: {Cookie: cookie}})).data)
    .toMatchObject({ authenticated: false, user: null });

  expect((await admin.request('POST', '/api/auth/login', login)).status).toBe(200);
  expect((await admin.request('GET', '/api/sync/snapshot')).status).toBe(200);
  expect((await admin.connectWs()).kind).toBe('hello');
  expect((await admin.request('POST', '/api/auth/register', { ...login, username: 'other' })).status).toBe(403);
});

it('does not carry a normal-version session over to a separate beta store', async () => {
  const stable = await createTestServer({ installDocRuntime: 'off' });
  cleanups.push(stable.cleanup);
  const beta = await createTestServer({ adminBeta: true, installDocRuntime: 'off' });
  cleanups.push(beta.cleanup);
  const ordinary = new TestApiClient(stable.baseUrl);
  expect((await ordinary.request('POST', '/api/auth/register', login)).status).toBe(201);
  expect((await ordinary.request('GET', '/api/auth/me')).status).toBe(200);
  expect(beta.ctx.db.countUsers()).toBe(0);
  expect(await deniedUpgrade(beta.baseUrl, ordinary.cookieHeader)).toBe(401);
  expect((await fetch(beta.baseUrl + '/api/auth/me', { headers: { Cookie: ordinary.cookieHeader } })).status).toBe(401);
});

it('restricts the loopback preview to its configured Host and same Origin', async () => {
  const beta = await createTestServer({ adminBeta: true, publicOrigin: 'http://127.0.0.1:3100', installDocRuntime: 'off' });
  cleanups.push(beta.cleanup);
  expect((await beta.ctx.app.inject({ url: '/api/health', headers: { host: 'other.test' } })).statusCode).toBe(403);
  expect((await beta.ctx.app.inject({ url: '/api/health', headers: { host: '127.0.0.1:3100', origin: 'https://other.test' } })).statusCode).toBe(403);
  expect((await beta.ctx.app.inject({ url: '/api/health', headers: { host: '127.0.0.1:3100' } })).statusCode).toBe(200);
});
