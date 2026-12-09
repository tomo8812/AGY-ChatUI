import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const autoUpdate = fileURLToPath(new URL('../deploy/auto-update.sh', import.meta.url));
const realApply = fileURLToPath(new URL('../deploy/apply-bundle.sh', import.meta.url));
assert.notEqual(process.getuid?.(), 0, 'This isolated updater test must run as a non-root user.');

function put(root, rel, content, mode = 0o644) {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, { mode });
  return file;
}

function fixture(t, legacy = false) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-updater-activation-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const origin = path.join(tmp, 'local-origin');
  const app = path.join(tmp, 'app');
  const bin = path.join(tmp, 'boundary');
  const assets = path.join(tmp, 'assets');
  const log = path.join(tmp, 'operations.log');
  const tmpDir = path.join(tmp, 'stage');
  mkdirSync(tmpDir);
  const baseEnv = {
    NPM_CONFIG_OFFLINE: 'true', NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    HOME: tmp,
    TMPDIR: tmpDir,
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test',
  };
  const git = (cwd, ...args) => {
    const run = spawnSync('git', args, { cwd, env: baseEnv, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };

  mkdirSync(origin);
  git(origin, 'init', '-b', 'main');
  put(origin, '.gitignore', 'BUILD_INFO.json\n.bundle-*\nserver/dist/\nweb/dist/\nbuiltin-skills/\n.env\nstore/\nnode_modules/\n');
  const workspaceRoot = { name: 'local-fixture-only', version: '1.0.0', workspaces: ['server', 'web'] };
  put(origin, 'package.json', JSON.stringify({
    ...workspaceRoot, scripts: { build: 'node local-fixture-build.cjs' },
  }));
  const serverPackage = { name: 'fixture-server', version: '1.0.0' };
  const webPackage = { name: 'fixture-web', version: '1.0.0' };
  put(origin, 'server/package.json', JSON.stringify(serverPackage));
  put(origin, 'web/package.json', JSON.stringify(webPackage));
  put(origin, 'package-lock.json', JSON.stringify({
    name: workspaceRoot.name, version: workspaceRoot.version, lockfileVersion: 3, packages: {
      '': workspaceRoot, server: serverPackage, web: webPackage,
      'node_modules/fixture-server': { resolved: 'server', link: true },
      'node_modules/fixture-web': { resolved: 'web', link: true },
    },
  }));
  put(origin, 'server/scripts/fixture', 'packaged server fixture');
  put(origin, 'scripts/version.mjs', readFileSync(new URL('./version.mjs', import.meta.url)));
  put(origin, 'scripts/package-runtime-bundle.sh', readFileSync(new URL('./package-runtime-bundle.sh', import.meta.url)));
  put(origin, 'scripts/fetch-anthropic-skills.mjs', `
import fs from 'node:fs'; import path from 'node:path';
const directory = process.argv.at(-1);
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, '.builtin-skills-manifest.json'), '{}');
`);
  put(origin, 'local-fixture-build.cjs', `
const fs = require('node:fs');
fs.appendFileSync(process.env.BOUNDARY_LOG, 'git-build\\n' + 'build-dir ' + process.cwd() + '\\n');
fs.mkdirSync('server/dist', { recursive: true });
fs.writeFileSync('server/dist/index.js', '// staged next runtime\\n');
if (process.env.TEST_MODE === 'git-build-fail') process.exit(37);
fs.writeFileSync('server/dist/app.js', '// staged server\\n');
fs.mkdirSync('web/dist', { recursive: true });
fs.writeFileSync('web/dist/index.html', '<title>Staged site</title>');
fs.writeFileSync('web/dist/sw.js', 'const CACHE_NAME = "agy-chat-v1.0.0";');
`);
  put(origin, 'checkout-source.txt', 'previous source\n');
  put(origin, 'deploy/apply-bundle.sh', `#!/bin/sh
set -eu
printf 'apply %s\n' "$*" >> "$BOUNDARY_LOG"
export PATH="$BOUNDARY_BIN:$PATH"
exec /bin/bash "$REAL_APPLY" "$@"
`, 0o755);
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'old release');
  const before = git(origin, 'rev-parse', 'HEAD');
  git(tmp, 'clone', '--local', origin, app);
  put(origin, 'checkout-source.txt', 'next source\n');
  git(origin, 'add', 'checkout-source.txt');
  git(origin, 'commit', '-m', 'new release');
  git(origin, 'tag', 'v1.1.0');
  const after = git(origin, 'rev-parse', 'HEAD');
  const build = (version, commitSha, buildId) => ({ version, tag: `v${version}`, commitSha, shortSha: commitSha.slice(0, 8), buildId });
  const old = build('1.0.0', before, 'old-release');
  const next = { ...build('1.1.0', after, 'next-release'), ...(!legacy && { healthBuildIdContract: 1 }) };

  put(app, 'node_modules/kept', 'preinstalled runtime\n');
  put(app, 'store/app.db', 'original data\n');
  put(app, '.env', 'old deployment configuration\n');
  put(app, 'server/dist/index.js', '// previous runtime\n');
  put(app, 'server/dist/app.js', '// previous server\n');
  put(app, 'web/dist/index.html', '<title>Previous site</title>\n');
  put(app, 'BUILD_INFO.json', JSON.stringify(old));
  const running = put(tmp, 'running.json', JSON.stringify(old));
  const unitFile = put(tmp, 'fixture.service', '[Service]\nEnvironment=AGY_BIN=/fixture/agy\n');

  put(bin, 'systemctl', `#!/bin/sh
set -eu
case "$1" in
  cat)
    test "$2" = fixture.service && test "$TEST_MODE" != missing-unit
    if [ "$TEST_MODE" = disappearing-unit ]; then
      test ! -f "$RUNNING_BUILD.unit-checked"
      touch "$RUNNING_BUILD.unit-checked"
    fi
    ;;
  restart)
    test "$2" = fixture.service
    build="$(cat "$APP_DIR/BUILD_INFO.json")"
    echo "restart $build" >> "$BOUNDARY_LOG"
    echo "source $(cat "$APP_DIR/checkout-source.txt")" >> "$BOUNDARY_LOG"
    cp "$APP_DIR/BUILD_INFO.json" "$RUNNING_BUILD"
    ;;
  stop) test "$2" = fixture.service; echo stop >> "$BOUNDARY_LOG"; rm -f "$RUNNING_BUILD" ;;
  is-active) test "$2" = --quiet && test "$3" = fixture.service && test -s "$RUNNING_BUILD" ;;
  *) exit 92 ;;
esac
`, 0o700);
  put(bin, 'curl', `#!/bin/sh
set -eu
test "$#" = 6 && test "$6" = http://127.0.0.1:32199/api/health
echo "health $(cat "$RUNNING_BUILD")" >> "$BOUNDARY_LOG"
if grep -q "$NEXT_SHA" "$RUNNING_BUILD"; then
  if [ "$TEST_MODE" = activation-fail ] || [ "$TEST_MODE" = git-health-fail ]; then exit 22; fi
  if [ "$TEST_MODE" = checkout-raced ]; then printf '%s\\n' 'new local change' >> "$APP_DIR/checkout-source.txt"; fi
fi
sed 's/^\{/{"ok":true,/' "$RUNNING_BUILD"
`, 0o700);
  const download = put(bin, 'release-curl', `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const local = args.find((arg) => arg.startsWith('http://127.0.0.1:'));
if (local) {
  const check = require('node:child_process').spawnSync(process.env.BOUNDARY_BIN + '/curl', args, { stdio: 'inherit' });
  process.exit(check.status ?? 1);
}
const url = args.find((arg) => arg.startsWith('https://'));
const dest = args[args.indexOf('-o') + 1];
const mode = process.env.TEST_MODE;
fs.appendFileSync(process.env.BOUNDARY_LOG, 'download ' + url + '\\n');
if (url.startsWith('https://api.github.com/repos/fixture/release/')) {
  const list = url.includes('releases?');
  if (mode === 'lookup-transient') { process.stdout.write('503'); process.exit(22); }
  if (mode === 'lookup-malformed') { fs.writeFileSync(dest, '{}'); process.exit(0); }
  if (mode === 'unavailable' && !list) { process.stdout.write('404'); process.exit(22); }
  const assets = ['BUILD_INFO.json','antigravity-chat-bundle.tar.gz.sha256','antigravity-chat-bundle.tar.gz'].map(name =>
    ({name, url: 'https://downloads.invalid/' + name}));
  const release = {tag_name: 'v1.1.0', assets, draft:false, prerelease:false};
  if (list && (mode === 'beta-pages-saturated' || (mode === 'many-beta-before-stable' && !new URL(url).searchParams.has('page')))) {
    fs.writeFileSync(dest, JSON.stringify(Array.from({length:30}, (_, i) => ({
      tag_name: 'beta-v1.0.' + i, prerelease: true, draft: false, assets: [],
    }))));
  } else fs.writeFileSync(dest, JSON.stringify(list ? (mode === 'unavailable' ? [] : [release]) : release));
} else if (url.startsWith('https://downloads.invalid/')) {
  const file = url.slice('https://downloads.invalid/'.length);
  if ((mode === 'metadata-download-fail' && file === 'BUILD_INFO.json') ||
      (mode === 'checksum-download-fail' && file.endsWith('.sha256')) ||
      (mode === 'bundle-download-fail' && file.endsWith('.tar.gz'))) process.exit(22);
  if (mode === 'invalid-metadata' && file === 'BUILD_INFO.json') fs.writeFileSync(dest, '{}');
  else if (mode === 'checksum-mismatch' && file.endsWith('.sha256')) fs.writeFileSync(dest, 'bad-checksum\\n');
  else if (['metadata-mismatch', 'metadata-commit-mismatch'].includes(mode) && file === 'BUILD_INFO.json') {
    const external = JSON.parse(fs.readFileSync(process.env.RELEASE_ASSETS + '/' + file, 'utf8'));
    const differentCommit = '0'.repeat(40);
    const mismatch = mode === 'metadata-mismatch'
      ? {buildId: 'different-valid-build'}
      : {commitSha: differentCommit, shortSha: differentCommit.slice(0, 8)};
    fs.writeFileSync(dest, JSON.stringify({ ...external, ...mismatch }));
  }
  else fs.copyFileSync(process.env.RELEASE_ASSETS + '/' + file, dest);
} else {
  process.exit(93);
}
`, 0o700);

  const payload = path.join(tmp, 'payload');
  put(payload, 'server/dist/index.js', '// next runtime\n');
  put(payload, 'server/dist/app.js', '// next server\n');
  put(payload, 'web/dist/index.html', '<title>Next site</title>\n');
  put(payload, 'BUILD_INFO.json', JSON.stringify(next));
  put(assets, 'BUILD_INFO.json', JSON.stringify(next));
  const archive = path.join(assets, 'antigravity-chat-bundle.tar.gz');
  const packed = spawnSync('tar', ['-czf', archive, '-C', payload, '.'], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  put(assets, 'antigravity-chat-bundle.tar.gz.sha256',
    `${createHash('sha256').update(readFileSync(archive)).digest('hex')}  antigravity-chat-bundle.tar.gz\n`);

  function update(mode, releaseTag = 'auto', deployMode = 'auto') {
    const result = spawnSync('/bin/bash', [autoUpdate], {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...baseEnv, APP_DIR: app, AGY_AUTO_UPDATE: 'false', AGY_MODE: 'mock',
        BOUNDARY_BIN: bin, BOUNDARY_LOG: log, REAL_APPLY: realApply, RUNNING_BUILD: running,
        RELEASE_ASSETS: assets, TEST_MODE: mode, NEXT_SHA: after, DEPLOY_MODE: deployMode, GITHUB_REPO: 'fixture/release',
        GITHUB_READ_TOKEN: 'fixture-token-not-a-credential', RELEASE_TAG: releaseTag,
        CURL_BIN: download, SYSTEMCTL_BIN: path.join(bin, 'systemctl'),
        LOCK_FILE: path.join(tmp, 'updater.lock'), ENV_FILE: path.join(tmp, 'no-env-file'),
        SERVICE_NAME: 'fixture.service', SYSTEMD_UNIT_FILE: unitFile,
        DEPLOY_HEALTH_URL: 'http://127.0.0.1:32199/api/health',
        DEPLOY_READY_ATTEMPTS: '2', DEPLOY_READY_DELAY: '0',
      },
    });
    assert.ifError(result.error);
    assert.deepEqual(readdirSync(tmpDir).filter((name) => /^acy-(?:release|git-update)-/.test(name)), [],
      'release downloads must be cleaned up after every outcome');
    return result;
  }
  function verifyPrevious() {
    assert.equal(git(app, 'rev-parse', 'HEAD'), before);
    assert.equal(readFileSync(path.join(app, 'checkout-source.txt'), 'utf8'), 'previous source\n');
    assert.equal(readFileSync(path.join(app, 'server/dist/index.js'), 'utf8'), '// previous runtime\n');
    assert.deepEqual(JSON.parse(readFileSync(path.join(app, 'BUILD_INFO.json'), 'utf8')), old);
    assert.deepEqual(JSON.parse(readFileSync(running, 'utf8')), old);
    assert.equal(readFileSync(path.join(app, 'store/app.db'), 'utf8'), 'original data\n');
    assert.equal(readFileSync(path.join(app, '.env'), 'utf8'), 'old deployment configuration\n');
    assert.equal(readFileSync(unitFile, 'utf8'), '[Service]\nEnvironment=AGY_BIN=/fixture/agy\n');
  }
  return {
    app, old, next, before, after, update, verifyPrevious,
    setRunning: (info) => writeFileSync(running, JSON.stringify(info)),
    clearTrace: () => writeFileSync(log, ''),
    run: () => JSON.parse(readFileSync(running, 'utf8')),
    head: () => git(app, 'rev-parse', 'HEAD'), trace: () => readFileSync(log, 'utf8'),
  };
}

for (const [mode, reason] of [
  ['metadata-download-fail', /download metadata/],
  ['invalid-metadata', /Invalid metadata/],
  ['checksum-download-fail', /download checksum/],
  ['bundle-download-fail', /download bundle/],
  ['checksum-mismatch', /Checksum mismatch/],
  ['activation-fail', /failed readiness checks/],
]) {
  test(`selected release: ${mode} fails without changing the live app or fast-forwarding into the Git fallback`, (t) => {
    const f = fixture(t);
    const run = f.update(mode);
    assert.notEqual(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stderr, reason);
    assert.match(run.stderr, /not falling back to a Git build/);
    assert.doesNotMatch(f.trace(), /^git-build$/m);
    f.verifyPrevious();
    if (mode === 'activation-fail') {
      assert.match(f.trace(), /^restart .*next-release/m);
      assert.match(f.trace(), /^restart .*old-release/m);
    } else {
      assert.doesNotMatch(f.trace(), /^restart /m);
    }
  });
}

test('a selected release activates successfully before advancing the checkout', (t) => {
  const f = fixture(t);
  const run = f.update('ok');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(f.head(), f.after);
  assert.deepEqual(f.run(), f.next);
  assert.match(f.trace(), /^apply .*--runtime-only$/m);
  assert.match(f.trace(), /^source previous source$/m);
  assert.match(f.trace(), /^health .*next-release/m);
  assert.doesNotMatch(f.trace(), /^git-build$/m);
});

test('authenticated stable discovery finds the normal release after a full page of dev beta prereleases', (t) => {
  const f = fixture(t);
  const run = f.update('many-beta-before-stable');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(f.head(), f.after);
  assert.deepEqual(f.run(), f.next);
  assert.match(f.trace(), /releases\?per_page=30$/m);
  assert.match(f.trace(), /releases\?per_page=30&page=2/);
  assert.doesNotMatch(f.trace(), /^git-build$/m);
});

test('a saturated beta release listing still uses the official Latest stable endpoint', (t) => {
  const f = fixture(t);
  const run = f.update('beta-pages-saturated');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(f.head(), f.after);
  assert.deepEqual(f.run(), f.next);
  assert.match(f.trace(), /releases\?per_page=30&page=20/);
  assert.match(f.trace(), /releases\/latest/);
  assert.doesNotMatch(f.trace(), /^git-build$/m);
});

test('a local checkout edit racing with activation is preserved and reported without another build', (t) => {
  const f = fixture(t);
  const run = f.update('checkout-raced');
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stderr, /bundle is active, but the Git checkout could not be advanced/);
  assert.equal(f.head(), f.before);
  assert.deepEqual(f.run(), f.next);
  assert.match(readFileSync(path.join(f.app, 'checkout-source.txt'), 'utf8'), /new local change/);
  assert.doesNotMatch(f.trace(), /^git-build$/m);
});

test('a missing automatic release keeps the local Git fallback', (t) => {
  const f = fixture(t);
  const run = f.update('unavailable');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(f.head(), f.after);
  assert.match(f.trace(), /^git-build$/m);
  assert.match(f.trace(), /^apply .*--require-service --runtime-only$/m);
  assert.equal(f.run().commitSha, f.after);
});

test('Git fallback stages a failed build without replacing active files and retries the same target successfully', (t) => {
  const f = fixture(t);
  const failed = f.update('git-build-fail', 'auto', 'git');
  assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
  assert.match(f.trace(), /^git-build$/m);
  assert.doesNotMatch(f.trace(), /^apply |^restart |^download /m);
  f.verifyPrevious();
  const success = f.update('ok', 'auto', 'git');
  assert.equal(success.status, 0, success.stdout + success.stderr);
  assert.equal(f.head(), f.after);
  assert.equal(f.run().commitSha, f.after);
  assert.equal(f.run().healthBuildIdContract, 1);
  assert.match(readFileSync(path.join(f.app, 'server/dist/index.js'), 'utf8'), /staged next runtime/);
  assert.equal(f.trace().split('\n').filter((entry) => entry === 'git-build').length, 2);
  assert.ok(f.trace().split('\n').filter((entry) => entry.startsWith('build-dir '))
    .every((entry) => entry.includes('/acy-git-update.') && entry.endsWith('/checkout')));
  assert.match(f.trace(), /^source previous source$/m);
});

test('failed readiness of a staged Git bundle restores the old installation and HEAD', (t) => {
  const f = fixture(t);
  const failed = f.update('git-health-fail', 'auto', 'git');
  assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /failed readiness checks/);
  assert.match(f.trace(), /^restart .*old-release/m);
  f.verifyPrevious();
});

for (const mode of ['lookup-transient', 'lookup-malformed']) {
  test(`release discovery ${mode} is not mistaken for absence`, (t) => {
    const f = fixture(t);
    const failed = f.update(mode);
    assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
    assert.match(failed.stderr, /not falling back to a Git build/);
    assert.doesNotMatch(f.trace(), /^git-build$|^apply |^restart /m);
    f.verifyPrevious();
  });
}

test('a missing pin skips and a selected failed pin reports the error; neither falls back', (t) => {
  const f = fixture(t);
  const unavailable = f.update('unavailable', '1.1.0');
  assert.equal(unavailable.status, 0, unavailable.stdout + unavailable.stderr);
  assert.match(unavailable.stdout, /pinned release tag v1\.1\.0 bundle is not available/);
  const failed = f.update('bundle-download-fail', 'v1.1.0');
  assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /Could not download bundle for v1\.1\.0/);
  assert.doesNotMatch(f.trace(), /^git-build$/m);
  f.verifyPrevious();
});

test('same-release timer skip requires a healthy matching runtime, not just the manifest', (t) => {
  const f = fixture(t);
  assert.equal(f.update('normal').status, 0);
  f.clearTrace();
  assert.equal(f.update('normal').status, 0);
  assert.match(f.trace(), /^health .*next-release/m);
  assert.doesNotMatch(f.trace(), /^apply |\.tar\.gz/m);

  for (const running of [f.old, { ...f.next, buildId: 'stale-same-commit' }]) {
    f.setRunning(running);
    f.clearTrace();
    const repaired = f.update('normal');
    assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
    assert.match(f.trace(), /^restart .*next-release/m);
    assert.deepEqual(f.run(), f.next);
  }
  // The installer must not take its digest shortcut using only the local
  // manifest when that manifest and the stale process agree with each other.
  const stale = { ...f.next, buildId: 'stale-same-commit' };
  put(f.app, 'BUILD_INFO.json', JSON.stringify(stale));
  f.setRunning(stale);
  f.clearTrace();
  const repaired = f.update('normal');
  assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
  assert.match(f.trace(), /^restart .*next-release/m);
  assert.deepEqual(f.run(), f.next);
});

test('a matching healthy legacy commit may report its computed build ID', (t) => {
  const f = fixture(t, true);
  assert.equal(f.update('normal').status, 0);
  f.setRunning({ ...f.next, buildId: 'legacy-computed-identity' });
  f.clearTrace();
  const skipped = f.update('normal');
  assert.equal(skipped.status, 0, skipped.stdout + skipped.stderr);
  assert.match(f.trace(), /^health .*legacy-computed-identity/m);
  assert.doesNotMatch(f.trace(), /^apply |\.tar\.gz/m);
});

for (const mode of ['missing-unit', 'disappearing-unit']) {
  test(`timer rejects a ${mode} with the existing checkout and runtime untouched`, (t) => {
    const f = fixture(t);
    const failed = f.update(mode);
    assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
    assert.match(failed.stderr, /Required service fixture.service is unavailable/);
    assert.match(failed.stderr, /not falling back to a Git build/);
    assert.doesNotMatch(f.trace(), /^restart |^git-build$/m);
    if (mode === 'disappearing-unit') assert.match(f.trace(), /^apply .*--require-service/m);
    f.verifyPrevious();
  });
}

test('a same-release timer run with a missing unit does not report successful skip', (t) => {
  const f = fixture(t);
  assert.equal(f.update('normal').status, 0);
  f.clearTrace();
  const failed = f.update('missing-unit');
  assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /Required service fixture.service is unavailable/);
  assert.doesNotMatch(f.trace(), /^apply |^restart |\.tar\.gz/m);
  assert.deepEqual(f.run(), f.next);
});

test('Git mode no-op checks the service and repairs a stale same-commit process through staging', (t) => {
  const f = fixture(t);
  const installed = f.update('normal', 'auto', 'git');
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  const current = f.run();
  assert.equal(current.commitSha, f.after);

  f.clearTrace();
  assert.equal(f.update('normal', 'auto', 'git').status, 0);
  assert.match(f.trace(), /^health /m);
  assert.doesNotMatch(f.trace(), /^git-build$|^apply /m);

  const stale = { ...current, buildId: 'stale-git-process' };
  f.setRunning(stale);
  f.clearTrace();
  const failed = f.update('git-build-fail', 'auto', 'git');
  assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
  assert.match(f.trace(), /^git-build$/m);
  assert.doesNotMatch(f.trace(), /^apply |^restart /m);
  assert.deepEqual(f.run(), stale);
  assert.equal(f.head(), f.after);

  f.clearTrace();
  const repaired = f.update('normal', 'auto', 'git');
  assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
  assert.match(f.trace(), /^git-build$/m);
  assert.match(f.trace(), /^restart /m);
  assert.equal(f.run().commitSha, f.after);
  assert.notEqual(f.run().buildId, stale.buildId);
  assert.equal(f.head(), f.after);

  f.clearTrace();
  const missing = f.update('missing-unit', 'auto', 'git');
  assert.notEqual(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /Required service fixture.service is unavailable/);
  assert.equal(f.trace(), '');
});

for (const mode of ['metadata-mismatch', 'metadata-commit-mismatch']) {
  test(`valid archive + checksum with ${mode} cannot reach activation`, (t) => {
    const f = fixture(t);
    const failed = f.update(mode);
    assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
    assert.match(failed.stderr, /Downloaded and embedded bundle metadata do not match/);
    assert.match(failed.stderr, /not falling back to a Git build/);
    assert.match(f.trace(), /download .*\.tar\.gz$/m);
    assert.doesNotMatch(f.trace(), /^apply |^restart |^git-build$/m);
    f.verifyPrevious();
  });
}
