import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const script = path.resolve(import.meta.dirname, '../../deploy/setup-doc-runtime.sh');
function selectProfile(hostKiB: number, constrainedBytes: number | undefined, override = 'auto') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-doc-profile-'));
  try {
    const fixtures = path.join(root, 'bin');
    fs.mkdirSync(fixtures);
    const meminfo = path.join(root, 'meminfo');
    fs.writeFileSync(meminfo, `MemTotal: ${hostKiB} kB\n`);
    const preload = path.join(root, 'memory.cjs');
    fs.writeFileSync(preload, `process.constrainedMemory = () => ${constrainedBytes};\n`);
    // Exercise the real Node calculation while substituting only the host measurement.
    const wrapNode = '#!/bin/sh\nexec "$AGY_TEST_NODE" --require "$AGY_TEST_MEMORY" "$@"\n';
    fs.writeFileSync(path.join(fixtures, 'node'), wrapNode, { mode: 0o700 });
    // Even on a test runner executing as root there is no package install.
    fs.writeFileSync(path.join(fixtures, 'apt-get'), '#!/bin/sh\necho unexpected-install\nexit 92\n', { mode: 0o700 });
    fs.writeFileSync(path.join(fixtures, 'id'), '#!/bin/sh\necho 12345\n', { mode: 0o700 });
    return spawnSync('bash', [script], {
      env: {
        ...process.env, PATH: fixtures + ':' + process.env.PATH,
        AGY_TEST_NODE: process.execPath, AGY_TEST_MEMORY: preload,
        DOC_RUNTIME_DIR: path.join(root, 'unused'), ENV_FILE: path.join(root, 'missing'),
        MEMINFO_FILE: meminfo, INSTALL_DOC_RUNTIME: override,
      },
      encoding: 'utf8',
      timeout: 5000,
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

describe('deploy runtime profile memory scope', () => {
  it('does not attempt to install browser/office on a 1 GiB slice of an 8 GiB host', () => {
    const result = selectProfile(8 * 1024 * 1024, 1024 ** 3);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Auto profile: base (effective RAM: 1048576 KiB)');
    expect(result.stdout + result.stderr).not.toContain('unexpected-install');
  });
  it.each([
    [2306867, 'base'],
    [2306868, 'compact'],
    [3670015, 'compact'],
    [3670016, 'full'],
  ])('uses the unchanged effective-RAM threshold at %i KiB', (cap, expected) => {
    const result = selectProfile(8 * 1024 * 1024, cap * 1024);
    expect(result.stdout).toContain(`Auto profile: ${expected} (effective RAM: ${cap} KiB)`);
    expect(result.status).toBe(expected === 'base' ? 0 : 1);
  });
  it('lets the smaller host total win and retains host-only fallback for unavailable constraints', () => {
    for (const cap of [undefined, 0, 8 * 1024 ** 3]) {
      const result = selectProfile(1500000, cap);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Auto profile: base (effective RAM: 1500000 KiB)');
    }
  });
  it('keeps explicit off and force modes independent from automatic RAM detection', () => {
    const disabled = selectProfile(8388608, 1024 ** 3, '0');
    expect(disabled.status).toBe(0);
    expect(disabled.stdout).toContain('Skipping setup (INSTALL_DOC_RUNTIME=0)');
    expect(disabled.stdout).not.toContain('Auto profile');
    for (const mode of ['full', 'compact']) {
      const forced = selectProfile(8388608, 1024 ** 3, mode);
      expect(forced.status).toBe(1);
      expect(forced.stderr).toContain('Must run as root');
      expect(forced.stdout).not.toContain('Auto profile');
    }
  });
});
