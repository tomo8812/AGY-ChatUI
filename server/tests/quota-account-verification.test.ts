import { expect, test, vi } from 'vitest';
import { parseQuotaAccountVerification } from '../src/acp/quota-service.js';
import type { QuotaSnapshotRecord } from '../src/types.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

const continueUrl = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';
const official = 'https://accounts.google.com/v3/signin/continue?plt=synthetic-only&continue=' + encodeURIComponent(continueUrl);
const eligibility = 'Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue.';
const browserPrompt = (url?: string) => eligibility + '\n\nPlease verify your account in your browser to continue:\n' + (url ?? '');

test('uses the unmodified official Google continuation from the CLI and never constructs a missing link', () => {
  for (const raw of [browserPrompt(official), JSON.stringify({ error: { message: browserPrompt(official) } }),
    '\x1b[31m' + browserPrompt(official) + '\x1b[0m', browserPrompt(official).replace('\nhttps', '\n│ https')]) {
    expect(parseQuotaAccountVerification(raw)).toEqual({ kind: 'verify-account', url: official });
  }
  const options = official + '&sarp=1&scc=1&flowName=GlifWebSignIn&authuser=1&hl=ja';
  expect(parseQuotaAccountVerification(browserPrompt(options))?.url).toBe(options);
  const old = official.replace('/v3/signin', '/signin');
  expect(parseQuotaAccountVerification(browserPrompt(old))?.url).toBe(old);
  expect(parseQuotaAccountVerification(browserPrompt())).toEqual({ kind: 'verify-account', url: null });
  expect(parseQuotaAccountVerification(eligibility)).toEqual({ kind: 'verify-account', url: null });
  expect(parseQuotaAccountVerification('Eligibility check failed: your plan does not qualify')).toBeUndefined();
  expect(parseQuotaAccountVerification('Verify your account to continue.')?.url).toBeNull();
  expect(parseQuotaAccountVerification(eligibility + '\nSee ' + official)?.url).toBeNull();
});

test('rejects arbitrary destination, credential components, OAuth URL, and altered continuation', () => {
  for (const bad of [
    official.replace('accounts.google.com', 'accounts.google.com.evil.invalid'),
    official.replace('accounts.google.com', 'user@accounts.google.com'),
    official.replace('accounts.google.com', 'accounts.google.com:443'),
    official.replace('https:', 'http:'),
    official.replace('/v3/signin/continue', '/o/oauth2/v2/auth'),
    official.replace(encodeURIComponent(continueUrl), encodeURIComponent('https://evil.invalid/')),
    official + '&continue=' + encodeURIComponent(continueUrl),
    official + '&plt=duplicate', official + '#secret',
    official + '&next=https%3A%2F%2Fevil.invalid', official + '&flowName=Different',
    official + '&sarp=1&sarp=0',
    official.replace('plt=synthetic-only', 'plt='), official.replace('plt=synthetic-only&', ''),
  ]) {
    expect(parseQuotaAccountVerification(browserPrompt(bad))).toEqual({ kind: 'verify-account', url: null });
  }
});

test('quota routes show the current account’s link only in private REST, without creating an auth flow', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const alice = await registerAndSeedAgy(app, 'quota_verify_alice');
    const bob = await registerAndSeedAgy(app, 'quota_verify_bob');
    const before = app.ctx.db.updateAgyProfile(alice.userId, { authMethod: 'oauth-personal' });
    const command = vi.spyOn(app.ctx.quotaService as unknown as {
      runUsageCommand: (...args: unknown[]) => Promise<{ stdout: string; stderr: string }>;
    }, 'runUsageCommand').mockRejectedValueOnce(Object.assign(new Error('Command failed: agy -p /usage --output-format json'),
      { stderr: browserPrompt(official), stdout: '' }));
    const hub = vi.spyOn(app.ctx.hub, 'emitDurable');
    const report = await alice.client.request<{ quota: QuotaSnapshotRecord }>('POST', '/api/quota/refresh');
    expect(report.status).toBe(200);
    expect(report.headers.get('Cache-Control')).toBe('no-store');
    expect(report.data.quota).toMatchObject({
      status: 'unavailable', rawSummary: null,
      accountAction: { kind: 'verify-account', url: official },
    });
    expect(command).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(app.ctx.db.getQuotaSnapshot(alice.userId))).not.toContain('synthetic-only');
    expect(JSON.stringify(hub.mock.calls)).not.toContain('synthetic-only');
    expect(app.ctx.db.getAgyProfile(alice.userId)).toEqual(before);
    const auth = await alice.client.request<{ loginFlow: { status: string } }>('GET', '/api/agy/status');
    expect(auth.data.loginFlow.status).toBe('idle');

    const own = await alice.client.request<{ quota: QuotaSnapshotRecord }>('GET', '/api/quota');
    expect(own.headers.get('Cache-Control')).toBe('no-store');
    expect(own.data.quota.accountAction?.url).toBe(official);
    const other = await bob.client.request<{ quota: QuotaSnapshotRecord }>('GET', '/api/quota');
    expect(other.data.quota.accountAction).toBeUndefined();
    const noSession = await new TestApiClient(app.baseUrl).request('GET', '/api/quota');
    expect(noSession.status).toBe(401);
    const resync = await alice.client.request('GET', '/api/sync/snapshot');
    expect(JSON.stringify(resync.data)).not.toContain('synthetic-only');
    expect(app.ctx.quotaService.getCachedOrUnavailable(alice.userId).accountAction?.url).toBeNull();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(report.data.quota.fetchedAt + 5 * 60 * 1000 + 1);
    try {
      expect(app.ctx.quotaService.getCachedOrUnavailable(alice.userId, true).accountAction?.url).toBeNull();
    } finally {
      clock.mockRestore();
    }

    command.mockResolvedValueOnce({ stdout: JSON.stringify({ message: browserPrompt() }), stderr: '' });
    const missing = await alice.client.request<{ quota: QuotaSnapshotRecord }>('POST', '/api/quota/refresh');
    expect(missing.data.quota.accountAction?.url).toBeNull();
    command.mockResolvedValueOnce({ stdout: '', stderr: browserPrompt(official) });
    expect((await alice.client.request<{ quota: QuotaSnapshotRecord }>('POST', '/api/quota/refresh')).data.quota.accountAction?.url).toBe(official);
    app.ctx.db.updateAgyProfile(alice.userId, { accountLabel: 'different-profile-generation' });
    const stale = await alice.client.request<{ quota: QuotaSnapshotRecord }>('GET', '/api/quota');
    expect(stale.data.quota.accountAction?.url ?? null).toBeNull();

    command.mockResolvedValueOnce({ stdout: '', stderr: browserPrompt(official) });
    await alice.client.request('POST', '/api/quota/refresh');
    command.mockResolvedValueOnce({ stdout: 'Gemini Models\tWeekly Limit Remaining\t74%', stderr: '' });
    const success = await alice.client.request<{ quota: QuotaSnapshotRecord }>('POST', '/api/quota/refresh');
    expect(success.data.quota.status).toBe('ok');
    expect(success.data.quota.accountAction).toBeUndefined();
    expect((await alice.client.request<{ quota: QuotaSnapshotRecord }>('GET', '/api/quota')).data.quota.accountAction).toBeUndefined();
  } finally {
    await app.cleanup();
  }
});

test('projects old database diagnostics without exposing or reactivating their stored link', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const {userId, client} = await registerAndSeedAgy(app, 'quota_verify_old_cache');
    app.ctx.db.updateAgyProfile(userId, { authMethod: 'oauth-personal' });
    const prior = {
      userId, status: 'ok' as const, buckets: [], rawSummary: browserPrompt(official),
      errorMessage: null, fetchedAt: Date.now(),
    };
    app.ctx.db.saveQuotaSnapshot(prior);
    const restored = await client.request<{ quota: QuotaSnapshotRecord }>('GET', '/api/quota');
    expect(restored.data.quota).toMatchObject({
      status: 'unavailable', buckets: [], rawSummary: null, accountAction: { kind: 'verify-account', url: null },
    });
    const resync = await client.request('GET', '/api/sync/snapshot');
    expect(JSON.stringify(resync.data)).not.toContain('synthetic-only');
    expect(app.ctx.db.getQuotaSnapshot(userId)).toEqual(prior);

    const generic = {
      ...prior, status: 'unavailable' as const, rawSummary: 'Unclassified legacy output: ' + official,
      errorMessage: 'Unclassified legacy error: ' + official,
    };
    app.ctx.db.saveQuotaSnapshot(generic);
    const sanitized = await client.request<{ quota: QuotaSnapshotRecord }>('GET', '/api/quota');
    expect(sanitized.data.quota.accountAction).toBeUndefined();
    expect(sanitized.data.quota.rawSummary).toBe('Unclassified legacy output: [確認リンク]');
    expect(sanitized.data.quota.errorMessage).toBe('Unclassified legacy error: [確認リンク]');
    expect(app.ctx.db.getQuotaSnapshot(userId)).toEqual(generic);
  } finally {
    await app.cleanup();
  }
});
