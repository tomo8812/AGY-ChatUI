import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import {
  BUILTIN_SKILLS_MANIFEST_FILE, computeDirectoryDigest, DEFAULT_DOCUMENT_SKILLS,
} from './fetch-anthropic-skills.mjs';

export async function verifyInstalledSkillCatalog(catalogDir) {
  const expected = [...DEFAULT_DOCUMENT_SKILLS].sort();
  async function installedStat(file, label) {
    try {
      return await lstat(file);
    } catch (cause) {
      throw new Error(`Installed document skill catalog is missing or unreadable: ${label}`, { cause });
    }
  }
  assert.ok((await installedStat(catalogDir, 'builtin-skills')).isDirectory(), 'Installed builtin-skills must be a directory');
  const manifestPath = join(catalogDir, BUILTIN_SKILLS_MANIFEST_FILE);
  assert.ok((await installedStat(manifestPath, BUILTIN_SKILLS_MANIFEST_FILE)).isFile(), 'Installed document skill manifest must be a regular file');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (cause) {
    throw new Error('Installed document skill manifest is unreadable or invalid', { cause });
  }
  assert.ok(manifest?.skills && typeof manifest.skills === 'object', 'Installed document skill manifest has no skill inventory');
  assert.deepEqual(Object.keys(manifest.skills).sort(), expected, 'Installed document skill manifest does not match the release inventory');
  const entries = await readdir(catalogDir);
  assert.deepEqual(entries.sort(), [...expected, BUILTIN_SKILLS_MANIFEST_FILE].sort(), 'Installed document skill catalog does not match the release inventory');

  async function assertRegularTree(dir, label) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = `${label}/${entry.name}`;
      if (entry.isDirectory()) await assertRegularTree(join(dir, entry.name), rel);
      else assert.ok(entry.isFile(), `Installed document skill contains a non-regular file: ${rel}`);
    }
  }
  const overall = createHash('sha256');
  for (const slug of expected) {
    const skillDir = join(catalogDir, slug);
    const definitionPath = join(skillDir, 'SKILL.md');
    assert.ok((await installedStat(skillDir, slug)).isDirectory(), `Installed document skill must be a directory: ${slug}`);
    await assertRegularTree(skillDir, slug);
    assert.ok((await installedStat(definitionPath, `${slug}/SKILL.md`)).isFile(), `Installed document skill definition must be a regular file: ${slug}/SKILL.md`);
    assert.ok((await readFile(definitionPath, 'utf8')).trim(), `Installed document skill definition is empty: ${slug}/SKILL.md`);
    const actual = computeDirectoryDigest(skillDir);
    assert.deepEqual(actual, manifest.skills[slug], `Installed document skill files do not match the manifest: ${slug}`);
    overall.update(`${slug}:${actual.sha256}\n`);
  }
  assert.equal(overall.digest('hex'), manifest.manifestDigest, 'Installed document skill catalog digest does not match the manifest');
}

async function verifyRuntimeBundle() {
  assert.notEqual(process.getuid?.(), 0, 'The isolated runtime verification must run as a non-root user.');
  const input = resolve(process.argv[2] ?? '.');
  const archive = join(input, 'antigravity-chat-bundle.tar.gz');
  const expectedBetaSha = process.argv[3] || null;
  if (expectedBetaSha) assert.match(expectedBetaSha, /^[a-f0-9]{40}$/);
  const work = await mkdtemp(join(tmpdir(), 'agy-runtime-verification-'));
  const release = join(work, 'release');
  const data = join(work, 'application-data');
  let child;
  let exitPromise;
  let secret;
  async function stop() {
    if (!child) return;
    const stopped = exitPromise;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const watchdog = setTimeout(() => child.kill('SIGKILL'), 8_000);
    watchdog.unref();
    try {
      assert.deepEqual(await stopped, { code: 0, signal: null }, 'Server must stop cleanly');
    } finally {
      clearTimeout(watchdog);
      child = undefined;
    }
  }
  async function findLocalPort() {
    const socket = createServer();
    await new Promise((ok, fail) => socket.once('error', fail).listen(0, '127.0.0.1', ok));
    const address = socket.address();
    await new Promise((ok, fail) => socket.close((error) => error ? fail(error) : ok()));
    return address.port;
  }
  async function start(info) {
    const port = await findLocalPort();
    const base = `http://127.0.0.1:${port}`;
    let output = '';
    child = spawn(process.execPath, ['server/dist/index.js'], {
      cwd: release,
      // Explicitly avoid inheriting deployment credentials, external endpoints or a host config.
      env: {
        PATH: process.env.PATH, HOME: work, NODE_ENV: 'production',
        HOST: '127.0.0.1', PORT: String(port), DATA_ROOT: data,
        AGY_MODE: 'real', INSTALL_DOC_RUNTIME: '0', SECURE_COOKIES: 'never',
        SESSION_SECRET: secret, ALLOW_PUBLIC_SIGNUP: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    exitPromise = new Promise((yes, fail) => {
      child.once('error', fail);
      child.once('exit', (code, signal) => yes({ code, signal }));
    });
    exitPromise.catch(() => {});
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => { output = (output + chunk).slice(-8000); });
    }
    const deadline = Date.now() + 12_000;
    do {
      if (child.exitCode !== null || child.signalCode !== null) break;
      const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(500) }).catch(() => null);
      if (health?.ok) {
        const { ok, version, buildId, shortSha } = await health.json();
        assert.deepEqual({ ok, version, buildId, shortSha }, {
          ok: true, version: info.version, buildId: info.buildId, shortSha: info.shortSha,
        });
        return base;
      }
      await wait(80);
    } while (Date.now() < deadline);
    throw new Error(`Packaged runtime did not become healthy:\n${output}`);
  }
  const username = 'bundle_check';
  const password = randomBytes(20).toString('base64url');
  const credentials = { username, password };
  async function post(base, path, body) {
    return fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
  }
  try {
    const info = JSON.parse(await readFile(join(input, 'BUILD_INFO.json'), 'utf8'));
    assert.match(info.buildId, /^[a-f0-9]{16}$/);
    assert.equal(info.healthBuildIdContract, 1);
    assert.match(info.commitSha, /^[a-f0-9]{40}$/);
    const marker = (await readFile(archive + '.sha256', 'utf8')).trim().split(/\s+/);
    assert.equal(marker[1], 'antigravity-chat-bundle.tar.gz');
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(archive)) digest.update(chunk);
    assert.equal(digest.digest('hex'), marker[0]);

    await mkdir(release);
    execFileSync('bash', [
      fileURLToPath(new URL('../deploy/apply-bundle.sh', import.meta.url)),
      archive, '--sha256', archive + '.sha256', '--no-restart',
    ], { env: { PATH: process.env.PATH, HOME: work, APP_DIR: release }, stdio: 'inherit' });
    assert.deepEqual(JSON.parse(await readFile(join(release, 'BUILD_INFO.json'), 'utf8')), info);
    for (const file of ['package.json','server/package.json','web/package.json']) {
      assert.equal(JSON.parse(await readFile(join(release,file),'utf8')).version, info.version);
    }
    await verifyInstalledSkillCatalog(join(release, 'builtin-skills'));
    const embeddedBeta = join(release, 'server/dist/beta-ui');
    await assert.rejects(lstat(join(release, 'server/dist/beta')), { code: 'ENOENT' });
    const betaInfoPath = join(embeddedBeta, 'BUILD_INFO.json');
    let embeddedBetaInfo;
    try {
      embeddedBetaInfo = JSON.parse(await readFile(betaInfoPath, 'utf8'));
    } catch (error) {
      if (expectedBetaSha || error.code !== 'ENOENT') throw error;
    }
    if (embeddedBetaInfo) {
      assert.match(embeddedBetaInfo.commitSha, /^[a-f0-9]{40}$/);
      if (expectedBetaSha) assert.equal(embeddedBetaInfo.commitSha, expectedBetaSha);
      assert.equal(embeddedBetaInfo.version, info.version);
      assert.deepEqual((await readdir(embeddedBeta)).sort(), ['BUILD_INFO.json', 'web']);
      assert.deepEqual(await readdir(join(embeddedBeta, 'web')), ['dist']);
      const betaDist = join(embeddedBeta, 'web/dist');
      assert.deepEqual((await readdir(betaDist)).sort(), ['assets', 'index.html'],
        'Packaged beta must exclude its own server, dependencies, service worker, and manifest');
      assert.ok((await lstat(join(betaDist, 'index.html'))).isFile());
      assert.ok((await lstat(join(betaDist, 'assets'))).isDirectory());
    }
    secret = randomBytes(32).toString('hex');
    let base = await start(info);
    const landing = await fetch(base + '/?chatId=initial', { signal: AbortSignal.timeout(5000) });
    assert.equal(landing.status, 200);
    assert.match(landing.headers.get('cache-control') ?? '', /no-store/);
    const html = await landing.text();
    const fromHtml = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), ([, url]) => url);
    assert.ok(fromHtml.length, 'Product HTML must reference built assets');
    for (const asset of new Set(fromHtml)) {
      const response = await fetch(base + asset, { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200, asset);
      assert.match(response.headers.get('cache-control') ?? '', /immutable/);
      assert.ok((await response.arrayBuffer()).byteLength > 0, asset);
    }
    const staleAsset = await fetch(base + '/assets/old-release-chunk-000000.js?from=open-tab', {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(staleAsset.status, 404, 'An old tab must not get the SPA HTML as a stale JavaScript chunk');
    assert.match(staleAsset.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await staleAsset.json(), { error: 'ASSET_NOT_FOUND' });
    const manifest = await fetch(base + '/manifest.webmanifest');
    assert.equal(manifest.status, 200);
    assert.ok((await manifest.json()).name);
    const serviceWorker = await fetch(base + '/sw.js');
    assert.equal(serviceWorker.status, 200);
    assert.match(serviceWorker.headers.get('cache-control') ?? '', /no-store/);
    assert.ok((await serviceWorker.text()).includes(info.version), 'Service worker cache must identify the release');

    const registration = await post(base, '/api/auth/register', credentials);
    assert.equal(registration.status, 201, await registration.clone().text());
    const before = (await registration.json()).user;
    assert.ok(before.id);
    if (embeddedBetaInfo) {
      const betaBase = base + '/beta/';
      const headers = { cookie: registration.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') };
      assert.ok(headers.cookie, 'Admin registration must issue a session');
      const options = { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) };
      // A direct beta request must use the normal session; there is no beta
      // login/registration step and no unauthenticated preview of the bundle.
      const anonymous = await fetch(betaBase, { ...options, headers: {} });
      assert.ok([302, 303, 401, 403, 404].includes(anonymous.status), await anonymous.text());
      const betaLanding = await fetch(betaBase, options);
      assert.equal(betaLanding.status, 200, await betaLanding.clone().text());
      assert.match(betaLanding.headers.get('cache-control') ?? '', /no-store/);
      const betaHtml = await betaLanding.text();
      const betaAssets = Array.from(betaHtml.matchAll(/(?:src|href)="(\/beta\/assets\/[^"]+)"/g), ([, url]) => url);
      assert.ok(betaAssets.length, 'Beta HTML must reference its scoped assets');
      for (const asset of new Set(betaAssets)) {
        const denied = await fetch(base + asset, { ...options, headers: {} });
        assert.ok([302, 303, 401, 403, 404].includes(denied.status), asset);
        const allowed = await fetch(base + asset, options);
        assert.equal(allowed.status, 200, asset);
        assert.match(allowed.headers.get('cache-control') ?? '', /no-store/, asset);
        assert.ok((await allowed.arrayBuffer()).byteLength > 0, asset);
      }
      const betaBoot = await fetch(base + '/api/auth/bootstrap', options);
      const betaApi = await fetch(betaBase + 'api/auth/bootstrap', options);
      assert.equal(betaApi.status, 404, 'The beta must not mount a separate API');
      await assert.rejects(lstat(join(data, 'paired-beta')), { code: 'ENOENT' });
      assert.equal(betaBoot.status, 200, await betaBoot.clone().text());
      const betaUser = await betaBoot.json();
      assert.equal(betaUser.authenticated, true);
      assert.equal(betaUser.user.id, before.id, 'Beta must use the existing admin session identity');
      assert.equal(betaUser.user.role, 'admin');
      console.log('[D01] Pinned frontend-only beta, protected UI/assets, no separate API or data, and shared admin session passed.');
    }
    await stop();
    base = await start(info);
    const login = await post(base, '/api/auth/login', credentials);
    assert.equal(login.status, 200, await login.clone().text());
    assert.equal((await login.json()).user.id, before.id);
    await stop();
    console.log('[D01] Release archive checksum, installed document skill digests, production boot, web/PWA assets, and persisted login after restart passed.');
  } finally {
    try { await stop(); } finally { await rm(work, { recursive: true, force: true }); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verifyRuntimeBundle();
