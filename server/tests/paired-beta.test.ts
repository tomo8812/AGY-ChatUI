import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

const cleanups: Array<() => void | Promise<void>> = [];
const mainHtml = '<!doctype html><html><title>Stable fixture</title><body>main-root</body></html>';
const betaAsset = '/beta/assets/preview.js';
const betaHtml = `<!doctype html><html><title>Preview fixture</title><script type="module" src="${betaAsset}"></script><body>beta-root</body></html>`;

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function launch(beta: 'off' | 'missing' | 'invalid' | 'ready') {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ui-beta-test-'));
  cleanups.push(() => fs.rmSync(temp, { recursive: true, force: true }));
  const mainDist = path.join(temp, 'stable-web');
  const betaDist = path.join(temp, 'beta-web');
  fs.mkdirSync(mainDist);
  fs.writeFileSync(path.join(mainDist, 'index.html'), mainHtml);
  if (beta === 'ready' || beta === 'invalid') {
    fs.mkdirSync(path.join(betaDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(betaDist, 'index.html'), betaHtml);
    fs.writeFileSync(path.join(betaDist, 'assets', beta === 'ready' ? 'preview.js' : 'mismatched.js'), 'export const betaFixture = true;');
  }
  const app = await createTestServer({
    webDistDir: mainDist,
    pairedBetaWebDist: beta === 'off' ? null : betaDist,
    installDocRuntime: 'off',
  });
  cleanups.push(app.cleanup);
  return app;
}

async function signIn(app: Awaited<ReturnType<typeof launch>>, username: string) {
  const { userId } = await registerAndSeedAgy(app, username);
  const client = new TestApiClient(app.baseUrl);
  expect((await client.request('POST', '/api/auth/login', { username, password: 'password123' })).status).toBe(200);
  return { client, userId };
}

it.each(['off', 'missing', 'invalid'] as const)('keeps normal HTML available and never falls back to it for beta when beta is %s', async beta => {
  const app = await launch(beta);
  const { client } = await signIn(app, 'beta-stable-admin');
  expect(await client.request<string>('GET', '/')).toMatchObject({ status: 200, data: expect.stringContaining('main-root') });
  for (const endpoint of ['/beta', '/beta/', betaAsset, '/beta/api/auth/bootstrap']) {
    const response = await client.request('GET', endpoint);
    expect(response.status, endpoint).toBe(404);
    expect(JSON.stringify(response.data)).not.toContain('main-root');
  }
  expect((await client.request('GET', '/api/auth/me')).data).toMatchObject({ user: { role: 'admin' } });
  expect((await client.request('GET', '/api/auth/bootstrap')).data.betaAvailable).not.toBe(true);
});

it('protects beta HTML and assets with stable admin auth; creates no beta database or backend routes', async () => {
  const app = await launch('ready');
  const { client: admin, userId } = await signIn(app, 'beta-stable-admin');
  const { client: ordinary } = await signIn(app, 'beta-stable-regular');
  const visitor = new TestApiClient(app.baseUrl);
  const legacyRoot = path.join(app.dataRoot, 'paired-beta');

  expect((await admin.request('GET', '/api/auth/bootstrap')).data).toMatchObject({
    authenticated: true, betaAvailable: true, user: { id: userId, role: 'admin' },
  });
  for (const client of [visitor, ordinary]) {
    expect((await client.request('GET', '/api/auth/bootstrap')).data.betaAvailable).not.toBe(true);
    for (const endpoint of ['/beta/', betaAsset]) {
      const response = await client.request('GET', endpoint);
      expect([401, 403], endpoint).toContain(response.status);
      expect(JSON.stringify(response.data)).not.toMatch(/main-root|beta-root|betaFixture/);
      expect(response.headers.get('cache-control')).toContain('no-store');
    }
  }

  for (const [method, endpoint, expected] of [
    ['GET', '/beta/', 'beta-root'],
    ['GET', betaAsset, 'betaFixture'],
    ['HEAD', betaAsset, ''],
  ] as const) {
    const response = await admin.request<string>(method, endpoint);
    expect(response.status, endpoint).toBe(200);
    expect(response.data).toContain(expected);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.getSetCookie()).toHaveLength(0);
    if (endpoint === '/beta/') expect(response.headers.get('vary')).toBe('*');
  }
  for (const [method, endpoint] of [
    ['GET', '/beta/api/auth/bootstrap'],
    ['GET', '/beta/api/ws'],
    ['GET', '/beta/assets/missing.js'],
    ['POST', '/beta/api/auth/register'],
  ] as const) {
    const response = await admin.request(method, endpoint, method === 'POST' ? {} : undefined);
    expect(response.status, endpoint).toBe(404);
    expect(JSON.stringify(response.data)).not.toMatch(/main-root|beta-root/);
  }
  expect(fs.existsSync(legacyRoot)).toBe(false);
  expect((await ordinary.request('GET', '/api/auth/me')).data).toMatchObject({ user: { role: 'user' } });
  expect((await admin.request('GET', '/api/agy/status')).data).toMatchObject({
    profile: { authStatus: 'authenticated', accountLabel: 'beta-stable-admin@example.test' },
  });
  expect((await admin.request('POST', '/api/auth/logout')).status).toBe(200);
  for (const endpoint of ['/beta/', betaAsset]) {
    expect([401, 403], endpoint).toContain((await admin.request('GET', endpoint)).status);
  }
});

it('never reads or migrates legacy beta data when serving the frontend-only beta', async () => {
  const app = await launch('ready');
  const root = path.join(app.dataRoot, 'paired-beta');
  const legacy = path.join(root, 'preview.sqlite');
  const fixture = Buffer.from('legacy beta state is not input to the shared backend');
  fs.mkdirSync(root);
  fs.writeFileSync(legacy, fixture, { mode: 0o600 });
  const { client } = await signIn(app, 'beta-legacy-admin');
  expect((await client.request('GET', '/beta/')).status).toBe(200);
  expect((await client.request('GET', betaAsset)).status).toBe(200);
  expect(fs.readdirSync(root)).toEqual(['preview.sqlite']);
  expect(fs.readFileSync(legacy)).toEqual(fixture);
});

it('activates independently released beta UI after startup without changing stable runtime, keeps previous assets, and fails closed', async () => {
  const app = await launch('missing');
  const { client: admin } = await signIn(app, 'beta-release-admin');
  const { client: ordinary } = await signIn(app, 'beta-release-user');
  const initialHealth = (await admin.request('GET', '/api/health')).data;
  const updateRoot = path.join(app.dataRoot, 'beta-ui-releases');
  const active = path.join(updateRoot, 'active.json');
  const install = (version: string, apiVersion = 1) => {
    const tag = 'beta-v' + version;
    const dir = path.join(updateRoot, 'releases', tag);
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'BUILD_INFO.json'), JSON.stringify({ channel: 'beta', apiVersion, version, tag, commitSha: 'a'.repeat(40) }));
    fs.writeFileSync(path.join(dir, 'index.html'), `<html><head><title>${tag}</title><script src="/beta/assets/${tag}.js"></script></head></html>`);
    fs.writeFileSync(path.join(dir, 'assets', tag + '.js'), `export const version = '${tag}';`);
    return tag;
  };
  const activate = (current: string, previous: string | null) => {
    fs.writeFileSync(active + '.tmp', JSON.stringify({ current, previous }));
    fs.renameSync(active + '.tmp', active);
  };
  expect((await admin.request('GET', '/api/auth/bootstrap')).data.betaAvailable).not.toBe(true);
  expect((await admin.request('GET', '/beta/')).status).toBe(404);
  const old = install('1.0.0');
  activate(old, null);
  expect((await admin.request('GET', '/api/auth/bootstrap')).data.betaAvailable).toBe(true);
  expect(await admin.request('GET', '/beta/version.json')).toMatchObject({ status: 200, data: { tag: old, apiVersion: 1 } });
  expect((await ordinary.request('GET', '/beta/version.json')).status).toBe(403);
  expect((await ordinary.request('GET', `/beta/assets/${old}.js`)).status).toBe(403);
  const latest = install('1.0.1');
  activate(latest, old);
  const applied = await admin.request<string>('GET', '/beta/');
  expect(applied.status).toBe(200);
  expect(applied.data).toContain(`name="agy-beta-release" content="${latest}"`);
  expect(applied.headers.get('vary')).toBe('*');
  expect((await admin.request('GET', `/beta/assets/${old}.js`)).status).toBe(200);
  expect((await admin.request('GET', `/beta/assets/${latest}.js`)).status).toBe(200);
  const incompatible = install('1.0.2', 9);
  activate(incompatible, latest);
  expect((await admin.request('GET', '/beta/version.json')).data).toMatchObject({ tag: latest });
  expect((await admin.request('GET', `/beta/assets/${incompatible}.js`)).status).toBe(404);
  expect((await admin.request<string>('GET', '/')).data).toContain('main-root');
  const finalHealth = (await admin.request('GET', '/api/health')).data;
  expect(finalHealth).toMatchObject({ buildId: initialHealth.buildId, version: initialHealth.version, shortSha: initialHealth.shortSha });
  expect(fs.existsSync(path.join(app.dataRoot, 'paired-beta'))).toBe(false);
});
