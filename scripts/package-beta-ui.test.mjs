import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { archiveName, buildIdentity, packageBeta, selectVersion, verifyArchive } from './package-beta-ui.mjs';

const sha = 'a'.repeat(40);
const fixtureHtml = '<!doctype html><script type="module" src="/beta/assets/entry.js"></script>';
const fixture = (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'agy-beta-package-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  fs.mkdirSync(join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(join(dist, 'index.html'), fixtureHtml);
  fs.writeFileSync(join(dist, 'assets', 'entry.js'), 'export {};\n');
  return { root, dist, output: join(root, 'out') };
};

test('separate beta numbering ignores main versions, is numeric, allows explicit bumps, and is replayable', () => {
  assert.equal(selectVersion(['v99.99.99'], []), '1.0.0');
  const tags = ['v99.99.99', 'beta-v1.0.9', 'beta-v1.0.10', 'beta-v1.00.12', 'random'];
  assert.equal(selectVersion(tags, []), '1.0.11');
  assert.equal(selectVersion(tags, ['beta-v1.0.10']), '1.0.10');
  assert.equal(selectVersion(tags, [], '1.1.0'), '1.1.0');
  assert.throws(() => selectVersion(tags, [], '1.0.10'), /newer/);
  assert.throws(() => selectVersion(tags, [], 'v1.1.0'), /X.Y.Z/);
  assert.throws(() => buildIdentity('1.0.1', 'abc'), /SHA/);
});

test('packages deterministic root-level files and verifies exact beta identity and checksum', (t) => {
  const { root, dist, output } = fixture(t);
  const second = join(root, 'second');
  const first = packageBeta(dist, output, '1.0.1', sha);
  fs.utimesSync(join(dist, 'assets', 'entry.js'), new Date(), new Date());
  const another = packageBeta(dist, second, '1.0.1', sha);
  assert.deepEqual(first, another);
  assert.deepEqual(first, verifyArchive(output, '1.0.1', sha));
  assert.deepEqual(
    spawnSync('tar', ['-tzf', join(output, archiveName)], { encoding: 'utf8' }).stdout.trim().split('\n'),
    ['BUILD_INFO.json', 'index.html', 'assets/', 'assets/entry.js'],
  );
  assert.throws(() => verifyArchive(output, '1.0.2', sha), /identity/);
  assert.throws(() => verifyArchive(output, '1.0.1', 'b'.repeat(40)), /identity/);
  fs.appendFileSync(join(output, archiveName), 'changed');
  assert.throws(() => verifyArchive(output, '1.0.1', sha), /checksum/);
});

test('package rejects PWA/server assets, symlinks, root references, and missing assets', (t) => {
  const { dist, output } = fixture(t);
  const index = join(dist, 'index.html');
  const injected = join(dist, 'sw.js');
  fs.writeFileSync(injected, 'test');
  assert.throws(() => packageBeta(dist, output, '1.0.1', sha), /only index/);
  fs.rmSync(injected);
  fs.symlinkSync('entry.js', join(dist, 'assets', 'nested.js'));
  assert.throws(() => packageBeta(dist, output, '1.0.1', sha), /Unexpected file type/);
  fs.rmSync(join(dist, 'assets', 'nested.js'));
  fs.writeFileSync(index, fixtureHtml.replace('/beta/assets/', '/assets/'));
  assert.throws(() => packageBeta(dist, output, '1.0.1', sha), /outside/);
  fs.writeFileSync(index, fixtureHtml.replace('entry.js', 'missing.js'));
  assert.throws(() => packageBeta(dist, output, '1.0.1', sha), /outside/);
  fs.writeFileSync(index, fixtureHtml);
  fs.writeFileSync(join(dist, 'assets', 'service-worker.js'), 'test');
  assert.throws(() => packageBeta(dist, output, '1.0.1', sha), /Unexpected beta asset/);
  assert.equal(fs.existsSync(join(output, archiveName)), false);
});

test('archive verifier rejects extra files even with matching archive hash', (t) => {
  const { dist, output } = fixture(t);
  fs.mkdirSync(output);
  fs.writeFileSync(join(dist, 'BUILD_INFO.json'), JSON.stringify(buildIdentity('1.0.1', sha)));
  fs.writeFileSync(join(dist, 'sw.js'), 'test');
  const archive = join(output, archiveName);
  const result = spawnSync('tar', ['--format=ustar', '-C', dist, '-czf', archive, 'BUILD_INFO.json', 'index.html', 'assets', 'sw.js']);
  assert.equal(result.status, 0);
  const sha256 = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  fs.writeFileSync(archive + '.sha256', sha256 + '  ' + archiveName + '\n');
  assert.throws(() => verifyArchive(output, '1.0.1', sha), /Unexpected beta tar member/);
});

test('repack never overwrites existing release assets, even when only checksum exists', (t) => {
  const { root, dist, output } = fixture(t);
  packageBeta(dist, output, '1.0.1', sha);
  const prior = fs.readFileSync(join(output, archiveName));
  fs.appendFileSync(join(dist, 'assets', 'entry.js'), '// updated');
  assert.throws(() => packageBeta(dist, output, '1.0.1', sha), { code: 'EEXIST' });
  assert.deepEqual(fs.readFileSync(join(output, archiveName)), prior);
  const second = join(root, 'partial');
  fs.mkdirSync(second);
  fs.writeFileSync(join(second, archiveName + '.sha256'), 'original checksum');
  assert.throws(() => packageBeta(dist, second, '1.0.1', sha), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(join(second, archiveName + '.sha256'), 'utf8'), 'original checksum');
  assert.equal(fs.existsSync(join(second, archiveName)), false);
});

test('both CI jobs are restricted to dev and publication requires non-latest prerelease assets', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/beta-release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /push:\s+branches: \[dev\]/);
  assert.equal([...workflow.matchAll(/if: github\.ref == 'refs\/heads\/dev'/g)].length, 2);
  assert.match(workflow, /needs: build/);
  assert.match(workflow, /VITE_BETA_SHARED_BACKEND: '1'/);
  assert.match(workflow, /--verify-tag --prerelease --latest=false/);
  assert.doesNotMatch(workflow, /--clobber|--force|publish-runtime-release|antigravity-chat-bundle/);
  assert.match(workflow, /git push origin "\$GITHUB_SHA:\$ref"/);
});
