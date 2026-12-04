import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import YAML from 'yaml';

// Operate on the actual workflow, not a parallel copy of the deployment logic.
const { jobs } = YAML.parse(readFileSync(new URL('../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8'));
function mainTrigger(job) {
  assert.match(job.if, /github\.ref\s*==\s*'refs\/heads\/main'/);
  assert.match(job.if, /github\.event_name\s*==\s*'push'/);
  assert.match(job.if, /github\.event_name\s*==\s*'workflow_dispatch'/);
  assert.doesNotMatch(job.if, /\b(always|failure|cancelled)\s*\(/);
  assert.notEqual(job['continue-on-error'], true);
}
test('[D02] a release and deployment cannot precede the build, archive smoke and both browsers', () => {
  const build = jobs.ci;
  const browser = jobs['ui-layout-test'];
  const publish = jobs['publish-release'];
  const deploy = jobs['deploy-tailscale'];
  const packageAt = build.steps.findIndex(({ run }) => run?.includes('scripts/package-runtime-bundle.sh'));
  const smokeAt = build.steps.findIndex(({ run }) => run?.includes('scripts/verify-runtime-bundle.mjs'));
  const uploadAt = build.steps.findIndex(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
  assert.ok(packageAt >= 0 && packageAt < smokeAt && smokeAt < uploadAt);
  assert.equal(build.steps[smokeAt]['continue-on-error'], undefined);
  assert.deepEqual(browser.strategy.matrix.include.map((entry) => entry.project).sort(), ['iphone-webkit', 'pc-chromium']);
  assert.deepEqual([...publish.needs].sort(), ['ci', 'ui-layout-test']);
  assert.deepEqual(deploy.needs, ['publish-release']);
  mainTrigger(publish);
  mainTrigger(deploy);
  assert.match(deploy.if, /vars\.ENABLE_TAILSCALE_DEPLOY\s*==\s*'true'/);
  assert.ok(deploy.steps.some(({ run }) => run?.includes('apply-bundle.sh') && run.includes('--require-service')));
  assert.equal(build.permissions.contents, 'read');
  assert.equal(publish.permissions.contents, 'write');
  assert.equal(deploy.permissions.contents, 'read');
});
