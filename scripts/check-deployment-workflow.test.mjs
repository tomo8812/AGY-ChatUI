import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import YAML from 'yaml';
import {
  BUILTIN_SKILLS_MANIFEST_FILE, fetchAnthropicSkills, DEFAULT_DOCUMENT_SKILLS,
} from './fetch-anthropic-skills.mjs';
import { verifyInstalledSkillCatalog } from './verify-runtime-bundle.mjs';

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
  const selectedAt = publish.steps.findIndex(({ run }) => run?.includes('scripts/publish-runtime-release.sh'));
  const verifiedAt = publish.steps.findIndex(({ run }) => run?.includes('scripts/verify-runtime-bundle.mjs canonical-bundle'));
  const canonicalUploadAt = publish.steps.findIndex(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
  assert.ok(selectedAt >= 0 && selectedAt < verifiedAt && verifiedAt < canonicalUploadAt);
  assert.equal(publish.steps[verifiedAt]['continue-on-error'], undefined);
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

test('[D01] the installed skill catalog rejects missing/corrupt resource files and incomplete manifests', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'agy-package-catalog-test-'));
  const source = join(temp, 'source');
  const installed = join(temp, 'installed', 'builtin-skills');
  try {
    for (const slug of DEFAULT_DOCUMENT_SKILLS) {
      await mkdir(join(source, slug, 'references'), { recursive: true });
      await writeFile(join(source, slug, 'SKILL.md'), `# ${slug}\nFixture skill\n`);
      await writeFile(join(source, slug, 'references', 'usage.md'), `How to use ${slug}\n`);
    }
    await fetchAnthropicSkills({ fromDir: source, outDir: installed });
    await verifyInstalledSkillCatalog(installed);

    const reference = join(installed, 'docx', 'references', 'usage.md');
    const original = await readFile(reference);
    await writeFile(reference, Buffer.alloc(original.length, 'x'));
    await assert.rejects(verifyInstalledSkillCatalog(installed), /files do not match the manifest: docx/);
    await rm(reference);
    await assert.rejects(verifyInstalledSkillCatalog(installed), /files do not match the manifest: docx/);
    await writeFile(reference, original);

    const manifestPath = join(installed, BUILTIN_SKILLS_MANIFEST_FILE);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    delete manifest.skills.pdf;
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(verifyInstalledSkillCatalog(installed), /manifest does not match the release inventory/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('the paired dev frontend is built from beta-source and exercised before publication', () => {
  const ci = jobs.ci.steps;
  const buildAt = ci.findIndex(({ run }) => run?.includes('scripts/build-paired-beta.sh'));
  const serverTestsAt = ci.findIndex(({ run }) => run?.includes('check-acceptance-report.mjs server'));
  assert.ok(buildAt >= 0 && buildAt < serverTestsAt);
  assert.match(ci[buildAt].run, /\[ -f beta-source \]/);
  assert.match(ci[buildAt].run, /AGY_TEST_PAIRED_BETA_WEB_DIST/);
  const buildScript = readFileSync(new URL('./build-paired-beta.sh', import.meta.url), 'utf8');
  assert.match(buildScript, /cat "\$root\/beta-source"/);
  assert.match(buildScript, /fetch[^\n]+"\$sha"/);
  assert.match(buildScript, /rev-parse HEAD.*== "\$sha"/);
  assert.match(buildScript, /VITE_BETA_MOUNTED=1 VITE_BETA_SHARED_BACKEND=1/);
  assert.match(buildScript, /run build --workspace=web/);
  assert.doesNotMatch(buildScript, /server\/dist|--workspace=server/);
  const packageScript = readFileSync(new URL('./package-runtime-bundle.sh', import.meta.url), 'utf8');
  assert.match(packageScript, /cp -R "\$beta_dist\/assets" "\$beta\/web\/dist\/"/);
  assert.doesNotMatch(packageScript, /"\$beta_root\/server|"\$beta" ci|paired-beta\.js/);
  assert.doesNotMatch(buildScript, /checkout[^\n]+--branch[= ]dev/);

  const browser = jobs['ui-layout-test'].steps;
  const browserBuildAt = browser.findIndex(({ run }) => run?.includes('scripts/build-paired-beta.sh'));
  const browserTestAt = browser.findIndex(({ run }) => run?.includes('AGY_BROWSER_PAIRED_BETA_TEST') ||
    run?.includes('paired-beta.spec.ts') || run?.includes('npx playwright test --project='));
  assert.ok(browserBuildAt >= 0 && browserBuildAt < browserTestAt);
  assert.match(browser[browserBuildAt].run, /AGY_TEST_PAIRED_BETA_WEB_DIST/);
  assert.ok(jobs['publish-release'].steps.some(({ run }) =>
    run?.includes('verify-runtime-bundle.mjs canonical-bundle "$(cat beta-source)"')));
});
