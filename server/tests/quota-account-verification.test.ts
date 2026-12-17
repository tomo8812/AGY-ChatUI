import { fileURLToPath } from 'node:url';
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

// Sanitized shapes independently reported in google-antigravity/antigravity-cli#991
// and Google Account Community thread 479596159. Never store the original tokens.
test('accepts the official CLI’s empty account selector, including a folded callback', () => {
  const raw = 'https://accounts.google.com/v3/signin/continue?plt=synthetic-only&continue='
    + continueUrl + '&sarp=1&scc=1&flowName=GlifWebSignIn&authuser';
  for (const printed of [raw, raw.replace('&continue=', '&continue=\r\n     '),
    raw.replace('&continue=', '&continue=\n│   ')]) {
    expect(parseQuotaAccountVerification(browserPrompt(printed))?.url).toBe(raw);
  }
  const otherOrder = 'https://accounts.google.com/signin/continue?sarp=1&scc=1&continue='
    + continueUrl + '&plt=synthetic-only&flowName=GlifWebSignIn&authuser';
  expect(parseQuotaAccountVerification(browserPrompt(otherOrder))?.url).toBe(otherOrder);
  for (const bad of [raw + '&authuser=0', raw + 'name', raw + '=abc', raw + '&next=example',
    raw.replace(continueUrl, '\n https://example.invalid/callback'),
    raw.replace(continueUrl, '\n ' + continueUrl + '.invalid'),
    raw.replace(continueUrl, '\n\n' + continueUrl),
  ]) expect(parseQuotaAccountVerification(browserPrompt(bad))?.url).toBeNull();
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
    expect(own.data.quota.accountAction?.remainingMs).toBeGreaterThan(0);
    expect(own.data.quota.accountAction?.remainingMs).toBeLessThanOrEqual(5 * 60_000);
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

    command.mockResolvedValueOnce({ stdout: JSON.stringify({ message: browserPrompt() }), stderr: '' })
      .mockRejectedValueOnce(Object.assign(new Error('exit 1'), { stderr: eligibility }));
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

test('only explicit refresh retries a missing challenge once via the official quota subcommand', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, 'quota_cli_retry');
    const command = vi.spyOn(app.ctx.quotaService as unknown as {
      runUsageCommand: (...args: unknown[]) => Promise<{ stdout: string; stderr: string }>;
    }, 'runUsageCommand');
    command.mockResolvedValue({ stdout: '', stderr: eligibility });
    const read = (auto: boolean) => client.request<{quota: QuotaSnapshotRecord}>('POST', '/api/quota/refresh', { auto });
    expect((await read(true)).data.quota.accountAction?.url).toBeNull();
    expect(command.mock.calls.map(args => args[2])).toEqual([['-p', '/usage', '--output-format', 'json']]);
    command.mockClear()
      .mockResolvedValueOnce({ stdout: '', stderr: eligibility })
      .mockRejectedValueOnce(Object.assign(new Error('exit 1'), {stderr: browserPrompt(official + '&authuser')}));
    expect((await read(false)).data.quota.accountAction?.url).toBe(official + '&authuser');
    expect(command.mock.calls.map(args => args[2])).toEqual([['-p', '/usage', '--output-format', 'json'], ['usage', '--json']]);
    command.mockClear()
      .mockResolvedValueOnce({ stdout: '', stderr: eligibility })
      .mockRejectedValueOnce(Object.assign(new Error('unsupported command'), {stderr: 'unexpected argument usage'}));
    expect((await read(false)).data.quota.accountAction?.url).toBeNull();
    expect(command).toHaveBeenCalledTimes(2);
    command.mockClear().mockResolvedValueOnce({ stdout: 'Gemini Models  Weekly Limit Remaining  70%', stderr: '' });
    expect((await read(false)).data.quota.status).toBe('ok');
    expect(command).toHaveBeenCalledTimes(1);
  } finally {
    await app.cleanup();
  }
});

test('manual requests joining a pending automatic print probe share exactly one verification recovery', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId } = await registerAndSeedAgy(app, 'quota_joined_manual');
    type Output = { stdout: string; stderr: string };
    const pending = Promise.withResolvers<Output>();
    const command = vi.spyOn(app.ctx.quotaService as unknown as {
      runUsageCommand: (...args: unknown[]) => Promise<Output>;
    }, 'runUsageCommand').mockImplementationOnce(() => pending.promise)
      .mockRejectedValueOnce(Object.assign(new Error('exit 1'), { stderr: browserPrompt(official) }));
    const auto = app.ctx.quotaService.refreshOnDemand(userId, { auto: true });
    expect(command).toHaveBeenCalledTimes(1);
    const firstClick = app.ctx.quotaService.refreshOnDemand(userId);
    const secondClick = app.ctx.quotaService.refreshOnDemand(userId);
    expect(command).toHaveBeenCalledTimes(1);
    pending.resolve({ stdout: '', stderr: eligibility });
    const results = await Promise.all([auto, firstClick, secondClick]);
    expect(results.map(snap => snap.accountAction?.url)).toEqual([official, official, official]);
    expect(command.mock.calls.map(args => args[2])).toEqual([['-p', '/usage', '--output-format', 'json'], ['usage', '--json']]);
  } finally {
    await app.cleanup();
  }
});

test('manual refresh reads complete stderr from a child process and returns an unmodified owner-only link', async () => {
  const app = await createTestServer({
    installDocRuntime: 'off',
    mockAgentPath: fileURLToPath(new URL('./fixtures/quota-verification-child.cjs', import.meta.url)),
  });
  try {
    const { userId, client } = await registerAndSeedAgy(app, 'quota_cli_child');
    const hub = vi.spyOn(app.ctx.hub, 'emitDurable');
    const result = await client.request<{quota: QuotaSnapshotRecord}>('POST', '/api/quota/refresh');
    const expected = 'https://accounts.google.com/v3/signin/continue?plt=fixture-process-only&continue='
      + continueUrl + '&sarp=1&scc=1&flowName=GlifWebSignIn&authuser';
    expect(result.status).toBe(200);
    expect(result.data.quota.accountAction?.url).toBe(expected);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(JSON.stringify(app.ctx.db.getQuotaSnapshot(userId))).not.toContain('fixture-process-only');
    expect(JSON.stringify(hub.mock.calls)).not.toContain('fixture-process-only');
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

test('does not persist or replay suffixes of wrapped verification links in unclassified diagnostics', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const {userId, client} = await registerAndSeedAgy(app, 'quota_wrapped_redaction');
    app.ctx.db.updateAgyProfile(userId, { authMethod: 'gemini-api-key' });
    const wrapped = 'https://accounts.google.com/v3/signin/continue?continue=\n'
      + continueUrl + '&plt=synthetic-wrapped-value&authuser';
    const diagnostic = 'Generic CLI diagnostic: ' + wrapped;
    const hub = vi.spyOn(app.ctx.hub, 'emitDurable');
    const legacy = { userId, status: 'unavailable' as const, buckets: [], rawSummary: diagnostic,
      errorMessage: diagnostic, fetchedAt: Date.now() };
    app.ctx.db.saveQuotaSnapshot(legacy);
    const before = await client.request('GET', '/api/quota');
    expect(JSON.stringify(before.data)).not.toContain('synthetic-wrapped-value');
    expect(JSON.stringify((await client.request('GET', '/api/sync/snapshot')).data)).not.toContain('synthetic-wrapped-value');
    vi.spyOn(app.ctx.quotaService as unknown as {
      runUsageCommand: (...args: unknown[]) => Promise<{ stdout: string; stderr: string }>;
    }, 'runUsageCommand').mockRejectedValueOnce(Object.assign(new Error('CLI unavailable'), { stderr: diagnostic }));
    const updated = await client.request<{quota: QuotaSnapshotRecord}>('POST', '/api/quota/refresh');
    expect(updated.status).toBe(200);
    expect(updated.data.quota.accountAction).toBeUndefined();
    expect(updated.data.quota.errorMessage).toContain('[確認リンク]');
    expect(JSON.stringify(updated.data)).not.toContain('synthetic-wrapped-value');
    expect(JSON.stringify(app.ctx.db.getQuotaSnapshot(userId))).not.toContain('synthetic-wrapped-value');
    expect(JSON.stringify(hub.mock.calls)).not.toContain('synthetic-wrapped-value');
  } finally {
    await app.cleanup();
  }
});
