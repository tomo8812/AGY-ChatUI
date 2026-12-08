import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createTestServer, TestApiClient } from './helpers/test-harness.js';

type TestServer = Awaited<ReturnType<typeof createTestServer>>;
const modulePath = process.env.AGY_TEST_PAIRED_BETA_MODULE;
const cleanups: Array<() => void | Promise<void>> = [];
const admin = { username: 'paired-admin', password: 'paired-test-password' };
const ordinary = { username: 'paired-ordinary', password: 'ordinary-test-password' };
const mainHtml = '<!doctype html><html><title>Stable fixture</title><body>main-root</body></html>';

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function launch(overrides: { pairedBetaModule: string | null; pairedBetaDataRoot?: string }): Promise<TestServer> {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-paired-test-'));
  cleanups.push(() => fs.rmSync(temp, { recursive: true, force: true }));
  const mainDist = path.join(temp, 'stable-web');
  fs.mkdirSync(mainDist);
  fs.writeFileSync(path.join(mainDist, 'index.html'), mainHtml);
  const srv = await createTestServer({
    webDistDir: mainDist, installDocRuntime: 'off', ...overrides,
    pairedBetaDataRoot: overrides.pairedBetaDataRoot ?? path.join(temp, 'beta-data'),
  });
  cleanups.push(srv.cleanup);
  return srv;
}

async function createAccounts(origin: string) {
  const adminClient = new TestApiClient(origin);
  const ordinaryClient = new TestApiClient(origin);
  expect((await adminClient.request('POST', '/api/auth/register', admin)).data)
    .toMatchObject({ user: { username: admin.username, role: 'admin' } });
  expect((await ordinaryClient.request('POST', '/api/auth/register', ordinary)).data)
    .toMatchObject({ user: { username: ordinary.username, role: 'user' } });
  // Re-enter through the normal login route instead of assuming registration cookies suffice.
  const signedIn = new TestApiClient(origin);
  expect((await signedIn.request('POST', '/api/auth/login', admin)).status).toBe(200);
  return { signedIn, ordinaryClient };
}

function openSocket(origin: string, cookie: string) {
  return new WebSocket(origin.replace(/^http/, 'ws') + '/beta/api/ws', { headers: cookie ? { Cookie: cookie } : {} });
}

function deniedUpgrade(origin: string, cookie: string): Promise<number | 'opened' | 'timed-out'> {
  return new Promise((resolve, reject) => {
    const ws = openSocket(origin, cookie);
    const finish = (result: number | 'opened' | 'timed-out') => {
      clearTimeout(timer);
      ws.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish('timed-out'), 5_000);
    ws.on('error', (err) => { clearTimeout(timer); reject(err); });
    ws.once('unexpected-response', (_req, res) => { res.resume(); finish(res.statusCode ?? 0); });
    ws.once('open', () => finish('opened'));
  });
}

it('keeps the normal site and never falls back to stable HTML for /beta when no beta bundle is installed', async () => {
  const srv = await launch({ pairedBetaModule: null });
  const { signedIn } = await createAccounts(srv.baseUrl);
  const stable = await signedIn.request<string>('GET', '/');
  expect(stable.status).toBe(200);
  expect(stable.data).toContain('main-root');
  for (const endpoint of ['/beta', '/beta/', '/beta/assets/no.js', '/beta/api/auth/bootstrap']) {
    const result = await signedIn.request('GET', endpoint);
    expect(result.status).toBe(404);
    expect(JSON.stringify(result.data)).not.toContain('main-root');
  }
  expect((await signedIn.request('GET', '/api/auth/me')).data).toMatchObject({ user: { role: 'admin' } });
  expect((await signedIn.request('GET', '/api/auth/bootstrap')).data.betaAvailable).not.toBe(true);
});

describe.skipIf(!modulePath)('built dev beta on the same HTTP listener', () => {
  it('leaves stable available and does not touch an existing unrelated data directory', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-paired-foreign-'));
    cleanups.push(() => fs.rmSync(data, { recursive: true, force: true }));
    const file = path.join(data, 'preview.sqlite');
    const sentinel = Buffer.from('not a beta database; leave the operator data unchanged');
    fs.writeFileSync(file, sentinel, { mode: 0o600 });
    const srv = await launch({
      pairedBetaModule: path.resolve(modulePath!),
      pairedBetaDataRoot: data,
    });
    const { signedIn } = await createAccounts(srv.baseUrl);
    expect((await signedIn.request('GET', '/api/auth/bootstrap')).data.betaAvailable).not.toBe(true);
    expect((await signedIn.request('GET', '/api/auth/me')).status).toBe(200);
    expect((await signedIn.request('GET', '/')).status).toBe(200);
    expect((await signedIn.request('GET', '/beta/')).status).toBe(404);
    expect(fs.readdirSync(data)).toEqual(['preview.sqlite']);
    expect(fs.readFileSync(file)).toEqual(sentinel);
  });

  it('enforces admin authorization on shell, assets, HTTP and WebSocket; keeps preferences and sessions isolated', async () => {
    const srv = await launch({ pairedBetaModule: path.resolve(modulePath!) });
    const { signedIn, ordinaryClient } = await createAccounts(srv.baseUrl);
    const visitor = new TestApiClient(srv.baseUrl);

    expect((await signedIn.request('GET', '/api/auth/bootstrap')).data.betaAvailable).toBe(true);
    for (const client of [visitor, ordinaryClient]) {
      expect((await client.request('GET', '/api/auth/bootstrap')).data.betaAvailable).not.toBe(true);
    }
    const shell = await signedIn.request<string>('GET', '/beta/');
    expect(shell.status).toBe(200);
    expect(shell.data).not.toContain('main-root');
    expect(shell.headers.get('cache-control')).toContain('no-store');
    const asset = shell.data.match(/(?:src|href)="(\/beta\/assets\/[^"]+)"/)?.[1];
    expect(asset, 'the actual dev build must point to /beta/assets').toBeTruthy();
    const code = await signedIn.request<string>('GET', asset!);
    expect(code.status).toBe(200);
    expect(code.headers.get('cache-control')).toContain('no-store');

    for (const client of [visitor, ordinaryClient]) {
      for (const uri of ['/beta/', asset!, '/beta/api/auth/bootstrap', '/beta/api/sync/snapshot']) {
        const res = await client.request('GET', uri);
        expect([401, 403], uri).toContain(res.status);
        expect(JSON.stringify(res.data)).not.toContain('main-root');
      }
      expect([401, 403]).toContain(await deniedUpgrade(srv.baseUrl, client.cookieHeader));
    }
    expect((await ordinaryClient.request('GET', '/api/auth/me')).data).toMatchObject({ user: { role: 'user' } });

    expect((await signedIn.request('GET', '/beta/api/auth/me', undefined, {
      headers: { Origin: 'https://outside.example' },
    })).status).toBe(403);
    const betaMe = await signedIn.request('GET', '/beta/api/auth/me');
    expect(betaMe.status).toBe(200);
    expect(betaMe.data).toMatchObject({ user: { username: admin.username, role: 'admin' } });
    expect(betaMe.headers.getSetCookie()).toHaveLength(0);
    expect((await signedIn.request('POST', '/beta/api/auth/register', ordinary)).status).toBe(403);
    expect((await signedIn.request('PATCH', '/beta/api/preferences', { theme: 'dark' }, { omitCsrf: true })).status).toBe(403);
    expect((await signedIn.request('PATCH', '/api/preferences', { theme: 'light' })).status).toBe(200);
    expect((await signedIn.request('PATCH', '/beta/api/preferences', { theme: 'dark' })).status).toBe(200);
    expect((await signedIn.request('GET', '/api/auth/me')).data).toMatchObject({ preferences: { theme: 'light' } });
    expect((await signedIn.request('GET', '/beta/api/auth/me')).data).toMatchObject({ preferences: { theme: 'dark' } });

    const betaClient = new TestApiClient(srv.baseUrl + '/beta');
    const socket = openSocket(srv.baseUrl, signedIn.cookieHeader);
    cleanups.push(() => socket.terminate());
    const hello = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('beta did not send WS hello')), 5_000);
      socket.once('message', raw => { clearTimeout(timer); resolve(JSON.parse(String(raw))); });
      socket.once('error', err => { clearTimeout(timer); reject(err); });
    });
    expect(hello.kind).toBe('hello');
    const disconnected = new Promise<number>(resolve => socket.once('close', resolve));
    expect((await signedIn.request('POST', '/api/auth/logout')).status).toBe(200);
    await expect.poll(() => socket.readyState, { timeout: 10_000 }).toBe(WebSocket.CLOSED);
    expect(await disconnected).toBeGreaterThan(1000);
    expect([401, 403]).toContain((await betaClient.request('GET', '/api/auth/me')).status);
  }, 30_000);
});
