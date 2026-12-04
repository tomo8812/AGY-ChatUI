import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveFromGitRepo } from './version.mjs';

const publish = fileURLToPath(new URL('./publish-runtime-release.sh', import.meta.url));
const archive = 'antigravity-chat-bundle.tar.gz';
const files = [archive, archive + '.sha256', 'BUILD_INFO.json'];

function put(root, rel, content, mode = 0o644) {
  const output = path.join(root, rel);
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, content, { mode });
  return output;
}

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agy-publish-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, 'source');
  const remote = path.join(root, 'local-remote');
  const gh = path.join(root, 'fake-gh');
  const released = path.join(root, 'release-assets');
  const calls = path.join(root, 'calls');
  const env = {
    HOME: root, PATH: `${gh}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test',
    GITHUB_REPOSITORY: 'fixture/agy', RELEASE_TAG: 'v1.2.3', RELEASE_VERSION: '1.2.3',
    RELEASE_STORE: released, GH_CALLS: calls,
  };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: checkout, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  mkdirSync(checkout);
  git('init', '-b', 'main');
  git('init', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  put(checkout, 'package.json', '{"name":"release-fixture","version":"1.2.3"}');
  put(checkout, 'scripts/version.mjs', readFileSync(new URL('./version.mjs', import.meta.url)));
  git('add', '.'); git('commit', '-m', 'initial release source');
  const older = git('rev-parse', 'HEAD');
  put(checkout, 'source', 'different source');
  git('add', '.'); git('commit', '-m', 'feat: new source');
  const current = git('rev-parse', 'HEAD');
  git('push', 'origin', 'main');
  put(root, 'calls', '');
  put(gh, 'gh', `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const [a,b,c,...rest] = process.argv.slice(2);
fs.appendFileSync(process.env.GH_CALLS, JSON.stringify([a,b,c,...rest]) + '\\n');
const release = process.env.RELEASE_STORE;
const files = ${JSON.stringify(files)};
if (a === 'api' && b === 'repos/fixture/agy/releases/tags/v1.2.3') {
  if (process.env.GH_MODE === 'lookup-503') { console.error('gh: Unavailable (HTTP 503)'); process.exit(1); }
  if (!fs.existsSync(release)) { console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
  console.log(JSON.stringify({ tag_name: 'v1.2.3', draft: false, prerelease: false,
    assets: fs.readdirSync(release).map(name => ({name})) }));
} else if (a === 'release' && b === 'create' && c === 'v1.2.3') {
  if (!rest.includes('--verify-tag') || fs.existsSync(release)) process.exit(95);
  fs.mkdirSync(release);
  for (const file of rest.slice(0, 3)) fs.copyFileSync(file, path.join(release, path.basename(file)));
} else if (a === 'release' && b === 'download' && c === 'v1.2.3') {
  const destination = rest[rest.indexOf('--dir') + 1];
  for (const file of files) fs.copyFileSync(path.join(release, file), path.join(destination, file));
} else {
  process.exit(98);
}
`, 0o700);

  function candidate(label, sha = current) {
    const dir = path.join(root, label);
    const metadata = JSON.stringify({ version: '1.2.3', tag: 'v1.2.3', commitSha: sha, buildId: label, healthBuildIdContract: 1 });
    put(dir, 'BUILD_INFO.json', metadata);
    put(dir, 'contents', label);
    const tar = spawnSync('tar', ['-czf', path.join(dir, archive), '-C', dir, 'BUILD_INFO.json', 'contents'], { encoding: 'utf8' });
    assert.equal(tar.status, 0, tar.stderr);
    const digest = createHash('sha256').update(readFileSync(path.join(dir, archive))).digest('hex');
    put(dir, archive + '.sha256', `${digest}  ${archive}\n`);
    return dir;
  }
  function run(input, { mode = '', sha = current } = {}) {
    const canonical = mkdtempSync(path.join(root, 'canonical-'));
    const result = spawnSync('/bin/bash', [publish, input, canonical], {
      cwd: checkout, env: { ...env, GITHUB_SHA: sha, GH_MODE: mode }, encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(result.error);
    return { ...result, canonical };
  }
  return {
    git, checkout, older, current, released, candidate, run,
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(JSON.parse),
  };
}

test('an explicit SemVer cannot reuse a tag on another commit, but resolves an annotated same-commit rerun', (t) => {
  const f = fixture(t);
  f.git('tag', '-a', 'v1.2.3', f.older, '-m', 'old annotated tag');
  assert.throws(() => resolveFromGitRepo(f.checkout, { sha: f.current, version: '1.2.3' }), /tag v1\.2\.3 already belongs to a different commit/);
  const rerun = resolveFromGitRepo(f.checkout, { sha: f.older, version: '1.2.3' });
  assert.equal(rerun.releaseTag, 'v1.2.3');
  assert.equal(rerun.alreadyTagged, true);
});

test('publication rechecks a stale local view against annotated remote tags and makes no release API call on mismatch', (t) => {
  const f = fixture(t);
  f.git('tag', '-a', 'v1.2.3', f.older, '-m', 'remote old tag');
  f.git('push', 'origin', 'refs/tags/v1.2.3');
  f.git('tag', '-d', 'v1.2.3');
  const result = f.run(f.candidate('current'));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Remote tag v1\.2\.3 already points to a different commit/);
  assert.deepEqual(f.calls(), []);
  assert.equal(f.git('ls-remote', '--tags', 'origin', 'refs/tags/v1.2.3^{}').split(/\s/)[0], f.older);
});

test('fresh publication then a same-commit rerun preserve and export the originally published bytes', (t) => {
  const f = fixture(t);
  const candidate = f.candidate('first-built');
  const first = f.run(candidate);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(f.git('ls-remote', '--tags', 'origin', 'refs/tags/v1.2.3^{}').split(/\s/)[0], f.current);
  const rerunInput = f.candidate('different-rerun-bytes');
  const second = f.run(rerunInput);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /keeping its published assets/);
  for (const file of files) {
    assert.deepEqual(readFileSync(path.join(second.canonical, file)), readFileSync(path.join(candidate, file)));
    assert.deepEqual(readFileSync(path.join(first.canonical, file)), readFileSync(path.join(f.released, file)));
  }
  assert.deepEqual(f.calls().filter((args) => args[0] === 'release').map(([, action]) => action), ['create', 'download']);
  assert.notDeepEqual(readFileSync(path.join(rerunInput, archive)), readFileSync(path.join(second.canonical, archive)));
});

test('a release lookup failure and an incomplete or corrupt existing release never trigger asset replacement', (t) => {
  const f = fixture(t);
  const input = f.candidate('candidate');
  const transient = f.run(input, { mode: 'lookup-503' });
  assert.notEqual(transient.status, 0);
  assert.match(transient.stderr, /Could not determine whether release/);
  assert.equal(f.git('ls-remote', '--tags', 'origin'), '');
  f.git('tag', 'v1.2.3', f.current);
  f.git('push', 'origin', 'refs/tags/v1.2.3');
  mkdirSync(f.released);
  cpSync(path.join(input, 'BUILD_INFO.json'), path.join(f.released, 'BUILD_INFO.json'));
  const incomplete = f.run(input);
  assert.notEqual(incomplete.status, 0);
  assert.match(incomplete.stderr, /not a complete published bundle/);
  cpSync(path.join(input, archive), path.join(f.released, archive));
  put(f.released, archive + '.sha256', 'bad digest\n');
  const corrupt = f.run(input);
  assert.notEqual(corrupt.status, 0);
  assert.match(corrupt.stderr, /bundle checksum mismatch/);
  assert.deepEqual(readdirSync(corrupt.canonical), []);
  assert.deepEqual(f.calls().filter((args) => args[0] === 'release').map(([, action]) => action), ['download']);
  assert.ok(existsSync(path.join(f.released, archive)));
});
