import * as V87ChatKit from '../v87/chat.jsx';
import { ShellButton, ShellLink } from './mobile/MobileShell';
import { SettingsField, SettingsAction, SettingsCatalogRow, SettingsSegment, SettingsSegments } from './mobile/SettingsChrome';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import type {
  McpAuthType,
  McpDiscoveredTool,
  McpServerRecord,
  McpTestResult,
  McpTransport,
} from '../types';
import { isStandalonePwa } from '../utils/notifications';
import { ExternalLinkIcon, PlusIcon, RefreshIcon, TrashIcon } from './Icons';
import { SettingsCatalog, type CatalogNavigation } from './SettingsCatalog';
import { ToggleSwitch } from './ToggleSwitch';

interface EditableKeyValue {
  id: string;
  name: string;
  value: string;
  keepExisting: boolean;
  maskedValue?: string;
}

type EditorViewMode = 'idle' | 'connect' | 'auth' | 'configure' | 'import';

const TRANSPORT_LABELS: Record<McpTransport, string> = {
  http: 'HTTP',
  sse: 'SSE',
  stdio: 'ローカル (stdio)',
};

const AUTH_LABELS: Record<McpAuthType, string> = {
  oauth: 'OAuth 2.0',
  bearer: 'Bearer トークン',
  api_key: 'API キー',
  headers: 'カスタムヘッダー',
  none: '認証なし',
};

function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

function formatServerStatusBadge(server: McpServerRecord): { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' } | null {
  if (server.transport === 'stdio') return null;
  if (server.authType === 'oauth') {
    const st = server.oauth?.status ?? 'disconnected';
    if (st === 'connected') return { label: '認証済', tone: 'ok' };
    if (st === 'expired') return { label: '期限切れ', tone: 'warn' };
    if (st === 'error') return { label: '認証エラー', tone: 'err' };
    return { label: '未認証', tone: 'warn' };
  }
  if (server.authType === 'bearer') return { label: 'Bearer', tone: 'ok' };
  if (server.authType === 'api_key') return { label: 'APIキー', tone: 'ok' };
  if (server.authType === 'headers') return { label: 'ヘッダー', tone: 'ok' };
  return { label: '認証なし', tone: 'muted' };
}

function ServerAuthBadge({server}: {server: McpServerRecord}) {
  const badge = formatServerStatusBadge(server);
  return badge ? <span className={`mcp-badge mcp-badge-${badge.tone}`}>{badge.label}</span> : null;
}

function ServerConnectionBadges({server}: {server: McpServerRecord}) {
  return <>
    <V87ChatKit.Status className="mcp-badge mcp-badge-transport">
      {TRANSPORT_LABELS[server.transport]}
    </V87ChatKit.Status>
    <ServerAuthBadge server={server} />
  </>;
}

export function McpSettings(navigation:CatalogNavigation) {
  const [search, setSearch] = useState('');
  const [connectionTab, setConnectionTab] = useState<'tools' | 'connection'>('tools');
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [callbackUrl, setCallbackUrl] = useState<string>(
    `${window.location.origin}/api/mcp/oauth/callback`
  );
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toolSavingName, setToolSavingName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [callbackCopyFeedback, setCallbackCopyFeedback] = useState<'copied' | 'failed' | null>(null);
  const callbackCopyAttempt = useRef(0);
  const [oauthPendingUrl, setOAuthPendingUrl] = useState<string | null>(null);
  const [oauthPendingState, setOAuthPendingState] = useState<string | null>(null);
  const [oauthManualInput, setOAuthManualInput] = useState('');
  const [testResult, setTestResult] = useState<McpTestResult | null>(null);

  const [viewMode, setViewMode] = useState<EditorViewMode>('idle');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorRevision, setEditorRevision] = useState<string | undefined>();

  // Connection fields
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [transport, setTransport] = useState<McpTransport>('http');
  const [enabled, setEnabled] = useState(true);

  // Local (stdio)
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [envRows, setEnvRows] = useState<EditableKeyValue[]>([]);

  // Remote (http / sse)
  const [url, setUrl] = useState('');
  const [authType, setAuthType] = useState<McpAuthType>('oauth');
  const [bearerToken, setBearerToken] = useState('');
  const [keepExistingBearer, setKeepExistingBearer] = useState(false);
  const [existingBearerMask, setExistingBearerMask] = useState('');
  const [apiKeyHeaderName, setApiKeyHeaderName] = useState('X-API-Key');
  const [apiKeyValue, setApiKeyValue] = useState('');
  const [keepExistingApiKey, setKeepExistingApiKey] = useState(false);
  const [existingApiKeyMask, setExistingApiKeyMask] = useState('');
  const [headerRows, setHeaderRows] = useState<EditableKeyValue[]>([]);

  // OAuth client fields
  const [oauthClientId, setOAuthClientId] = useState('');
  const [oauthClientSecret, setOAuthClientSecret] = useState('');
  const [clearClientSecret, setClearClientSecret] = useState(false);
  const [oauthAuthUrl, setOAuthAuthUrl] = useState('');
  const [oauthTokenUrl, setOAuthTokenUrl] = useState('');
  const [oauthScopes, setOAuthScopes] = useState('');
  const [oauthExtraParamsText, setOAuthExtraParamsText] = useState('');

  // Post-connection tool settings
  const [discoveredTools, setDiscoveredTools] = useState<McpDiscoveredTool[]>([]);
  const [allowedTools, setAllowedTools] = useState<string[]>([]);
  const [disabledTools, setDisabledTools] = useState<string[]>([]);
  const [alwaysAllowTools, setAlwaysAllowTools] = useState<string[]>([]);
  const [toolInputDraft, setToolInputDraft] = useState('');

  // JSON import state
  const [importJsonText, setImportJsonText] = useState('');
  const [importOverwrite, setImportOverwrite] = useState(false);

  const autoProbedServerIdRef = useRef<string | null>(null);

  const loadServers = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const res = await api.listMcpServers();
      const shared = res.servers.filter(server => server.scope === 'shared');
      setServers(shared);
      if (res.callbackUrl) setCallbackUrl(res.callbackUrl);
      return shared;
    } catch (err) {
      setListError(err instanceof ApiError ? err.message : 'サーバー一覧を読み込めませんでした。');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const populateServerState = useCallback(
    (srv: McpServerRecord, nextMode: 'auth' | 'configure', opts?: { keepNotice?: boolean }) => {
      callbackCopyAttempt.current++;
      setCallbackCopyFeedback(null);
      setSelectedId(srv.id);
      setEditorRevision(srv.revision);
      setConnectionTab('tools');
      setViewMode(nextMode);
      setName(srv.name);
      setDescription(srv.description);
      setTransport(srv.transport);
      setEnabled(srv.enabled);
      setDiscoveredTools(srv.discoveredTools ?? []);
      setAllowedTools(srv.allowedTools ?? []);
      setDisabledTools(srv.disabledTools ?? []);
      setAlwaysAllowTools(srv.alwaysAllowTools ?? []);
      setToolInputDraft('');

      setCommand(srv.command ?? '');
      setArgsText(srv.args.join('\n'));
      setEnvRows(
        srv.env.map((e) => ({
          id: uid(),
          name: e.name,
          value: '',
          keepExisting: e.hasValue,
          maskedValue: e.maskedValue,
        }))
      );
      setUrl(srv.url ?? '');
      setAuthType(srv.authType);

      const authHeader = srv.headers.find((h) => h.name.toLowerCase() === 'authorization');
      if (srv.authType === 'bearer' && authHeader) {
        setKeepExistingBearer(authHeader.hasValue);
        setExistingBearerMask(authHeader.maskedValue);
        setBearerToken('');
        setHeaderRows(
          srv.headers
            .filter((h) => h.name.toLowerCase() !== 'authorization')
            .map((h) => ({
              id: uid(),
              name: h.name,
              value: '',
              keepExisting: h.hasValue,
              maskedValue: h.maskedValue,
            }))
        );
        setApiKeyHeaderName('X-API-Key');
        setApiKeyValue('');
        setKeepExistingApiKey(false);
        setExistingApiKeyMask('');
      } else if (srv.authType === 'api_key' && srv.headers.length > 0) {
        const primary = srv.headers[0];
        setApiKeyHeaderName(primary.name);
        setKeepExistingApiKey(primary.hasValue);
        setExistingApiKeyMask(primary.maskedValue);
        setApiKeyValue('');
        setHeaderRows(
          srv.headers.slice(1).map((h) => ({
            id: uid(),
            name: h.name,
            value: '',
            keepExisting: h.hasValue,
            maskedValue: h.maskedValue,
          }))
        );
        setBearerToken('');
        setKeepExistingBearer(false);
        setExistingBearerMask('');
      } else {
        setBearerToken('');
        setKeepExistingBearer(false);
        setExistingBearerMask('');
        setApiKeyHeaderName('X-API-Key');
        setApiKeyValue('');
        setKeepExistingApiKey(false);
        setExistingApiKeyMask('');
        setHeaderRows(
          srv.headers.map((h) => ({
            id: uid(),
            name: h.name,
            value: '',
            keepExisting: h.hasValue,
            maskedValue: h.maskedValue,
          }))
        );
      }

      setOAuthClientId(srv.oauth?.clientId ?? '');
      setOAuthClientSecret('');
      setClearClientSecret(false);
      setOAuthAuthUrl(srv.oauth?.authorizationUrl ?? '');
      setOAuthTokenUrl(srv.oauth?.tokenUrl ?? '');
      setOAuthScopes(srv.oauth?.scopes ?? '');
      const extraPairs = Object.entries(srv.oauth?.extraAuthParams ?? {}).map(([k, v]) => `${k}=${v}`);
      setOAuthExtraParamsText(extraPairs.join('\n'));

      if (!opts?.keepNotice) {
        setTestResult(null);
        setError(null);
        setStatusNote(null);
      }
      setOAuthPendingUrl(null);
      setOAuthPendingState(null);
      setOAuthManualInput('');
    },
    []
  );

  const transitionToConfigureWithToolDiscovery = useCallback(
    async (srv: McpServerRecord, opts?: { statusMsg?: string }) => {
      populateServerState(srv, 'configure', {
        keepNotice: true,
      });
      autoProbedServerIdRef.current = srv.id;
      setStatusNote(opts?.statusMsg ?? 'ツール一覧を取得しています...');
      setError(null);
      try {
        const res = await api.testMcpServer(srv.id);
        if (autoProbedServerIdRef.current !== srv.id) return;
        setTestResult(res.result);
        if (res.server) {
          setDiscoveredTools(res.server.discoveredTools ?? []);
          setServers((prev) => prev.map((s) => (s.id === res.server!.id ? res.server! : s)));
        } else if (res.result.tools) {
          setDiscoveredTools(res.result.tools);
        }
        if (res.result.ok) {
          const count = res.result.tools?.length ?? res.server?.discoveredTools?.length ?? 0;
          setStatusNote(
            count > 0
              ? `接続を確認しました。${count} 件のツールを利用できます。`
              : opts?.statusMsg ?? '接続を確認しました。'
          );
        } else {
          setStatusNote(null);
          setError(res.result.message);
        }
      } catch (err) {
        if (autoProbedServerIdRef.current !== srv.id) return;
        setStatusNote(opts?.statusMsg ?? null);
        setError(err instanceof ApiError ? err.message : 'ツール一覧の取得に失敗しました。');
      }
    },
    [populateServerState]
  );

  // Listen for OAuth completion across postMessage, BroadcastChannel, localStorage, SyncHub WS, and PWA focus
  useEffect(() => {
    let current = true;
    const handleOAuthSuccess = (targetServerId: string | null | undefined, message?: string) => {
      setOAuthPendingUrl(null);
      setOAuthPendingState(null);
      setOAuthManualInput('');
      void loadServers().then((latest) => {
        if (!current || !latest) return;
        const target =
          (targetServerId ? latest.find((s) => s.id === targetServerId) : null) ??
          (selectedId ? latest.find((s) => s.id === selectedId) : null);
        if (target && target.oauth?.status === 'connected') {
          void transitionToConfigureWithToolDiscovery(target, {
            statusMsg: message || `「${target.name}」の認証が完了しました。`,
          });
        } else if (message) {
          setStatusNote(message);
          setError(null);
        }
      });
    };

    const handleCompletePayload = (
      data: {
        type?: string;
        ok?: boolean;
        serverId?: string;
        message?: string;
      } | null
    ) => {
      if (!data || data.type !== 'agy-mcp-oauth-complete') return;
      if (!selectedId || viewMode !== 'auth' || (data.serverId && data.serverId !== selectedId)) return;
      if (data.ok) {
        handleOAuthSuccess(data.serverId, data.message || '認証が完了しました。');
      } else {
        setOAuthPendingUrl(null);
        setOAuthPendingState(null);
        setError(data.message || '認証を完了できませんでした。');
      }
    };

    const onMessage = (evt: MessageEvent) => {
      if (evt.origin !== window.location.origin) return;
      handleCompletePayload(evt.data);
    };

    const onStorage = (evt: StorageEvent) => {
      if (evt.key !== 'agy_mcp_oauth_complete' || !evt.newValue) return;
      try {
        handleCompletePayload(JSON.parse(evt.newValue));
      } catch {
        // ignore
      }
    };

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('agy_mcp_oauth');
        bc.onmessage = (evt) => handleCompletePayload(evt.data);
      }
    } catch {
      bc = null;
    }

    const refreshAndDetectConnection = () => {
      void loadServers().then((latest) => {
        if (!current || !latest || !selectedId) return;
        const target = latest.find((s) => s.id === selectedId);
        if (!target || target.authType !== 'oauth') return;
        if (target.oauth?.status === 'connected' && oauthPendingUrl) {
          handleOAuthSuccess(target.id, `「${target.name}」の認証が完了しました。`);
        } else if (target.oauth?.status === 'error' && target.oauth?.error && oauthPendingUrl) {
          setError(target.oauth.error);
        }
      });
    };

    const onMcpUpdated = () => {
      refreshAndDetectConnection();
    };

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && oauthPendingUrl) {
        refreshAndDetectConnection();
      }
    };

    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    window.addEventListener('agy:mcp-updated', onMcpUpdated);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    return () => {
      current = false;
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('agy:mcp-updated', onMcpUpdated);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      try {
        bc?.close();
      } catch {
        // ignore
      }
    };
  }, [loadServers, selectedId, oauthPendingUrl, viewMode, transitionToConfigureWithToolDiscovery]);

  const filteredServers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return query ? servers.filter(server => server.name.toLocaleLowerCase().includes(query)) : servers;
  }, [search, servers]);

  const selectedServer = useMemo(
    () => (selectedId ? servers.find((s) => s.id === selectedId) ?? null : null),
    [servers, selectedId]
  );

  // Auto-discover tools once when opening configure view for a connected server that has no cached tools yet
  useEffect(() => {
    if (viewMode !== 'configure' || !selectedServer) return;
    if (selectedServer.discoveredTools.length > 0) return;
    if (selectedServer.authType === 'oauth' && selectedServer.oauth?.status !== 'connected') return;
    if (autoProbedServerIdRef.current === selectedServer.id) return;
    autoProbedServerIdRef.current = selectedServer.id;
    let active = true;
    void (async () => {
      try {
        const res = await api.testMcpServer(selectedServer.id);
        if (!active) return;
        if (res.server) {
          setDiscoveredTools(res.server.discoveredTools ?? []);
          setServers((prev) => prev.map((s) => (s.id === res.server!.id ? res.server! : s)));
        } else if (res.result.tools) {
          setDiscoveredTools(res.result.tools);
        }
      } catch {
        // Keep manual refresh button available
      }
    })();
    return () => { active = false; };
  }, [viewMode, selectedServer]);

  const openConnectScreen = (initialTransport: McpTransport = 'http') => {
    setSelectedId(null);
    setViewMode('connect');
    setName('');
    setDescription('');
    setTransport(initialTransport);
    setEnabled(true);
    setDiscoveredTools([]);
    setAllowedTools([]);
    setDisabledTools([]);
    setAlwaysAllowTools([]);
    setCommand('');
    setArgsText('');
    setEnvRows([]);
    setUrl('');
    setAuthType(initialTransport === 'stdio' ? 'none' : 'oauth');
    setBearerToken('');
    setKeepExistingBearer(false);
    setExistingBearerMask('');
    setApiKeyHeaderName('X-API-Key');
    setApiKeyValue('');
    setKeepExistingApiKey(false);
    setExistingApiKeyMask('');
    setHeaderRows([]);
    setOAuthClientId('');
    setOAuthClientSecret('');
    setClearClientSecret(false);
    setOAuthAuthUrl('');
    setOAuthTokenUrl('');
    setOAuthScopes('');
    setOAuthExtraParamsText('');
    setTestResult(null);
    setOAuthPendingUrl(null);
    setOAuthPendingState(null);
    setOAuthManualInput('');
    setError(null);
    setStatusNote(null);
  };

  const openImportForm = () => {
    setSelectedId(null);
    setViewMode('import');
    setImportJsonText('');
    setImportOverwrite(false);
    setError(null);
    setStatusNote(null);
    setOAuthPendingUrl(null);
    setTestResult(null);
  };

  const buildHeadersPayload = (): Array<{ name: string; value?: string; keepExisting?: boolean }> => {
    const out: Array<{ name: string; value?: string; keepExisting?: boolean }> = [];
    if (authType === 'bearer') {
      if (bearerToken.trim()) {
        const val = bearerToken.trim();
        out.push({
          name: 'Authorization',
          value: /^bearer\s+/i.test(val) ? val : `Bearer ${val}`,
        });
      } else if (keepExistingBearer) {
        out.push({ name: 'Authorization', keepExisting: true });
      }
    } else if (authType === 'api_key') {
      const hName = apiKeyHeaderName.trim() || 'X-API-Key';
      if (apiKeyValue.trim()) {
        out.push({ name: hName, value: apiKeyValue.trim() });
      } else if (keepExistingApiKey) {
        out.push({ name: hName, keepExisting: true });
      }
    }
    for (const row of headerRows) {
      const k = row.name.trim();
      if (!k) continue;
      if (row.keepExisting && !row.value) {
        out.push({ name: k, keepExisting: true });
      } else {
        out.push({ name: k, value: row.value });
      }
    }
    return out;
  };

  const parseExtraParams = (): Record<string, string> | null => {
    const out: Record<string, string> = {};
    for (const line of oauthExtraParamsText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (k && v) out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : null;
  };

  const buildConnectionPayload = () => {
    const args = argsText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const env = envRows
      .filter((r) => r.name.trim().length > 0)
      .map((r) =>
        r.keepExisting && !r.value
          ? { name: r.name.trim(), keepExisting: true }
          : { name: r.name.trim(), value: r.value }
      );
    const headers = transport === 'stdio' ? undefined : buildHeadersPayload();
    const oauthConfig =
      transport !== 'stdio' && authType === 'oauth'
        ? {
            clientId: oauthClientId.trim() || null,
            ...(clearClientSecret
              ? { clearClientSecret: true }
              : oauthClientSecret.trim()
                ? { clientSecret: oauthClientSecret.trim() }
                : {}),
            authorizationUrl: oauthAuthUrl.trim() || null,
            tokenUrl: oauthTokenUrl.trim() || null,
            scopes: oauthScopes.trim() || null,
            extraAuthParams: parseExtraParams(),
          }
        : null;

    return {
      name: name.trim(),
      description: description.trim(),
      transport,
      command: transport === 'stdio' ? command.trim() : null,
      args: transport === 'stdio' ? args : [],
      env: transport === 'stdio' ? env : [],
      url: transport === 'stdio' ? null : url.trim(),
      authType: transport === 'stdio' ? ('none' as McpAuthType) : authType,
      headers,
      oauthConfig,
    };
  };

  // Step 1: Submit initial connection screen
  const handleConnectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setStatusNote(null);
    setTestResult(null);

    try {
      const payload = buildConnectionPayload();
      const res = await api.createMcpServer({
        ...payload,
        scope: 'shared',
        enabled: true,
      });
      const saved = res.server;
      await loadServers();

      if (saved.transport !== 'stdio' && saved.authType === 'oauth') {
        populateServerState(saved, 'auth');
        return;
      }

      await transitionToConfigureWithToolDiscovery(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '接続の作成に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  // Save edited connection details from Auth or Configure view
  const handleSaveConnectionSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    setStatusNote(null);

    try {
      const payload = buildConnectionPayload();
      const res = await api.updateMcpServer(selectedServer.id, { ...payload, expectedRevision: editorRevision });
      const saved = res.server;
      await loadServers();

      if (viewMode === 'auth' && saved.authType === 'oauth') {
        populateServerState(saved, 'auth', { keepNotice: true });
        setStatusNote('クライアント設定を更新しました。');
      } else {
        populateServerState(saved, 'configure', { keepNotice: true });
        setStatusNote('接続設定を保存しました。');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '設定を保存できませんでした。');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = async (srv: McpServerRecord, next: boolean) => {
    setError(null);
    setStatusNote(null);
    setBusy(true);
    try {
      const res = await api.updateMcpServer(srv.id, { enabled: next, expectedRevision: srv.revision });
      setServers((prev) => prev.map((s) => (s.id === res.server.id ? res.server : s)));
      if (selectedId === srv.id) {
        setEditorRevision(old => old === srv.revision ? res.server.revision : old);
        setEnabled(res.server.enabled);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '有効状態の切り替えに失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedServer) return;
    if (!window.confirm(`「${selectedServer.name}」を削除しますか？`)) return;
    setBusy(true);
    setError(null);
    setStatusNote(null);
    try {
      await api.deleteMcpServer(selectedServer.id, editorRevision);
      setSelectedId(null);
      setViewMode('idle');
      await loadServers();
      setStatusNote(`「${selectedServer.name}」を削除しました。`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '削除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleTestAndRefreshTools = async () => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    setTestResult(null);
    try {
      const res = await api.testMcpServer(selectedServer.id);
      setTestResult(res.result);
      if (res.server) {
        setDiscoveredTools(res.server.discoveredTools ?? []);
        setServers((prev) => prev.map((s) => (s.id === res.server!.id ? res.server! : s)));
      } else if (res.result.tools) {
        setDiscoveredTools(res.result.tools);
      }
      if (res.result.ok) {
        const count = res.result.tools?.length ?? res.server?.discoveredTools?.length ?? 0;
        setStatusNote(count > 0 ? `${count} 件のツールを取得しました。` : res.result.message);
      } else {
        setError(res.result.message);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '接続確認に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleStartOAuth = async () => {
    if (!selectedServer) return;
    const standalone = isStandalonePwa();
    const popup = !standalone
      ? window.open('about:blank', 'agy_mcp_oauth', 'width=620,height=760')
      : null;

    setBusy(true);
    setError(null);
    setStatusNote(null);
    setOAuthPendingUrl(null);
    setOAuthPendingState(null);
    try {
      const res = await api.startMcpOAuth(selectedServer.id);
      setOAuthPendingUrl(res.authorizationUrl);
      setOAuthPendingState(res.state);

      if (popup && !popup.closed) {
        popup.location.replace(res.authorizationUrl);
        setStatusNote(
          res.mode === 'code_paste'
            ? '別ウィンドウでログインしてください。完了後のURLまたはコードを下に貼り付けて完了できます。'
            : '別ウィンドウでログインと権限の許可を完了してください。完了すると自動で次の画面へ進みます。'
        );
      } else if (standalone) {
        window.location.assign(res.launchUrl || res.authorizationUrl);
        setStatusNote('認証ページへ移動しました。完了すると自動で戻ります。');
      } else {
        setStatusNote('下の「共有接続を認証」からログインを完了してください。');
      }
    } catch (err) {
      if (popup && !popup.closed) {
        try {
          popup.close();
        } catch {
          // ignore
        }
      }
      setError(err instanceof ApiError ? err.message : '認証ページを開けませんでした。');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteOAuthManual = async () => {
    if (!selectedServer || !oauthManualInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.completeMcpOAuth(selectedServer.id, {
        codeOrUrl: oauthManualInput.trim(),
        state: oauthPendingState,
      });
      setOAuthPendingUrl(null);
      setOAuthPendingState(null);
      setOAuthManualInput('');
      await loadServers();
      await transitionToConfigureWithToolDiscovery(res.server, {
        statusMsg: `「${res.server.name}」の認証が完了しました。`,
      });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'コードまたは URL の検証に失敗しました。'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnectOAuth = async () => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    setStatusNote(null);
    setOAuthPendingUrl(null);
    setOAuthPendingState(null);
    setOAuthManualInput('');
    try {
      const res = await api.disconnectMcpOAuth(selectedServer.id);
      await loadServers();
      populateServerState(res.server, 'configure', { keepNotice: true });
      setStatusNote('認証を解除しました。');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '認証解除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setStatusNote(null);
    try {
      const res = await api.importMcpJson({
        scope: 'shared',
        rawJson: importJsonText,
        overwrite: importOverwrite,
      });
      await loadServers();
      const first = res.imported[0];
      if (first) {
        if (first.transport !== 'stdio' && first.authType === 'oauth' && first.oauth?.status !== 'connected') {
          populateServerState(first, 'auth', { keepNotice: true });
        } else {
          await transitionToConfigureWithToolDiscovery(first);
        }
      } else {
        setViewMode('idle');
      }
      const skippedMsg = res.skipped.length > 0 ? `（スキップ: ${res.skipped.join(', ')}）` : '';
      setStatusNote(`${res.imported.length} 件を取り込みました${skippedMsg}。`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'JSON の取り込みに失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const copyCallbackUrl = async () => {
    const attempt = ++callbackCopyAttempt.current;
    setCallbackCopyFeedback(null);
    try {
      await navigator.clipboard.writeText(callbackUrl);
      if (callbackCopyAttempt.current === attempt) setCallbackCopyFeedback('copied');
    } catch {
      if (callbackCopyAttempt.current === attempt) setCallbackCopyFeedback('failed');
    }
  };

  // Unified tool list for Configure view
  const mergedTools = useMemo(() => {
    const map = new Map<string, McpDiscoveredTool>();
    for (const t of discoveredTools) {
      map.set(t.name, t);
    }
    for (const nameItem of [...allowedTools, ...disabledTools, ...alwaysAllowTools]) {
      if (!map.has(nameItem)) {
        map.set(nameItem, { name: nameItem });
      }
    }
    return [...map.values()];
  }, [discoveredTools, allowedTools, disabledTools, alwaysAllowTools]);

  const isToolEnabled = useCallback(
    (toolName: string): boolean => {
      if (disabledTools.includes(toolName)) return false;
      if (allowedTools.length > 0) return allowedTools.includes(toolName);
      return true;
    },
    [allowedTools, disabledTools]
  );

  const persistToolPolicies = async (
    nextAllowed: string[],
    nextDisabled: string[],
    nextAlwaysAllow: string[],
    savingKey: string
  ) => {
    if (!selectedServer || busy || toolSavingName !== null) return false;
    const prevAllowed = allowedTools;
    const prevDisabled = disabledTools;
    const prevAlways = alwaysAllowTools;

    setAllowedTools(nextAllowed);
    setDisabledTools(nextDisabled);
    setAlwaysAllowTools(nextAlwaysAllow);
    setToolSavingName(savingKey);
    setError(null);
    try {
      const res = await api.updateMcpServer(selectedServer.id, {
        expectedRevision: editorRevision,
        allowedTools: nextAllowed,
        disabledTools: nextDisabled,
        alwaysAllowTools: nextAlwaysAllow,
      });
      setEditorRevision(res.server.revision);
      setServers((prev) => prev.map((s) => (s.id === res.server.id ? res.server : s)));
      setAllowedTools(res.server.allowedTools);
      setDisabledTools(res.server.disabledTools);
      setAlwaysAllowTools(res.server.alwaysAllowTools);
      return true;
    } catch (err) {
      setAllowedTools(prevAllowed);
      setDisabledTools(prevDisabled);
      setAlwaysAllowTools(prevAlways);
      setError(err instanceof ApiError ? err.message : 'ツール設定の更新に失敗しました。');
      return false;
    } finally {
      setToolSavingName(null);
    }
  };

  const handleToggleToolEnabled = (toolName: string, nextEnabled: boolean) => {
    const nextAllowed = nextEnabled && allowedTools.length
      ? Array.from(new Set([...allowedTools, toolName])) : allowedTools;
    const nextDisabled = nextEnabled ? disabledTools.filter(name => name !== toolName)
      : Array.from(new Set([...disabledTools, toolName]));
    const nextAlways = nextEnabled ? alwaysAllowTools : alwaysAllowTools.filter(name => name !== toolName);
    // In the runtime an empty allow-list means unrestricted, not “none”.
    // Preserve a positive allow-list even when its last available tool is disabled.
    void persistToolPolicies(nextAllowed, nextDisabled, nextAlways, toolName);
  };

  const handleSetToolPolicy = (toolName: string, policy: 'ask' | 'always') => {
    const nextAlways =
      policy === 'always'
        ? alwaysAllowTools.includes(toolName)
          ? alwaysAllowTools
          : [...alwaysAllowTools, toolName]
        : alwaysAllowTools.filter((n) => n !== toolName);
    void persistToolPolicies(allowedTools, disabledTools, nextAlways, toolName);
  };

  const handleEnableAllTools = () => {
    const allowed = allowedTools.length ? Array.from(new Set([...allowedTools, ...mergedTools.map(tool => tool.name)])) : [];
    void persistToolPolicies(allowed, [], alwaysAllowTools, '__bulk__');
  };

  const handleResetAllToAsk = () => {
    void persistToolPolicies(allowedTools, disabledTools, [], '__bulk__');
  };

  const handleAddManualTools = () => {
    const tokens = toolInputDraft
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (tokens.length === 0) return;

    const nextDisabled = disabledTools.filter((n) => !tokens.includes(n));
    const restrict = allowedTools.length > 0 || discoveredTools.length === 0;
    const nextAllowed = restrict ? Array.from(new Set([...allowedTools, ...tokens])) : allowedTools;
    void persistToolPolicies(nextAllowed, nextDisabled, alwaysAllowTools, '__bulk__').then(saved => {
      if (!saved) return;
      if (!restrict) {
        // Unrestricted already includes these tools. Do not change its access policy.
        setDiscoveredTools(prev => [...prev, ...tokens.filter((name, index) =>
          tokens.indexOf(name) === index && !prev.some(tool => tool.name === name)).map(name => ({ name }))]);
      }
      setToolInputDraft('');
    });
  };

  const enabledToolsCount = useMemo(
    () => mergedTools.filter((t) => isToolEnabled(t.name)).length,
    [mergedTools, isToolEnabled]
  );
  const effectiveAlwaysCount = useMemo(
    () => mergedTools.filter((t) => isToolEnabled(t.name) && alwaysAllowTools.includes(t.name)).length,
    [mergedTools, isToolEnabled, alwaysAllowTools]
  );

  const renderConnectionFields = (idPrefix: string, includeDescription: boolean) => (
    <>
      <div className="mcp-grid-2">
        <SettingsField explicit heading={<label htmlFor={`${idPrefix}-name`}>サーバー名 *</label>}>
          <V87ChatKit.Field
            id={`${idPrefix}-name`}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例: linear / github"
            pattern="^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$"
            required
          />
        </SettingsField>

        <SettingsField explicit heading={<label htmlFor={`${idPrefix}-transport`}>接続方法</label>}>
          <V87ChatKit.Choice
            id={`${idPrefix}-transport`}
            value={transport}
            onChange={(e) => {
              const next = e.target.value as McpTransport;
              setTransport(next);
              if (next === 'stdio') setAuthType('none');
              else if (authType === 'none' && transport === 'stdio') setAuthType('oauth');
            }}
          >
            <option value="http">{TRANSPORT_LABELS.http}</option>
            <option value="sse">{TRANSPORT_LABELS.sse}</option>
            <option value="stdio">{TRANSPORT_LABELS.stdio}</option>
          </V87ChatKit.Choice>
        </SettingsField>
      </div>

      {includeDescription && (
        <SettingsField explicit heading={<label htmlFor={`${idPrefix}-desc`}>メモ（任意）</label>}>
          <V87ChatKit.Field
            id={`${idPrefix}-desc`}
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="用途や補足"
          />
        </SettingsField>
      )}

      {transport === 'stdio' ? (
        <>
          <SettingsField explicit heading={<label htmlFor={`${idPrefix}-cmd`}>コマンド *</label>}>
            <V87ChatKit.Field
              id={`${idPrefix}-cmd`}
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="例: npx / uvx / node"
              required
            />
          </SettingsField>

          <SettingsField explicit heading={<label htmlFor={`${idPrefix}-args`}>引数（1行に1つ）</label>}>
            <V87ChatKit.Writing
              id={`${idPrefix}-args`}
              rows={3}
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/path/to/dir'}
            />
          </SettingsField>

          <div className="form-group">
            <div className="mcp-kv-header">
              <span className="mcp-kv-label">環境変数</span>
              <SettingsAction intent="secondary"
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() =>
                  setEnvRows((prev) => [
                    ...prev,
                    { id: uid(), name: '', value: '', keepExisting: false },
                  ])
                }
              >
                <PlusIcon size={12} /> 追加
              </SettingsAction>
            </div>
            {envRows.map((row) => (
              <div key={row.id} className="mcp-kv-row">
                <V87ChatKit.Field
                  type="text"
                  value={row.name}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r) => (r.id === row.id ? { ...r, name: e.target.value } : r))
                    )
                  }
                  placeholder="変数名"
                  aria-label="環境変数名"
                />
                <V87ChatKit.Field
                  type="password"
                  value={row.value}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r) =>
                        r.id === row.id
                          ? { ...r, value: e.target.value, keepExisting: false }
                          : r
                      )
                    )
                  }
                  placeholder={row.keepExisting ? `設定済 (${row.maskedValue}) — 変更時のみ入力` : '値'}
                  aria-label="環境変数の値"
                />
                <ShellButton
                  type="button"
                  className="icon-btn"
                  aria-label="環境変数を削除"
                  onClick={() => setEnvRows((prev) => prev.filter((r) => r.id !== row.id))}
                >
                  <TrashIcon size={14} />
                </ShellButton>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="mcp-grid-2">
            <SettingsField explicit heading={<label htmlFor={`${idPrefix}-url`}>サーバー URL *</label>}>
              <V87ChatKit.Field
                id={`${idPrefix}-url`}
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.example.com/mcp"
                required
              />
            </SettingsField>

            <SettingsField explicit heading={<label htmlFor={`${idPrefix}-auth`}>認証方法</label>}>
              <V87ChatKit.Choice
                id={`${idPrefix}-auth`}
                value={authType}
                onChange={(e) => setAuthType(e.target.value as McpAuthType)}
              >
                <option value="oauth">{AUTH_LABELS.oauth}</option>
                <option value="bearer">{AUTH_LABELS.bearer}</option>
                <option value="api_key">{AUTH_LABELS.api_key}</option>
                <option value="headers">{AUTH_LABELS.headers}</option>
                <option value="none">{AUTH_LABELS.none}</option>
              </V87ChatKit.Choice>
            </SettingsField>
          </div>

          {authType === 'bearer' && (
            <SettingsField explicit heading={<label htmlFor={`${idPrefix}-bearer`}>Bearer トークン</label>}>
              <V87ChatKit.Field
                id={`${idPrefix}-bearer`}
                type="password"
                value={bearerToken}
                onChange={(e) => {
                  setBearerToken(e.target.value);
                  if (e.target.value) setKeepExistingBearer(false);
                }}
                placeholder={keepExistingBearer ? `設定済 (${existingBearerMask}) — 変更時のみ入力` : 'トークンを入力'}
              />
            </SettingsField>
          )}

          {authType === 'api_key' && (
            <div className="mcp-grid-2">
              <SettingsField explicit heading={<label htmlFor={`${idPrefix}-apikey-name`}>ヘッダー名</label>}>
                <V87ChatKit.Field
                  id={`${idPrefix}-apikey-name`}
                  type="text"
                  value={apiKeyHeaderName}
                  onChange={(e) => setApiKeyHeaderName(e.target.value)}
                  placeholder="X-API-Key"
                />
              </SettingsField>
              <SettingsField explicit heading={<label htmlFor={`${idPrefix}-apikey-val`}>API キー</label>}>
                <V87ChatKit.Field
                  id={`${idPrefix}-apikey-val`}
                  type="password"
                  value={apiKeyValue}
                  onChange={(e) => {
                    setApiKeyValue(e.target.value);
                    if (e.target.value) setKeepExistingApiKey(false);
                  }}
                  placeholder={keepExistingApiKey ? `設定済 (${existingApiKeyMask}) — 変更時のみ入力` : 'API キーを入力'}
                />
              </SettingsField>
            </div>
          )}

          {(authType === 'headers' || authType === 'bearer' || authType === 'api_key') && (
            <div className="form-group">
              <div className="mcp-kv-header">
                <span className="mcp-kv-label">
                  {authType === 'headers' ? 'HTTP ヘッダー' : '追加ヘッダー（任意）'}
                </span>
                <SettingsAction intent="secondary"
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() =>
                    setHeaderRows((prev) => [
                      ...prev,
                      { id: uid(), name: '', value: '', keepExisting: false },
                    ])
                  }
                >
                  <PlusIcon size={12} /> 追加
                </SettingsAction>
              </div>
              {headerRows.map((row) => (
                <div key={row.id} className="mcp-kv-row">
                  <V87ChatKit.Field
                    type="text"
                    value={row.name}
                    onChange={(e) =>
                      setHeaderRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, name: e.target.value } : r))
                      )
                    }
                    placeholder="ヘッダー名"
                    aria-label="HTTPヘッダー名"
                  />
                  <V87ChatKit.Field
                    type="password"
                    value={row.value}
                    onChange={(e) =>
                      setHeaderRows((prev) =>
                        prev.map((r) =>
                          r.id === row.id
                            ? { ...r, value: e.target.value, keepExisting: false }
                            : r
                        )
                      )
                    }
                    placeholder={row.keepExisting ? `設定済 (${row.maskedValue}) — 変更時のみ入力` : '値'}
                    aria-label="HTTPヘッダー値"
                  />
                  <ShellButton
                    type="button"
                    className="icon-btn"
                    aria-label="ヘッダーを削除"
                    onClick={() => setHeaderRows((prev) => prev.filter((r) => r.id !== row.id))}
                  >
                    <TrashIcon size={14} />
                  </ShellButton>
                </div>
              ))}
            </div>
          )}

          {authType === 'oauth' && (
            <section className="mcp-oauth-advanced">
              <h4>OAuth クライアント（任意）</h4>
              <div className="mcp-grid-2">
                <SettingsField explicit heading={<label htmlFor={`${idPrefix}-oauth-cid`}>Client ID</label>}>
                  <V87ChatKit.Field
                    id={`${idPrefix}-oauth-cid`}
                    type="text"
                    value={oauthClientId}
                    onChange={(e) => setOAuthClientId(e.target.value)}
                    placeholder="自動取得"
                  />
                </SettingsField>
                <SettingsField explicit heading={<label htmlFor={`${idPrefix}-oauth-csec`}>Client Secret</label>}>
                  <V87ChatKit.Field
                    id={`${idPrefix}-oauth-csec`}
                    type="password"
                    value={oauthClientSecret}
                    onChange={(e) => {
                      setOAuthClientSecret(e.target.value);
                      if (e.target.value) setClearClientSecret(false);
                    }}
                    placeholder={selectedServer?.oauth?.hasClientSecret ? '設定済 — 変更時のみ入力' : '任意'}
                  />
                </SettingsField>
              </div>
              <div className="mcp-grid-2">
                <SettingsField explicit heading={<label htmlFor={`${idPrefix}-oauth-authurl`}>Authorization URL</label>}>
                  <V87ChatKit.Field
                    id={`${idPrefix}-oauth-authurl`}
                    type="url"
                    value={oauthAuthUrl}
                    onChange={(e) => setOAuthAuthUrl(e.target.value)}
                    placeholder="自動取得"
                  />
                </SettingsField>
                <SettingsField explicit heading={<label htmlFor={`${idPrefix}-oauth-tokurl`}>Token URL</label>}>
                  <V87ChatKit.Field
                    id={`${idPrefix}-oauth-tokurl`}
                    type="url"
                    value={oauthTokenUrl}
                    onChange={(e) => setOAuthTokenUrl(e.target.value)}
                    placeholder="自動取得"
                  />
                </SettingsField>
              </div>
              <SettingsField explicit heading={<label htmlFor={`${idPrefix}-oauth-scopes`}>スコープ</label>}>
                <V87ChatKit.Field
                  id={`${idPrefix}-oauth-scopes`}
                  type="text"
                  value={oauthScopes}
                  onChange={(e) => setOAuthScopes(e.target.value)}
                  placeholder="例: mcp:tools"
                />
              </SettingsField>
              <SettingsField explicit heading={<label htmlFor={`${idPrefix}-oauth-extra`}>追加パラメータ（key=value）</label>}>
                <V87ChatKit.Writing
                  id={`${idPrefix}-oauth-extra`}
                  rows={2}
                  value={oauthExtraParamsText}
                  onChange={(e) => setOAuthExtraParamsText(e.target.value)}
                  placeholder="resource=https://example.com"
                />
              </SettingsField>
            </section>
          )}
        </>
      )}
    </>
  );

  const exitEditor = () => {
    callbackCopyAttempt.current++;
    setCallbackCopyFeedback(null);
    autoProbedServerIdRef.current = null;
    setViewMode('idle');
    setSelectedId(null);
    setError(null);
    setStatusNote(null);
    setOAuthPendingUrl(null);
    setOAuthPendingState(null);
    setOAuthManualInput('');
    setOAuthClientSecret('');
    setApiKeyValue('');
    setBearerToken('');
    setHeaderRows([]);
    setEnvRows([]);
    setImportJsonText('');
  };

  return (
    <SettingsCatalog {...navigation}
      search={search} onSearch={setSearch} searchLabel="MCP を検索"
      error={error} notice={statusNote} busy={busy || Boolean(toolSavingName)}
      onBack={exitEditor}
      actions={<>
        <SettingsAction intent="secondary" type="button" className="btn btn-secondary btn-sm" onClick={openImportForm} disabled={busy}>JSON 取込</SettingsAction>
        <SettingsAction intent="primary" type="button" className="btn btn-primary btn-sm" aria-label="サーバーを追加"
          disabled={busy} onClick={() => openConnectScreen('http')}><PlusIcon size={15} />追加</SettingsAction>
      </>}
      list={loading ? <p role="status">読み込み中…</p> : listError ? (
        <V87ChatKit.Notice className="error-box" role="alert">
          {listError}
          <SettingsAction intent="secondary" type="button" className="btn btn-secondary btn-sm" onClick={() => void loadServers()}>再読み込み</SettingsAction>
        </V87ChatKit.Notice>
      ) : !filteredServers.length ? (
        <p className="muted-sm">{search.trim() ? '一致するサーバーはありません' : 'サーバーはありません'}</p>
      ) : filteredServers.map(srv => {
        return (
          <SettingsCatalogRow key={srv.id} title={srv.name} labelled busy={busy} onOpen={() => {
            const needsAuth = srv.transport !== 'stdio' && srv.authType === 'oauth' && srv.oauth?.status !== 'connected';
            populateServerState(srv, needsAuth ? 'auth' : 'configure');
          }} trailing={srv.authType === 'oauth' && <ServerAuthBadge server={srv} />}
            control={<ToggleSwitch checked={srv.enabled} label="" disabled={busy}
              ariaLabel={`${srv.name} を有効にする`} onChange={next => void handleToggleEnabled(srv, next)} />}
          />
        );
      })}
      editor={viewMode === 'idle' ? null : (
        <>
          {viewMode === 'import' && (
            <form onSubmit={handleImportJson} className="mcp-form">
              <SettingsField explicit heading={<label htmlFor="mcp-import-json">JSON 設定</label>}>
                <V87ChatKit.Writing
                  id="mcp-import-json"
                  rows={10}
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  placeholder={`{\n  "mcpServers": {\n    "linear": {\n      "url": "https://mcp.linear.app/mcp"\n    }\n  }\n}`}
                  required
                />
              </SettingsField>

              <ToggleSwitch
                checked={importOverwrite}
                label="同名のサーバーがある場合は上書きする"
                onChange={setImportOverwrite}
              />

              <div className="row-actions mcp-form-actions" style={{ marginTop: 10 }}>
                <SettingsAction intent="primary" type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                  全員用に取り込む
                </SettingsAction>
              </div>
            </form>
          )}
          {/* Step 1: Connect Screen — ONLY connection essentials */}
          {viewMode === 'connect' && (
            <form onSubmit={handleConnectSubmit} className="mcp-form">
              <h4>サーバーを追加</h4>
              {renderConnectionFields('mcp-connect', false)}

              <div className="row-actions mcp-form-actions" style={{ marginTop: 6 }}>
                <SettingsAction intent="primary" type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                  {busy
                    ? '処理中...'
                    : transport !== 'stdio' && authType === 'oauth'
                      ? '全員用に追加して認証へ'
                      : '全員用に追加して接続'}
                </SettingsAction>
              </div>
            </form>
          )}

          {/* Step 2: Dedicated Auth UI (OAuth) */}
          {viewMode === 'auth' && selectedServer && (
            <div className="mcp-form">
              <div className="mcp-auth-card">
                <div className="mcp-auth-card-head">
                  <div>
                    <div className="mcp-auth-title">
                      <strong>{selectedServer.name}</strong>
                      <ServerConnectionBadges server={selectedServer} />
                    </div>
                    {selectedServer.url && (
                      <div className="muted-xs" style={{ marginTop: 4, wordBreak: 'break-all' }}>
                        {selectedServer.url}
                      </div>
                    )}
                  </div>
                </div>

                {selectedServer.oauth?.error && (
                  <V87ChatKit.Notice className="error-box" role="alert">
                    {selectedServer.oauth.error}
                  </V87ChatKit.Notice>
                )}

                <div className="row-actions" style={{ flexWrap: 'wrap' }}>
                  <SettingsAction intent="primary"
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => void handleStartOAuth()}
                  >
                    <ExternalLinkIcon size={14} />
                    <span>
                      {selectedServer.oauth?.status === 'connected' ? '共有接続を再認証' : '共有接続を認証'}
                    </span>
                  </SettingsAction>

                  {oauthPendingUrl && (
                    <ShellLink
                      href={oauthPendingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secondary btn-sm"
                    >
                      <span>ページをもう一度開く</span>
                      <ExternalLinkIcon size={13} />
                    </ShellLink>
                  )}

                  {selectedServer.oauth?.status === 'connected' && (
                    <SettingsAction intent="secondary"
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void transitionToConfigureWithToolDiscovery(selectedServer)
                      }
                    >
                      ツール設定へ進む
                    </SettingsAction>
                  )}
                </div>

                <div className="mcp-auth-manual">
                  <label htmlFor="mcp-oauth-manual" className="mcp-kv-label">
                    リダイレクト後の URL または認可コード（自動反映されない場合）
                  </label>
                  <div className="mcp-tools-add-row">
                    <V87ChatKit.Field
                      id="mcp-oauth-manual"
                      type="text"
                      value={oauthManualInput}
                      onChange={(e) => setOAuthManualInput(e.target.value)}
                      placeholder="https://... または code を貼り付け"
                    />
                    <SettingsAction intent="secondary"
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy || !oauthManualInput.trim()}
                      onClick={() => void handleCompleteOAuthManual()}
                    >
                      共有接続の認証を完了
                    </SettingsAction>
                  </div>
                </div>
              </div>

              <section>
                <h4>接続情報</h4>
                <form onSubmit={handleSaveConnectionSettings} className="mcp-oauth-advanced">
                  <div className="mcp-callback-row" style={{ marginTop: 0 }}>
                    <span className="mcp-kv-label">コールバック URL</span>
                    <div className="mcp-callback-copy">
                      <code>{callbackUrl}</code>
                      <SettingsAction intent="secondary" type="button" className="btn btn-secondary btn-xs" onClick={copyCallbackUrl}>
                        コピー
                      </SettingsAction>
                    </div>
                    {callbackCopyFeedback === 'copied' && <p className="muted-sm" role="status">コールバック URL をコピーしました。</p>}
                    {callbackCopyFeedback === 'failed' && <V87ChatKit.Notice className="error-box" role="alert">コピーできませんでした。表示された URL を選択してコピーしてください。</V87ChatKit.Notice>}
                  </div>
                  {renderConnectionFields('mcp-auth-edit', false)}
                  <div className="row-actions">
                    <SettingsAction intent="secondary" type="submit" className="btn btn-secondary btn-sm" disabled={busy}>
                      共有接続を保存
                    </SettingsAction>
                  </div>
                </form>
              </section>

              <div className="row-actions" style={{ justifyContent: 'space-between' }}>
                <SettingsAction intent="plain"
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => populateServerState(selectedServer, 'configure')}
                >
                  あとで認証して設定画面へ
                </SettingsAction>
                <SettingsAction intent="destructive"
                  type="button"
                  className="btn btn-danger-outline btn-sm"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                >
                  削除
                </SettingsAction>
              </div>
            </div>
          )}

          {/* Step 3: Post-Connection Settings UI (clearly separated from Connect screen) */}
          {viewMode === 'configure' && selectedServer && (
            <div className="mcp-form">
              {/* Server status & enablement header */}
              <div className="mcp-config-header-card">
                <div className="mcp-config-header-main">
                  <div className="mcp-config-title-row">
                    <h4>{selectedServer.name}</h4>
                    <ServerConnectionBadges server={selectedServer} />
                  </div>
                </div>

                <div className="mcp-config-header-actions">
                  <ToggleSwitch
                    checked={enabled}
                    label={enabled ? '有効' : '無効'}
                    ariaLabel={`${selectedServer.name} の有効・無効を切り替え`}
                    onChange={(next) => void handleToggleEnabled(selectedServer, next)}
                  />
                </div>
              </div>

              <SettingsSegments className="segmented-tabs" role="group" aria-label="MCP の設定">
                <SettingsSegment type="button" active={connectionTab === 'tools'} aria-pressed={connectionTab === 'tools'}
                  className={connectionTab === 'tools' ? 'seg-btn active' : 'seg-btn'}
                  onClick={() => setConnectionTab('tools')}>ツール</SettingsSegment>
                <SettingsSegment type="button" active={connectionTab === 'connection'} aria-pressed={connectionTab === 'connection'}
                  className={connectionTab === 'connection' ? 'seg-btn active' : 'seg-btn'}
                  onClick={() => setConnectionTab('connection')}>接続・認証</SettingsSegment>
              </SettingsSegments>
              <div className="row-actions mcp-config-toolbar">
                <SettingsAction intent="secondary"
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busy}
                  onClick={() => void handleTestAndRefreshTools()}
                >
                  <RefreshIcon size={13} /> ツール一覧を更新
                </SettingsAction>
                {selectedServer.transport !== 'stdio' && selectedServer.authType === 'oauth' && (
                  <>
                    <SettingsAction intent="secondary"
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={busy}
                      onClick={() => populateServerState(selectedServer, 'auth')}
                    >
                      {selectedServer.oauth?.status === 'connected' ? '再認証' : '認証する'}
                    </SettingsAction>
                    {selectedServer.oauth?.status === 'connected' && (
                      <SettingsAction intent="destructive"
                        type="button"
                        className="btn btn-danger-outline btn-xs"
                        disabled={busy}
                        onClick={() => void handleDisconnectOAuth()}
                      >
                        認証解除
                      </SettingsAction>
                    )}
                  </>
                )}
                <SettingsAction intent="destructive"
                  type="button"
                  className="btn btn-danger-outline btn-xs mcp-delete-action"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                >
                  <TrashIcon size={13} /> 削除
                </SettingsAction>
              </div>

              {testResult && !testResult.ok && (
                <V87ChatKit.Notice className="error-box" role="alert">
                  <div>{testResult.message}</div>
                  {testResult.status === 'oauth_required' && selectedServer.authType !== 'oauth' && (
                    <SettingsAction intent="secondary"
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ marginTop: 8 }}
                      disabled={busy}
                      onClick={() => {
                        void (async () => {
                          setBusy(true);
                          try {
                            const updated = await api.updateMcpServer(selectedServer.id, { authType: 'oauth', expectedRevision: editorRevision });
                            await loadServers();
                            populateServerState(updated.server, 'auth');
                          } catch (err) {
                            setError(err instanceof ApiError ? err.message : '認証方法を変更できませんでした。');
                          } finally {
                            setBusy(false);
                          }
                        })();
                      }}
                    >
                      OAuth 認証に切り替える
                    </SettingsAction>
                  )}
                </V87ChatKit.Notice>
              )}

              {connectionTab === 'tools' ? (

              <section className="mcp-tools-panel" aria-label="ツール権限設定">
                <div className="mcp-tools-panel-head">
                  <div>
                    <h5>ツールと実行許可</h5>
                    <div className="muted-xs">
                      {mergedTools.length > 0
                        ? `有効 ${enabledToolsCount} / ${mergedTools.length} 件・常に許可 ${effectiveAlwaysCount} 件`
                        : ''}
                    </div>
                  </div>
                  {mergedTools.length > 0 && (
                    <div className="row-actions">
                      {enabledToolsCount < mergedTools.length && (
                        <SettingsAction intent="secondary"
                          type="button"
                          className="btn btn-secondary btn-xs"
                          disabled={toolSavingName !== null}
                          onClick={handleEnableAllTools}
                        >
                          すべて有効
                        </SettingsAction>
                      )}
                      {effectiveAlwaysCount > 0 && (
                        <SettingsAction intent="secondary"
                          type="button"
                          className="btn btn-secondary btn-xs"
                          disabled={toolSavingName !== null}
                          onClick={handleResetAllToAsk}
                        >
                          すべて確認に戻す
                        </SettingsAction>
                      )}
                    </div>
                  )}
                </div>

                {mergedTools.length === 0 ? (
                  <p className="muted-xs">{selectedServer.authType === 'oauth' && selectedServer.oauth?.status !== 'connected'
                    ? '認証が必要です' : 'ツールはありません'}</p>
                ) : (
                  <div className="mcp-tool-policy-list">
                    {mergedTools.map((tool) => {
                      const toolEnabled = isToolEnabled(tool.name);
                      const isAlways = toolEnabled && alwaysAllowTools.includes(tool.name);
                      const isSavingThis = busy || toolSavingName !== null;

                      return (
                        <div
                          key={tool.name}
                          className={`mcp-tool-policy-row ${toolEnabled ? '' : 'is-disabled'}`}
                        >
                          <div className="mcp-tool-policy-top">
                            <div className="mcp-tool-policy-left">
                              <ToggleSwitch
                                checked={toolEnabled}
                                disabled={isSavingThis}
                                label=""
                                ariaLabel={`${tool.name} を有効にする`}
                                onChange={(next) => handleToggleToolEnabled(tool.name, next)}
                              />
                              <div className="mcp-tool-policy-identity">
                                <code className="mcp-tool-policy-name" title={tool.description || undefined}>{tool.name}</code>
                              </div>
                            </div>

                            {toolEnabled ? (
                              <SettingsSegments
                                className="mcp-policy-segmented"
                                role="group"
                                aria-label={`${tool.name} の許可設定`}
                              >
                                <SettingsSegment
                                  type="button" active={!isAlways}
                                  className={`mcp-policy-btn ${!isAlways ? 'active' : ''}`}
                                  aria-pressed={!isAlways}
                                  disabled={isSavingThis}
                                  onClick={() => handleSetToolPolicy(tool.name, 'ask')}
                                >
                                  確認
                                </SettingsSegment>
                                <SettingsSegment
                                  type="button" active={isAlways}
                                  className={`mcp-policy-btn is-always ${isAlways ? 'active' : ''}`}
                                  aria-pressed={isAlways}
                                  disabled={isSavingThis}
                                  onClick={() => handleSetToolPolicy(tool.name, 'always')}
                                >
                                  常に許可
                                </SettingsSegment>
                              </SettingsSegments>
                            ) : (
                              <span className="mcp-tool-disabled-pill">無効</span>
                            )}
                          </div>

                        </div>
                      );
                    })}
                  </div>
                )}

                  <div className="mcp-tools-add-row" style={{ marginTop: 8 }}>
                    <V87ChatKit.Field
                      type="text"
                      value={toolInputDraft}
                      onChange={(e) => setToolInputDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddManualTools();
                        }
                      }}
                      placeholder="ツール名（カンマ区切りで複数可）"
                      aria-label="追加するツール名"
                    />
                    <SettingsAction intent="secondary"
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={!toolInputDraft.trim() || toolSavingName !== null}
                      onClick={handleAddManualTools}
                    >
                      追加
                    </SettingsAction>
                  </div>
              </section>
              ) : (
                <form onSubmit={handleSaveConnectionSettings} className="mcp-settings-edit-form">
                  {renderConnectionFields('mcp-edit', true)}
                  <div className="row-actions mcp-form-actions" style={{ marginTop: 6 }}>
                    <SettingsAction intent="primary" type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                      {busy ? '保存中...' : '共有接続を保存'}
                    </SettingsAction>
                  </div>
                </form>
              )}
            </div>
          )}
        </>
      )}
    />
  );
}
