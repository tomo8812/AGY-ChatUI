import { googleVerificationLink, VERIFY_RETURN_URL } from '../../../shared/google-verification-link.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/database.js';
import { decryptSmallSecret } from '../auth/password.js';
import type { SyncHub } from '../sync/hub.js';
import type { AgyProfile, QuotaBucket, QuotaSnapshotRecord } from '../types.js';
import { buildAgyCommandSpec, prepareAgyUsageHome } from './env-isolation.js';

const execFileAsync = promisify(execFile);

const DEFAULT_AUTO_MIN_AGE_MS = 5 * 60 * 1000;
const ERROR_AUTO_MIN_AGE_MS = 2 * 60 * 1000;
const VERIFICATION_LINK_MAX_AGE_MS = 5 * 60 * 1000;
const VERIFICATION_NEEDED = 'Google アカウントの確認が必要です。';
/** Read only the official CLI's account-verification message, never arbitrary URLs from usage output. */
export function parseQuotaAccountVerification(raw: string): { kind: 'verify-account'; url: string | null } | undefined {
  const cleaned = stripAnsi(raw).trim();
  let text = cleaned;
  try {
    const parsed = JSON.parse(cleaned) as Record<string, unknown> | null;
    const error = parsed?.error;
    const message = typeof error === 'object' && error && 'message' in error ? error.message : error;
    text = [message, parsed?.message, parsed?.response, parsed?.text]
      .find((part): part is string => typeof part === 'string' && /verify your (?:google )?account/i.test(part)) ?? '';
  } catch {
    // The CLI commonly puts a plain diagnostic on stderr.
  }
  if (!/verify your (?:google )?account/i.test(text) ||
      !/eligibility check failed|not eligible|validation_required|verify your (?:google )?account in your browser|to continue(?: using antigravity)?[.!]/i.test(text)) return;
  // Only the official browser-remediation prompt introduces a clickable link.
  const prompt = /verify your (?:google )?account in your browser[^\r\n:]{0,80}:\s*/i.exec(text);
  if (!prompt) return { kind: 'verify-account', url: null };
  const line = /^(?:[│┃|][ \t]*)?(https:\/\/[^\s<>"'│┃|]+)/.exec(text.slice(prompt.index + prompt[0].length));
  let candidate = line?.[1];
  // Some CLI displays break the URL immediately after its continue= separator.
  // Only fold the exact documented callback on the immediately following line.
  if (line && candidate?.endsWith('&continue=')) {
    const next = text.slice(prompt.index + prompt[0].length + line[0].length);
    const continuation = /^\r?\n[ \t]*(?:[│┃|][ \t]*)?([^\s<>"'│┃|]+)/.exec(next)?.[1];
    if (continuation === VERIFY_RETURN_URL || continuation?.startsWith(VERIFY_RETURN_URL + '&')) {
      candidate += continuation;
    }
  }
  return { kind: 'verify-account', url: googleVerificationLink(candidate) };
}

function redactVerificationLinks(input: string | null): string | null {
  // The CLI may wrap the URL, and error normalization may turn the newline into
  // a space. Never persist or replay a token from the untrusted diagnostic tail.
  return input?.replace(/https:\/\/accounts\.google\.com\/(?:v3\/)?signin\/continue\?[\s\S]*/i, '[確認リンク]') ?? null;
}

function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1B\][^\x07]*(\x07|\x1B\\)/g, '');
}

function shortenWindowLabel(group: string, windowLabel: string): string {
  const lower = windowLabel.toLowerCase();
  if (/five\s*hour|5\s*h|5時間/.test(lower)) return '5h';
  if (/weekly|週間/.test(lower)) return 'Weekly';
  let cleaned = windowLabel.trim();
  if (cleaned.toLowerCase().startsWith(group.toLowerCase())) {
    cleaned = cleaned.slice(group.length).trim();
  }
  return cleaned.replace(/\s*limit\s*remaining$/i, '').replace(/\s*remaining$/i, '').trim() || windowLabel;
}

export function parseDelimitedUsageLines(rawText: string): QuotaBucket[] {
  const cleaned = stripAnsi(rawText).trim();
  if (!cleaned) return [];

  const buckets: QuotaBucket[] = [];
  const lines = cleaned.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('```') || /^[-+|=\s]+$/.test(line)) continue;

    let cols: string[] = [];
    if (line.includes('\t')) {
      cols = line
        .split('\t')
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
    } else if (line.startsWith('|') && line.endsWith('|')) {
      cols = line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
    } else if (/\s{2,}/.test(line)) {
      cols = line
        .split(/\s{2,}/)
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
    } else {
      const m = /^(.+?)\s+(\d+(?:\.\d+)?)%(?:\s+(\d{4}-\d{2}-\d{2}T[^\s]+))?$/.exec(line);
      if (m) {
        cols = m[3] ? [m[1], m[1], `${m[2]}%`, m[3]] : [m[1], m[1], `${m[2]}%`];
      }
    }

    if (cols.length < 2) continue;

    const pctIdx = cols.findIndex((c) => /(?:^|\s)\d+(?:\.\d+)?\s*%(?:\s|$|remaining)/i.test(c));
    if (pctIdx < 1) continue;

    const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(cols[pctIdx]);
    if (!pctMatch) continue;

    const rawPct = Number.parseFloat(pctMatch[1]);
    if (!Number.isFinite(rawPct)) continue;
    const rem = Math.max(0, Math.min(100, Math.round(rawPct * 10) / 10));

    let group: string;
    let windowLabel: string;
    if (pctIdx >= 2) {
      group = cols[0];
      windowLabel = cols.slice(1, pctIdx).join(' ');
    } else {
      group = cols[0];
      windowLabel = cols[0];
    }

    const afterCols = cols.slice(pctIdx + 1);
    const isoCandidate = afterCols.find((c) => /\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(c)) ?? null;
    const resetAt = isoCandidate && !Number.isNaN(Date.parse(isoCandidate)) ? isoCandidate : null;

    const shortWin = shortenWindowLabel(group, windowLabel);
    buckets.push({
      model: shortWin === group ? group : `${group} · ${shortWin}`,
      group,
      windowLabel,
      remainingPercent: rem,
      usedPercent: Math.max(0, Math.round((100 - rem) * 10) / 10),
      remainingLabel: `${rem}%`,
      resetAt,
      status: rem <= 0 ? 'limited' : 'ok',
    });
  }

  return buckets;
}

export function parseUsageOutput(stdout: string): { buckets: QuotaBucket[]; rawSummary: string | null } {
  const trimmed = stripAnsi(stdout).trim();
  if (!trimmed) return { buckets: [], rawSummary: null };

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const rawBuckets = Array.isArray(parsed.buckets)
      ? parsed.buckets
      : Array.isArray(parsed.models)
        ? parsed.models
        : Array.isArray(parsed.quota)
          ? parsed.quota
          : Array.isArray(parsed.usage)
            ? parsed.usage
            : Array.isArray(parsed.limits)
              ? parsed.limits
              : null;

    if (rawBuckets) {
      const buckets: QuotaBucket[] = [];
      for (const item of rawBuckets) {
        if (!item || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        const model = String(row.model ?? row.name ?? row.id ?? 'unknown');
        const group = typeof row.group === 'string' && row.group.trim() ? row.group.trim() : undefined;
        const windowLabel =
          typeof row.windowLabel === 'string' && row.windowLabel.trim()
            ? row.windowLabel.trim()
            : typeof row.window === 'string' && row.window.trim()
              ? row.window.trim()
              : undefined;
        const rem =
          typeof row.remainingPercent === 'number'
            ? row.remainingPercent
            : typeof row.remaining_percent === 'number'
              ? row.remaining_percent
              : null;
        const used =
          typeof row.usedPercent === 'number'
            ? row.usedPercent
            : rem !== null
              ? Math.max(0, 100 - rem)
              : null;
        buckets.push({
          model,
          ...(group ? { group } : {}),
          ...(windowLabel ? { windowLabel } : {}),
          remainingPercent: rem,
          usedPercent: used,
          remainingLabel:
            typeof row.remainingLabel === 'string'
              ? row.remainingLabel
              : rem !== null
                ? `${rem}%`
                : '不明',
          resetAt:
            typeof row.resetAt === 'string'
              ? row.resetAt
              : typeof row.reset_at === 'string'
                ? row.reset_at
                : null,
          status: rem !== null && rem <= 0 ? 'limited' : rem !== null ? 'ok' : 'unknown',
        });
      }
      if (buckets.length > 0) {
        return {
          buckets,
          rawSummary: typeof parsed.response === 'string' ? parsed.response : null,
        };
      }
    }

    for (const key of ['response', 'text', 'content', 'output', 'message'] as const) {
      const val = parsed[key];
      if (typeof val === 'string' && val.trim()) {
        const text = val.trim();
        const textBuckets = parseDelimitedUsageLines(text);
        return {
          buckets: textBuckets,
          rawSummary: text,
        };
      }
    }
  } catch {
    // Fall through if CLI outputs plain TSV or human summary directly
  }

  const plainBuckets = parseDelimitedUsageLines(trimmed);
  return { buckets: plainBuckets, rawSummary: trimmed.slice(0, 1200) };
}

/**
 * Fetches quota via official `agy -p /usage` on manual request or infrequent TTL-gated triggers.
 * Never uses rapid polling, never scrapes tokens, never fabricates percentages.
 * If the official command cannot provide quota info, records `status = 'unavailable'`.
 */
export class QuotaService {
  private readonly inFlight = new Map<string, { intent: { manual: boolean }; promise: Promise<QuotaSnapshotRecord> }>();
  private shuttingDown = false;
  // Provider continuation tokens are short-lived, and never persisted or broadcast.
  private readonly verificationLinks = new Map<string, { url: string; fetchedAt: number; profileVersion: number }>();

  constructor(
    private readonly config: AppConfig,
    private readonly db: AppDatabase,
    private readonly hub: SyncHub
  ) {}

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.verificationLinks.clear();
    await Promise.allSettled([...this.inFlight.values()].map(entry => entry.promise));
  }

  private cachedQuota(userId: string): QuotaSnapshotRecord | null {
    const profile = this.db.getAgyProfile(userId);
    if (profile?.authStatus !== 'authenticated') return null;
    const quota = this.db.getQuotaSnapshot(userId);
    if (!quota || quota.fetchedAt < (profile.lastVerifiedAt ?? 0)) return null;
    // Earlier builds could store a diagnostic from stdout as a successful summary.
    // Project it without restoring a persisted provider continuation as an action.
    if (profile.authMethod === 'oauth-personal' && (
      quota.errorMessage === VERIFICATION_NEEDED
      || parseQuotaAccountVerification(quota.errorMessage ?? '')
      || (!quota.buckets.length && parseQuotaAccountVerification(quota.rawSummary ?? ''))
    )) {
      return {
        ...quota, status: 'unavailable', buckets: [], rawSummary: null, errorMessage: VERIFICATION_NEEDED,
        accountAction: { kind: 'verify-account', url: null },
      };
    }
    return {
      ...quota,
      rawSummary: redactVerificationLinks(quota.rawSummary),
      errorMessage: redactVerificationLinks(quota.errorMessage),
    };
  }

  private includeVerificationLink(snapshot: QuotaSnapshotRecord): QuotaSnapshotRecord {
    const now = Date.now();
    const entry = this.verificationLinks.get(snapshot.userId);
    if (!entry) return snapshot;
    const profile = this.db.getAgyProfile(snapshot.userId);
    const remainingMs = entry.fetchedAt + VERIFICATION_LINK_MAX_AGE_MS - now;
    if (remainingMs <= 0 || remainingMs > VERIFICATION_LINK_MAX_AGE_MS || entry.profileVersion !== profile?.updatedAt) {
      this.verificationLinks.delete(snapshot.userId);
      return snapshot;
    }
    if (!snapshot.accountAction || entry.fetchedAt !== snapshot.fetchedAt || profile?.authStatus !== 'authenticated') return snapshot;
    return { ...snapshot, accountAction: { ...snapshot.accountAction, url: entry.url, remainingMs } };
  }

  getCachedOrUnavailable(userId: string, includeLink = false): QuotaSnapshotRecord {
    const snapshot: QuotaSnapshotRecord = this.cachedQuota(userId) ?? {
      userId,
      status: 'unavailable',
      buckets: [],
      rawSummary: null,
      errorMessage: '未取得（更新で公式CLIから取得できます）',
      fetchedAt: 0,
    };
    return includeLink ? this.includeVerificationLink(snapshot) : snapshot;
  }

  async refreshOnDemand(
    userId: string,
    opts: { auto?: boolean; minAgeMs?: number } = {}
  ): Promise<QuotaSnapshotRecord> {
    if (this.shuttingDown) {
      return this.getCachedOrUnavailable(userId);
    }

    if (opts.auto) {
      let cached: QuotaSnapshotRecord | null = null;
      try {
        cached = this.cachedQuota(userId);
      } catch {
        return this.getCachedOrUnavailable(userId);
      }
      if (cached && cached.fetchedAt > 0) {
        const clampedCustomMin =
          typeof opts.minAgeMs === 'number' && Number.isFinite(opts.minAgeMs)
            ? Math.max(5_000, Math.min(15 * 60 * 1000, Math.round(opts.minAgeMs)))
            : null;
        const minAge =
          cached.status === 'ok'
            ? (clampedCustomMin ?? DEFAULT_AUTO_MIN_AGE_MS)
            : clampedCustomMin !== null
              ? Math.max(30_000, clampedCustomMin)
              : Math.min(DEFAULT_AUTO_MIN_AGE_MS, ERROR_AUTO_MIN_AGE_MS);
        if (Date.now() - cached.fetchedAt < minAge) {
          return this.includeVerificationLink(cached);
        }
      }
    }

    const profile = this.db.getAgyProfile(userId);
    if (profile?.authStatus !== 'authenticated') return this.getCachedOrUnavailable(userId);
    const scope = JSON.stringify([userId, profile.updatedAt]);
    const existing = this.inFlight.get(scope);
    if (existing) {
      // A manual refresh joining an automatic one must still be allowed to
      // recover a missing provider link, without launching a second print probe.
      if (!opts.auto) existing.intent.manual = true;
      return this.includeVerificationLink(await existing.promise);
    }
    const intent = { manual: !opts.auto };
    const promise = this.doRefresh(userId, profile, intent).finally(() => this.inFlight.delete(scope));
    this.inFlight.set(scope, { intent, promise });
    return this.includeVerificationLink(await promise);
  }

  private async runUsageCommand(
    profileDir: string,
    apiKey: string | null,
    subcommandArgs: string[]
  ): Promise<{ stdout: string; stderr: string }> {
    const spec = buildAgyCommandSpec({
      config: this.config,
      subcommandArgs,
      profileDir,
      geminiApiKey: apiKey,
      enableSandboxBwrap: false,
    });
    const usageHome = fs.mkdtempSync(path.join(profileDir, '.usage-home-'));
    try {
      prepareAgyUsageHome(profileDir, usageHome);
      return await execFileAsync(spec.command, spec.args, {
        cwd: usageHome,
        env: { ...spec.env, HOME: usageHome, USERPROFILE: usageHome },
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
      });
    } finally {
      fs.rmSync(usageHome, { recursive: true, force: true });
    }
  }

  private async doRefresh(userId: string, profile: AgyProfile, intent: { manual: boolean }): Promise<QuotaSnapshotRecord> {
    if (this.shuttingDown) {
      return {
        userId,
        status: 'unavailable',
        buckets: [],
        rawSummary: null,
        errorMessage: 'シャットダウン中',
        fetchedAt: 0,
      };
    }

    const persistSnapshot = (snap: QuotaSnapshotRecord, verificationUrl: string | null = null): QuotaSnapshotRecord => {
      if (this.shuttingDown) return { ...snap, status: 'unavailable', buckets: [], rawSummary: null };
      try {
        if (this.db.getAgyProfile(userId)?.updatedAt !== profile.updatedAt) return this.getCachedOrUnavailable(userId);
        this.db.saveQuotaSnapshot(snap);
        for (const [id, entry] of this.verificationLinks) {
          if (entry.fetchedAt + VERIFICATION_LINK_MAX_AGE_MS <= Date.now()) this.verificationLinks.delete(id);
        }
        if (verificationUrl) this.verificationLinks.set(userId, { url: verificationUrl, fetchedAt: snap.fetchedAt, profileVersion: profile.updatedAt });
        else this.verificationLinks.delete(userId);
        this.hub.emitDurable({ userId, type: 'quota.updated', payload: { quota: snap } });
      } catch {
        // A closed DB cannot confirm that this is still the linked account.
        return { ...snap, status: 'unavailable', buckets: [], rawSummary: null };
      }
      return snap;
    };

    const now = Date.now();
    const findVerification = (...outputs: unknown[]) => {
      if (profile.authMethod !== 'oauth-personal') return undefined;
      const actions = outputs
        .filter((part): part is string => typeof part === 'string')
        .map(parseQuotaAccountVerification).filter(action => action !== undefined);
      return actions.find(action => action.url) ?? actions[0];
    };
    let apiKey: string | null = null;
    try {
      const enc = this.db.getAgyEncryptedApiKey(userId);
      if (enc) {
        try {
          apiKey = decryptSmallSecret(enc, this.config.sessionSecret);
        } catch {
          apiKey = null;
        }
      }
    } catch {
      apiKey = null;
    }

    const verificationSnapshot = async (action: { kind: 'verify-account'; url: string | null }): Promise<QuotaSnapshotRecord> => {
      let url = action.url;
      // Only an explicit user refresh may run one additional official, read-only
      // quota command. Print-mode diagnostics can omit the provider continuation.
      if (!url && intent.manual && !this.shuttingDown && this.db.getAgyProfile(userId)?.updatedAt === profile.updatedAt) {
        try {
          const result = await this.runUsageCommand(profile.profileDir, apiKey, ['usage', '--json']);
          url = findVerification(result.stderr, result.stdout)?.url ?? null;
        } catch (error) {
          // Unsupported releases, timeouts or unrelated diagnostics do not start
          // a login or make a new link. The CLI normally exits 1 on verification.
          const diagnostic = error as { stderr?: unknown; stdout?: unknown } | null;
          url = findVerification(diagnostic?.stderr, diagnostic?.stdout)?.url ?? null;
        }
      }
      return persistSnapshot({
        userId, status: 'unavailable', buckets: [], rawSummary: null, errorMessage: VERIFICATION_NEEDED, fetchedAt: now,
        accountAction: { kind: 'verify-account', url: null },
      }, url);
    };

    fs.mkdirSync(profile.profileDir, { recursive: true, mode: 0o700 });

    try {
      let result: { stdout: string; stderr: string };
      try {
        result = await this.runUsageCommand(profile.profileDir, apiKey, [
          '-p',
          '/usage',
          '--output-format',
          'json',
        ]);
      } catch (firstErr) {
        const cliError = firstErr as { stderr?: unknown; stdout?: unknown };
        const msg = (firstErr instanceof Error ? firstErr.message : String(firstErr)).replace(/^Command failed:[^\r\n]*[\r\n]*/, '');
        const action = findVerification(cliError?.stderr, cliError?.stdout, msg);
        if (action) return verificationSnapshot(action);
        const optionsError = (typeof cliError?.stderr === 'string' ? cliError.stderr.trim() : '') || msg;
        if (/unknown option|invalid option|unrecognized (?:option|flag)|unknown flag/i.test(optionsError)) {
          result = await this.runUsageCommand(profile.profileDir, apiKey, ['-p', '/usage']);
        } else {
          throw firstErr;
        }
      }

      const combinedText = result.stdout.trim() ? result.stdout : result.stderr;
      const parsed = parseUsageOutput(combinedText);
      if (parsed.buckets.length === 0) {
        const action = findVerification(result.stderr, result.stdout);
        if (action) return verificationSnapshot(action);
      }
      const snap: QuotaSnapshotRecord = {
        userId,
        status: parsed.buckets.length > 0 || parsed.rawSummary ? 'ok' : 'unavailable',
        buckets: parsed.buckets,
        rawSummary: redactVerificationLinks(parsed.rawSummary ?? (result.stderr?.trim() || null)),
        errorMessage:
          parsed.buckets.length === 0 && !parsed.rawSummary
            ? '取得不可（公式CLI出力に利用枠情報が含まれません）'
            : null,
        fetchedAt: now,
      };
      return persistSnapshot(snap);
    } catch (err) {
      const errObj = err as { stderr?: unknown; stdout?: unknown; message?: unknown };
      const stderrText = typeof errObj?.stderr === 'string' ? stripAnsi(errObj.stderr).trim() : '';
      const rawMsg = err instanceof Error ? err.message : String(err);
      const action = findVerification(errObj?.stderr, errObj?.stdout, rawMsg.replace(/^Command failed:[^\r\n]*[\r\n]*/, ''));
      if (action) return verificationSnapshot(action);
      const cleanMsg = (stderrText || rawMsg.replace(/^Command failed:[^\n]*\n?/, '').trim() || rawMsg)
        .replace(/\s+/g, ' ')
        .trim();
      const snap: QuotaSnapshotRecord = {
        userId,
        status: 'unavailable',
        buckets: [],
        rawSummary: null,
        errorMessage: `取得不可 (${(redactVerificationLinks(cleanMsg) ?? '').slice(0, 240)})`,
        fetchedAt: now,
      };
      return persistSnapshot(snap);
    }
  }
}
