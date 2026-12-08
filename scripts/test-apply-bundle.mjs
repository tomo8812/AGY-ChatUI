import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const apply = fileURLToPath(new URL('../deploy/apply-bundle.sh', import.meta.url));
assert.notEqual(process.getuid?.(), 0, 'This isolated deployment test must run as a non-root user.');
const oldBuild = { version: '1.0.0', shortSha: 'aaaaaaaa', buildId: 'old-fixture-build' };
const nextBuild = { version: '1.1.0', shortSha: 'bbbbbbbb', buildId: 'new-fixture-build', healthBuildIdContract: 1 };

function put(root, relative, content, mode = 0o644) {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, { mode });
  return file;
}

function sha(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function fixture(t) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-apply-bundle-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const app = path.join(tmp, 'app');
  const unitFile = put(tmp, 'custom.service', '[Service]\nEnvironment=AGY_BIN=/fixture/custom-agy\n');
  const config = put(tmp, 'deployment.env', 'PORT=3000\nAGY_MODE=mock\n');
  const state = put(app, 'persistent/app.db', 'preserved user data\n');
  put(app, '.env', 'LOCAL_DEPLOYMENT_CONFIG=keep\n');
  const log = path.join(tmp, 'boundary.log');
  const running = path.join(tmp, 'running-build.json');
  const probeState = path.join(tmp, 'ready-probe-state');

  put(tmp, 'bin/systemctl', `#!/bin/sh
set -eu
case "$1" in
  cat)
    test "$#" -eq 2 && test "$2" = fixture.service
    [ "$UNIT_PRESENT" = 1 ]
    ;;
  stop)
    test "$#" -eq 2 && test "$2" = fixture.service
    echo stop >> "$BOUNDARY_LOG"
    rm -f "$RUNNING_BUILD"
    ;;
  restart)
    test "$#" -eq 2 && test "$2" = fixture.service
    grep -q '"buildId"' "$APP_DIR/BUILD_INFO.json"
    echo "restart $(cat "$APP_DIR/BUILD_INFO.json")" >> "$BOUNDARY_LOG"
    if grep -q new-fixture-build "$APP_DIR/BUILD_INFO.json" && [ "$RESTART_FAIL" = 1 ]; then exit 1; fi
    cp "$APP_DIR/BUILD_INFO.json" "$RUNNING_BUILD"
    ;;
  is-active)
    test "$#" -eq 3 && test "$2" = --quiet && test "$3" = fixture.service
    test -s "$RUNNING_BUILD"
    ;;
  *) exit 91 ;;
esac
`, 0o700);
  put(tmp, 'bin/curl', `#!/bin/sh
set -eu
test "$#" -eq 6
test "$1" = --noproxy && test "$2" = '*'
test "$3" = -fsS && test "$4" = --max-time && test "$5" = 2
test "$6" = "http://127.0.0.1:32199/api/health"
echo "probe $(cat "$RUNNING_BUILD")" >> "$BOUNDARY_LOG"
if grep -q new-fixture-build "$RUNNING_BUILD"; then
  case "$PROBE_MODE" in
    wrong-build) printf '%s' '{"ok":true,"version":"1.0.0","shortSha":"aaaaaaaa","buildId":"old-fixture-build"}'; exit 0 ;;
    wrong-build-id) printf '%s' '{"ok":true,"version":"1.1.0","shortSha":"bbbbbbbb","buildId":"wrong-runtime-id"}'; exit 0 ;;
    never-ready) exit 22 ;;
    starts-late)
      if [ ! -e "$PROBE_STATE" ]; then : > "$PROBE_STATE"; exit 22; fi
      ;;
    ok) ;;
    *) exit 92 ;;
  esac
fi
if [ "$LEGACY_OLD_HEALTH" = 1 ] && grep -q old-fixture-build "$RUNNING_BUILD"; then
  sed 's/^\{/{"ok":true,/; s/old-fixture-build/legacy-runtime-id/' "$RUNNING_BUILD"
else
  sed 's/^\{/{"ok":true,/' "$RUNNING_BUILD"
fi
`, 0o700);

  function bundle(build, name, { sameLock = false, missing = '', invalidMetadata = false, beta = null, sharedBeta = null } = {}) {
    const dir = path.join(tmp, 'payload-' + name);
    const files = {
      'package.json': JSON.stringify({ name: 'bundle-root', version: build.version }),
      'package-lock.json': JSON.stringify({ lockfileVersion: 3, fixture: sameLock ? oldBuild.buildId : build.buildId }),
      'server/package.json': JSON.stringify({ name: 'bundle-server', version: build.version }),
      'web/package.json': JSON.stringify({ name: 'bundle-web', version: build.version }),
      'server/dist/index.js': `console.log(${JSON.stringify(build.buildId)});\n`,
      'server/dist/app.js': `exports.id = ${JSON.stringify(build.buildId)};\n`,
      'web/dist/index.html': `<!doctype html><title>${build.buildId}</title>\n`,
      'node_modules/example/version': build.buildId,
      'server/scripts/worker.py': '# ' + build.buildId,
      'scripts/version.mjs': '// ' + build.buildId,
      'deploy/readme': build.buildId,
      'builtin-skills/fixture/SKILL.md': '# ' + build.buildId,
      'BUILD_INFO.json': invalidMetadata ? '{truncated' : JSON.stringify(build),
      ...(beta && {
        'server/dist/beta/BUILD_INFO.json': JSON.stringify({ commitSha: beta }),
        'server/dist/beta/server/dist/paired-beta.js': '// legacy server',
      }),
      ...(sharedBeta && {
        'server/dist/beta-ui/BUILD_INFO.json': JSON.stringify({ commitSha: sharedBeta }),
        'server/dist/beta-ui/web/dist/index.html': '<!doctype html><script src="/beta/assets/test.js"></script>',
        'server/dist/beta-ui/web/dist/assets/test.js': '// frontend only',
      }),
    };
    for (const [relative, contents] of Object.entries(files)) {
      if (relative !== missing) put(dir, relative, contents);
    }
    const output = path.join(tmp, name + '.tar.gz');
    const tar = spawnSync('tar', ['-czf', output, '-C', dir, '.'], { encoding: 'utf8' });
    assert.equal(tar.status, 0, tar.stderr);
    writeFileSync(output + '.sha256', `${sha(output)}  ${path.basename(output)}\n`);
    return output;
  }

  function install(file, { args = [], unitPresent = 1, systemctlPresent = true, restartFail = 0, probe = 'ok', legacyOldHealth = false } = {}) {
    const result = spawnSync('/bin/bash', [apply, file, ...args], {
      encoding: 'utf8',
      timeout: 12_000,
      env: {
        PATH: systemctlPresent ? `${path.join(tmp, 'bin')}:${path.dirname(process.execPath)}:/usr/bin:/bin` : path.join(tmp, 'absent-bin'),
        HOME: tmp,
        APP_DIR: app,
        SERVICE_NAME: 'fixture.service',
        SYSTEMD_UNIT_FILE: unitFile,
        BOUNDARY_LOG: log,
        RUNNING_BUILD: running,
        PROBE_STATE: probeState,
        UNIT_PRESENT: String(unitPresent),
        RESTART_FAIL: String(restartFail),
        PROBE_MODE: probe,
        LEGACY_OLD_HEALTH: legacyOldHealth ? '1' : '0',
        DEPLOY_HEALTH_URL: 'http://127.0.0.1:32199/api/health',
        DEPLOY_READY_ATTEMPTS: '2',
        DEPLOY_READY_DELAY: '0',
      },
    });
    assert.ifError(result.error);
    return result;
  }

  function assertPreserved() {
    assert.equal(readFileSync(state, 'utf8'), 'preserved user data\n');
    assert.equal(readFileSync(path.join(app, '.env'), 'utf8'), 'LOCAL_DEPLOYMENT_CONFIG=keep\n');
    assert.equal(readFileSync(unitFile, 'utf8'), '[Service]\nEnvironment=AGY_BIN=/fixture/custom-agy\n');
    assert.equal(readFileSync(config, 'utf8'), 'PORT=3000\nAGY_MODE=mock\n');
    assert.equal(readdirSync(app).some((file) => file.startsWith('.bundle-staging.')), false);
  }

  function installed() {
    const files = ['package.json', 'package-lock.json', 'server/package.json', 'web/package.json',
      'server/dist/index.js', 'server/dist/app.js', 'web/dist/index.html', 'node_modules/example/version',
      'server/scripts/worker.py', 'scripts/version.mjs', 'deploy/readme', 'builtin-skills/fixture/SKILL.md',
      'BUILD_INFO.json', '.bundle-lock-sha256', '.bundle-applied'];
    return Object.fromEntries(files.map((file) => [file, readFileSync(path.join(app, file), 'utf8')]));
  }

  return {
    tmp, app, bundle, install, running, assertPreserved, installed,
    trace: () => existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [],
  };
}

const pass = (run) => assert.equal(run.status, 0, run.stdout + run.stderr);
const reject = (run, reason) => {
  assert.equal(typeof run.status, 'number');
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stderr, reason);
};

test('fresh install and upgrade activate the deployed files, wait for matching readiness, retain data/config and skip an identical release', (t) => {
  const f = fixture(t);
  const initial = f.bundle(oldBuild, 'old');
  const updated = f.bundle(nextBuild, 'new');
  pass(f.install(initial));
  assert.deepEqual(JSON.parse(f.installed()['BUILD_INFO.json']), oldBuild);
  assert.deepEqual(JSON.parse(readFileSync(f.running, 'utf8')), oldBuild);
  assert.deepEqual(f.trace().map((event) => event.split(' ', 1)[0]), ['restart', 'probe']);
  pass(f.install(updated, { probe: 'starts-late' }));
  const installed = f.installed();
  assert.deepEqual(JSON.parse(installed['BUILD_INFO.json']), nextBuild);
  assert.match(installed['web/dist/index.html'], /new-fixture-build/);
  assert.equal(installed['node_modules/example/version'], nextBuild.buildId);
  assert.match(installed['.bundle-applied'], new RegExp(sha(updated)));
  assert.deepEqual(f.trace().map((event) => event.split(' ', 1)[0]), ['restart', 'probe', 'restart', 'probe', 'probe']);
  const same = f.install(updated);
  pass(same);
  assert.match(same.stdout, /already applied/);
  assert.deepEqual(f.installed(), installed);
  assert.equal(f.trace().filter((event) => event.startsWith('restart ')).length, 2);
  f.assertPreserved();
});

test('checksum mismatch, normal malformed tar and incomplete payload cannot replace or restart an existing release', (t) => {
  const f = fixture(t);
  pass(f.install(f.bundle(oldBuild, 'old')));
  const installed = f.installed();
  const trace = f.trace();
  const wrongSha = f.bundle(nextBuild, 'wrong-sha');
  writeFileSync(wrongSha + '.sha256', 'badchecksum\n');
  reject(f.install(wrongSha), /Checksum mismatch/);
  const malformed = put(f.tmp, 'broken.tar.gz', 'not a gzip archive\n');
  reject(f.install(malformed), /gzip|tar:/);
  reject(f.install(f.bundle(nextBuild, 'missing-server', { missing: 'server/dist/app.js' })), /missing server\/dist\/app\.js/);
  reject(f.install(f.bundle(nextBuild, 'malformed-metadata', { invalidMetadata: true })), /Invalid BUILD_INFO/);
  reject(f.install(f.bundle({ ...nextBuild, buildId: '' }, 'missing-contracted-build-id')), /Invalid BUILD_INFO/);
  assert.deepEqual(f.installed(), installed);
  assert.deepEqual(f.trace(), trace);
  f.assertPreserved();
});

for (const failure of [
  { name: 'restart exits unsuccessfully', restartFail: 1 },
  { name: 'readiness never responds successfully', probe: 'never-ready' },
  { name: 'readiness answers with the previous build identity', probe: 'wrong-build' },
  { name: 'readiness answers correct SHA but wrong build ID', probe: 'wrong-build-id' },
]) {
  test(`upgrade restores previous managed files and restarts the previous build when ${failure.name}`, (t) => {
    const f = fixture(t);
    pass(f.install(f.bundle(oldBuild, 'old')));
    const backup = f.installed();
    const result = f.install(f.bundle(nextBuild, 'new'), { ...failure, legacyOldHealth: true });
    reject(result, /failed readiness checks/);
    assert.doesNotMatch(result.stderr, /Previous deployment files restored, but service readiness failed/);
    assert.deepEqual(f.installed(), backup);
    assert.deepEqual(JSON.parse(readFileSync(f.running, 'utf8')), oldBuild);
    const trace = f.trace();
    assert.match(trace[2], /^restart .*new-fixture-build/);
    assert.equal(trace.at(-3), 'stop');
    assert.match(trace.at(-2), /^restart .*old-fixture-build/);
    assert.match(trace.at(-1), /^probe .*old-fixture-build/);
    f.assertPreserved();
  });
}

test('explicitly applies a legacy pinned bundle whose runtime build ID differs, accepting matching commit identity', (t) => {
  const f = fixture(t);
  pass(f.install(f.bundle(nextBuild, 'current')));
  const pinnedLegacy = f.bundle(oldBuild, 'pinned-legacy');
  pass(f.install(pinnedLegacy, { legacyOldHealth: true }));
  assert.deepEqual(JSON.parse(f.installed()['BUILD_INFO.json']), oldBuild);
  assert.deepEqual(JSON.parse(readFileSync(f.running, 'utf8')), oldBuild);
  assert.match(f.installed()['.bundle-applied'], new RegExp(sha(pinnedLegacy)));
  assert.match(f.trace().at(-1), /^probe .*old-fixture-build/);
  f.assertPreserved();
});

test('failed first activation removes the partial release and does not start a nonexistent predecessor', (t) => {
  const f = fixture(t);
  reject(f.install(f.bundle(nextBuild, 'new'), { probe: 'never-ready' }), /failed readiness checks/);
  assert.equal(existsSync(path.join(f.app, 'BUILD_INFO.json')), false);
  assert.equal(existsSync(path.join(f.app, 'server/dist')), false);
  assert.equal(existsSync(path.join(f.app, 'web/dist')), false);
  assert.equal(existsSync(path.join(f.app, '.bundle-applied')), false);
  assert.equal(existsSync(f.running), false);
  assert.equal(f.trace().filter((event) => event.startsWith('restart ')).length, 1);
  f.assertPreserved();
});

test('runtime-only and no-restart preserve manifests and deployment scripts and reuse unchanged dependencies', (t) => {
  const f = fixture(t);
  pass(f.install(f.bundle(oldBuild, 'old'), { unitPresent: 0 }));
  const before = f.installed();
  const update = f.install(f.bundle(nextBuild, 'new', { sameLock: true }), { args: ['--runtime-only', '--no-restart'] });
  pass(update);
  assert.match(update.stdout, /dependencies unchanged/);
  const after = f.installed();
  for (const file of ['package.json', 'package-lock.json', 'server/package.json', 'web/package.json',
    'server/scripts/worker.py', 'scripts/version.mjs', 'deploy/readme', 'node_modules/example/version', '.bundle-lock-sha256']) {
    assert.equal(after[file], before[file], file);
  }
  assert.deepEqual(JSON.parse(after['BUILD_INFO.json']), nextBuild);
  assert.match(after['server/dist/app.js'], /new-fixture-build/);
  assert.match(after['web/dist/index.html'], /new-fixture-build/);
  assert.deepEqual(f.trace(), []);
  f.assertPreserved();
});


test('required service mode rejects absent systemctl or unit before copying any release files', (t) => {
  const f = fixture(t);
  const archive = f.bundle(oldBuild, 'old');
  const args = ['--require-service'];
  const initial = readdirSync(f.app);
  reject(f.install(archive, { args, systemctlPresent: false }), /Required service fixture\.service is unavailable/);
  reject(f.install(archive, { args, unitPresent: 0 }), /Required service fixture\.service is unavailable/);
  reject(f.install(archive, { args: [...args, '--no-restart'] }), /cannot be combined/);
  assert.deepEqual(readdirSync(f.app), initial);
  assert.deepEqual(f.trace(), []);
  f.assertPreserved();
  pass(f.install(archive, { args }));
  assert.deepEqual(JSON.parse(readFileSync(f.running, 'utf8')), oldBuild);
  f.assertPreserved();
});

test('upgrade and rollback switch legacy and frontend-only beta artifacts without modifying data', (t) => {
  const f = fixture(t);
  const legacyPath = path.join(f.app, 'server/dist/beta');
  const sharedPath = path.join(f.app, 'server/dist/beta-ui');
  const legacyData = put(f.app, 'persistent/paired-beta/preview.sqlite', 'retained beta state');
  const legacyProfile = put(f.app, 'persistent/paired-beta/profiles/admin/agy-home/fixture', 'retained beta profile');
  const stableProfile = put(f.app, 'persistent/profiles/admin/agy-home/fixture', 'retained stable profile');
  const original = '0123456789abcdef0123456789abcdef01234567';
  const next = '76543210fedcba9876543210fedcba9876543210';
  const readBeta = (dir) => JSON.parse(readFileSync(path.join(dir, 'BUILD_INFO.json'), 'utf8')).commitSha;
  const legacy = f.bundle(oldBuild, 'paired-legacy', { beta: original });
  const shared = f.bundle(nextBuild, 'paired-shared', { sharedBeta: next });
  pass(f.install(legacy, { args: ['--require-service'] }));
  assert.equal(readBeta(legacyPath), original);
  assert.equal(existsSync(sharedPath), false);
  reject(f.install(shared, {
    args: ['--require-service', '--runtime-only'], restartFail: 1,
  }), /failed readiness|rolling back/);
  assert.equal(readBeta(legacyPath), original);
  assert.equal(existsSync(sharedPath), false);
  pass(f.install(shared, { args: ['--require-service', '--runtime-only'] }));
  assert.equal(existsSync(legacyPath), false);
  assert.equal(readBeta(sharedPath), next);
  assert.equal(existsSync(path.join(sharedPath, 'server')), false);
  pass(f.install(f.bundle(oldBuild, 'no-beta'), { args: ['--require-service', '--runtime-only'] }));
  assert.equal(existsSync(legacyPath), false);
  assert.equal(existsSync(sharedPath), false);
  assert.equal(readFileSync(legacyData, 'utf8'), 'retained beta state');
  assert.equal(readFileSync(legacyProfile, 'utf8'), 'retained beta profile');
  assert.equal(readFileSync(stableProfile, 'utf8'), 'retained stable profile');
  f.assertPreserved();
});

test('explicit runtime-only migration between sibling source revisions keeps checkout clean before and after switch', (t) => {
  const f = fixture(t);
  pass(f.install(f.bundle(oldBuild, 'git-old', { beta: 'a'.repeat(40) })));
  const git = (...args) => {
    const run = spawnSync('git', args, {
      cwd: f.app, encoding: 'utf8', env: {
        ...process.env, HOME: f.tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
        GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test',
      },
    });
    pass(run);
    return run.stdout.trim();
  };
  put(f.app, '.gitignore', '/.env\n/persistent/\n/BUILD_INFO.json\n/.bundle-*\n/node_modules/\n/server/dist/\n/web/dist/\n/builtin-skills/\n');
  git('init', '-b', 'main');
  git('add', '.gitignore');
  git('commit', '-m', 'Common stable source baseline');
  const stable = git('rev-parse', 'HEAD');
  git('add', '.');
  git('commit', '-m', 'Legacy v1.13.0 source');
  const legacy = git('rev-parse', 'HEAD');
  git('switch', '--detach', stable);
  put(f.app, 'package.json', '{"name":"bundle-root","version":"source-version-not-stamped"}');
  put(f.app, 'deploy/readme', 'new reviewed updater');
  git('add', '.');
  git('commit', '-m', 'Frontend-only sibling source');
  const candidate = git('rev-parse', 'HEAD');
  assert.equal(git('merge-base', legacy, candidate), stable);
  git('switch', '--detach', legacy);
  assert.equal(git('status', '--porcelain'), '');
  const betaState = put(f.app, 'persistent/paired-beta/preview.sqlite', 'legacy beta');
  pass(f.install(f.bundle(nextBuild, 'git-next', { sharedBeta: 'b'.repeat(40) }), {
    args: ['--require-service', '--runtime-only'],
  }));
  assert.equal(git('status', '--porcelain'), '', 'Runtime-only install must not modify source');
  assert.deepEqual(JSON.parse(readFileSync(f.running, 'utf8')), nextBuild);
  assert.equal(git('rev-parse', 'HEAD'), legacy);
  git('switch', '--detach', candidate);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD'), candidate);
  assert.deepEqual(JSON.parse(readFileSync(f.running, 'utf8')), nextBuild);
  assert.equal(readFileSync(path.join(f.app, 'deploy/readme'), 'utf8'), 'new reviewed updater');

  // A future release advances source by merge --ff-only, just as the updater does.
  put(f.app, 'deploy/readme', 'follow-up updater');
  git('add', 'deploy/readme');
  git('commit', '-m', 'Follow-up source release');
  const followup = git('rev-parse', 'HEAD');
  git('switch', '--detach', candidate);
  const followupBuild = { ...nextBuild, version: '1.2.0', shortSha: 'cccccccc', buildId: 'followup-fixture-build' };
  pass(f.install(f.bundle(followupBuild, 'git-followup', { sharedBeta: 'c'.repeat(40) }), {
    args: ['--require-service', '--runtime-only'],
  }));
  git('merge', '--ff-only', followup);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD'), followup);
  assert.deepEqual(JSON.parse(readFileSync(f.running, 'utf8')), followupBuild);
  assert.equal(readFileSync(betaState, 'utf8'), 'legacy beta');
  f.assertPreserved();
});
