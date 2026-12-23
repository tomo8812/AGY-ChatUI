import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditAcceptanceReport, required, requiredSubcases } from './check-acceptance-report.mjs';

const titlesFor = (layer) => required[layer].flatMap((id) =>
  (requiredSubcases[layer][id] ?? ['example']).map((name) => `[${id}] ${name}`));

const server = () => ({
  testResults: [{ assertionResults: titlesFor('server').map((title) => ({ title, status: 'passed' })) }],
});
const browser = () => ({
  suites: [{ suites: [{ specs: titlesFor('browser').map((title) => ({ title, tests: [
    { projectName: 'pc-chromium', expectedStatus: 'passed', results: [{ status: 'passed', retry: 0 }] },
  ] })) }] }],
});
test('the complete first-attempt report satisfies each suite', () => {
  assert.deepEqual(auditAcceptanceReport('server', server()), []);
  assert.deepEqual(auditAcceptanceReport('browser', browser(), 'pc-chromium'), []);
  assert.equal(auditAcceptanceReport('browser', browser(), 'iphone-webkit').length, titlesFor('browser').length);
});
test('empty reports, skips, expected failures, flaky passes, and failed branches do not pass', () => {
  assert.equal(auditAcceptanceReport('server', {}).length, titlesFor('server').length);
  const s = server();
  s.testResults[0].assertionResults.push({ title: '[C06] partial skip', status: 'pending' });
  assert.ok(auditAcceptanceReport('server', s).some((error) => /partial skip/.test(error)));
  const b = browser();
  const cases = b.suites[0].suites[0].specs;
  cases[0].tests[0].results.unshift({ status: 'failed', retry: 0 });
  cases[1].tests[0].expectedStatus = 'failed';
  cases[2].tests[0].results[0].status = 'skipped';
  cases[3].tests[0].results.length = 0;
  assert.equal(auditAcceptanceReport('browser', b, 'pc-chromium').length, 4);
});

test('a passing sibling or duplicate is not evidence for a missing required branch', () => {
  const b = browser();
  const specs = b.suites[0].suites[0].specs;
  const absent = '[U02] ' + requiredSubcases.browser.U02.find(title => title.startsWith('a general file instruction'));
  const index = specs.findIndex(({ title }) => title === absent);
  assert.notEqual(index, -1);
  specs.splice(index, 1);
  assert.deepEqual(auditAcceptanceReport('browser', b, 'pc-chromium'), [
    absent + ': expected exactly once in pc-chromium report, found 0',
  ]);

  const s = server();
  const cases = s.testResults[0].assertionResults;
  const original = cases.find(({ title }) => title.startsWith('[S04] two registration connections'));
  const other = cases.findIndex(({ title }) => title.startsWith('[S04] closed signup'));
  cases.splice(other, 1, { ...original });
  const errors = auditAcceptanceReport('server', s);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /\[S04\].*two registration connections.*found 2/);
  assert.match(errors[1], /\[S04\].*closed signup.*found 0/);
});
