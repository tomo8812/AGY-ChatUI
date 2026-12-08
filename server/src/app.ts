import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { AcpClientManager } from './acp/client-manager.js';
import { ensureAgyProfileSettings } from './acp/profile-settings.js';
import { QuotaService } from './acp/quota-service.js';
import { ExecutionScheduler } from './acp/scheduler.js';
import { ArtifactService } from './artifacts/artifact-service.js';
import { AgyAuthManager } from './auth/agy-auth.js';
import { authenticateRequest, setPreviewSessionResolver, type AuthenticatedSession } from './auth/session.js';
import { loadConfig, type AppConfig } from './config.js';
import { AppDatabase } from './db/database.js';
import { EditRequestService } from './edit-requests/edit-request-service.js';
import { discardProvisionalUserDirs, ensureUserDirs } from './files/workspace.js';
import { McpService } from './mcp/mcp-service.js';
import { BuiltinArtifactMcpServer } from './mcp/builtin-artifact-mcp.js';
import { PushNotificationService } from './notifications/web-push.js';
import { syncBuiltinUiRulesToProfile } from './rich/builtin-ui-rules.js';
import { registerAuthRoutes, requireAuth } from './routes/auth-routes.js';
import { registerChatRoutes } from './routes/chat-routes.js';
import { registerEditRequestRoutes } from './routes/edit-request-routes.js';
import { registerFileRoutes } from './routes/file-routes.js';
import { registerMcpRoutes } from './routes/mcp-routes.js';
import { registerNotificationRoutes } from './routes/notification-routes.js';
import { registerProjectRoutes } from './routes/project-routes.js';
import { registerQuotaRoutes } from './routes/quota-routes.js';
import { registerSkillRoutes } from './routes/skill-routes.js';
import { SkillService } from './skills/skill-service.js';
import { SyncHub } from './sync/hub.js';
import { loadAppBuildInfo, type AppBuildInfo } from './version.js';

export interface AppContext {
  app: FastifyInstance;
  config: AppConfig;
  buildInfo: AppBuildInfo;
  db: AppDatabase;
  hub: SyncHub;
  artifactService: ArtifactService;
  editRequestService: EditRequestService;
  acp: AcpClientManager;
  agyAuth: AgyAuthManager;
  scheduler: ExecutionScheduler;
  quotaService: QuotaService;
  pushService: PushNotificationService;
  skillService: SkillService;
  mcpService: McpService;
  shutdown: () => Promise<void>;
}

export interface PreviewMount {
  app: FastifyInstance;
  authorize: (req: FastifyRequest) => AuthenticatedSession | null;
}

const previewUnavailableRoutes = new Set([
  '/api/auth/register', '/api/auth/login', '/api/auth/logout', '/api/auth/logout-all',
]);

export async function createApp(
  configOverrides: Partial<AppConfig> = {},
  preview?: PreviewMount,
): Promise<AppContext> {
  const config = loadConfig(configOverrides);
  for (const dir of [
    config.dataRoot,
    config.profilesRoot,
    config.workspacesRoot,
    config.projectsRoot,
    config.uploadsRoot,
    config.artifactsCacheRoot,
    config.artifactHistoryRoot,
  ]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const buildInfo = loadAppBuildInfo(config.webDistDir, configOverrides.appVersion, Boolean(preview));
  config.appVersion = buildInfo.version;
  const buildId = buildInfo.buildId;
  const db = new AppDatabase(config.dbPath);
  db.recoverInterruptedRuns();

  const hub = new SyncHub(db, buildId, buildInfo.version);
  const artifactService = new ArtifactService(config, db, hub);
  await artifactService.recoverOnStartup();
  const editRequestService = new EditRequestService(db, hub, artifactService);

  const pushService = new PushNotificationService(config, db, hub);
  const quotaService = new QuotaService(config, db, hub);
  const skillService = new SkillService(config, db, hub);
  const builtinMcp = new BuiltinArtifactMcpServer(db, artifactService, editRequestService);
  const mcpService = new McpService(config, db, hub, builtinMcp);
  const acp = new AcpClientManager(config, db, hub, artifactService, skillService, pushService, mcpService);
  await acp.recoverPendingWorkspaceHandoffs();
  const agyAuth = new AgyAuthManager(config, db, hub, acp);
  const scheduler = new ExecutionScheduler(config, db, hub, acp, pushService, quotaService);

  const app = preview?.app ?? Fastify({
    trustProxy: config.trustProxy,
    bodyLimit: 10 * 1024 * 1024,
    logger: config.nodeEnv === 'test' ? false : { level: 'info' },
    forceCloseConnections: config.nodeEnv === 'test' ? true : 'idle',
  });

  for (const profileDir of db.listAgyProfileDirs()) {
    try {
      ensureAgyProfileSettings(profileDir);
      mcpService.syncAllSharedMcpPermissionsToProfile(profileDir);
    } catch (err) {
      app.log.error({ err, profileDir }, 'Failed to initialize Antigravity profile settings');
    }
    try {
      syncBuiltinUiRulesToProfile(profileDir);
    } catch (err) {
      app.log.error({ err, profileDir }, 'Failed to sync built-in UI rules to profile');
    }
    try {
      const migration = skillService.syncBuiltinSkillsToProfile(profileDir);
      if (migration.preservedCustom.length > 0) {
        app.log.warn(
          { profileDir, preservedCustom: migration.preservedCustom },
          'Preserved modified legacy built-in skills as custom skills with backups'
        );
      }
    } catch (err) {
      app.log.error({ err, profileDir }, 'Failed to sync built-in skills to profile');
    }
  }

  if (preview) {
    const authorize = (req: FastifyRequest) => {
      const session = preview.authorize(req);
      if (!session || session.user.role !== 'admin' || session.expiresAt <= Date.now()) return null;
      return session;
    };
    setPreviewSessionResolver(db, authorize);
    const provision = (session: AuthenticatedSession) => {
      const id = session.user.id;
      // The stable process generates UUID account IDs, never filesystem paths.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        throw new Error('Invalid stable beta user identity.');
      }
      if (db.findUserById(id)) return;
      const roots = {
        profilesRoot: config.profilesRoot,
        workspacesRoot: config.workspacesRoot,
        projectsRoot: config.projectsRoot,
        userId: id,
      };
      try {
        const { profileDir } = ensureUserDirs(roots);
        ensureAgyProfileSettings(profileDir);
        skillService.syncBuiltinSkillsToProfile(profileDir);
        mcpService.syncAllSharedMcpPermissionsToProfile(profileDir);
        db.createUser({
          id, username: `stable-${id}`, displayName: session.user.displayName,
          passwordHash: 'unavailable:paired-beta', role: 'admin', profileDir,
        });
      } catch (error) {
        if (!db.findUserById(id)) discardProvisionalUserDirs(roots, err => app.log.error(err));
        throw error;
      }
    };
    app.addHook('onRequest', async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      if (req.headers.origin !== undefined) {
        const origin = config.publicOrigin ?? `${req.protocol}://${req.host}`;
        if (req.headers.origin !== origin) return reply.code(403).send({ error: 'BETA_ORIGIN_FORBIDDEN' });
      }
      const session = authorize(req);
      if (!session) return reply.code(403).send({ error: 'BETA_ADMIN_REQUIRED', message: 'ベータ版は管理者限定です。' });
      const route = req.routeOptions.url?.slice('/beta'.length);
      if (route && (previewUnavailableRoutes.has(route) || route.startsWith('/api/notifications/'))) {
        return reply.code(403).send({ error: 'BETA_ROUTE_DISABLED' });
      }
      provision(session);
    });
    app.addHook('onSend', async (_req, reply, payload) => {
      // The final header also covers components that normally use long-lived private caches.
      reply.header('Cache-Control', 'private, no-store');
      for (const key of ['location', 'content-location']) {
        const value = reply.getHeader(key);
        if (typeof value === 'string' && value.startsWith('/api/')) reply.header(key, `/beta${value}`);
      }
      return payload;
    });
  } else {
    await app.register(cookie);
    await app.register(multipart, {
      limits: {
        fileSize: config.maxUploadBytes,
        files: 20,
      },
    });
    await app.register(websocket);
  }

  if (config.adminBeta && !preview) {
    const origin = config.publicOrigin;
    app.addHook('onRequest', async (req, reply) => {
      if (origin && (
        req.headers.host !== new URL(origin).host ||
        (req.headers.origin !== undefined && req.headers.origin !== origin)
      )) {
        return reply.code(403).send({ error: 'BETA_ORIGIN_FORBIDDEN' });
      }
    });
    app.addHook('preHandler', async (req, reply) => {
      const route = req.routeOptions.url;
      if (!route?.startsWith('/api/')) return;
      if ((req.method === 'GET' || req.method === 'HEAD') &&
          (route === '/api/health' || route === '/api/auth/bootstrap')) return;
      if (req.method === 'POST' &&
          (route === '/api/auth/login' || route === '/api/auth/register')) return;
      const session = authenticateRequest(req, db);
      if (!session) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: 'ベータ版へのログインが必要です。' });
      if (session.user.role !== 'admin') {
        return reply.code(403).send({ error: 'BETA_ADMIN_REQUIRED', message: 'ベータ版は管理者限定です。' });
      }
    });
  }

  app.get('/api/health', async () => {
    return {
      ok: true,
      agyMode: config.agyMode,
      version: buildInfo.version,
      tag: buildInfo.tag,
      shortSha: buildInfo.shortSha,
      builtAt: buildInfo.builtAt,
      buildId,
      uptimeSec: Math.floor(process.uptime()),
    };
  });

  // Single-transaction full resync snapshot endpoint (`ARCH-09`)
  app.get('/api/sync/snapshot', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.query as { chatId?: string };
    const snapshot = db.getSyncSnapshot(session.user.id, chatId);
    return {
      ...snapshot,
      loginFlow: agyAuth.getFlowState(session.user.id),
      quota: quotaService.getCachedOrUnavailable(session.user.id),
      sessionOptions: snapshot.activeChatDetail
        ? acp.peekSessionOptions(session.user.id, snapshot.activeChatDetail.chat.id)
        : null,
    };
  });

  const sharedRouteDeps = {
    config,
    db,
    hub,
    agyAuth,
    artifactService,
    editRequestService,
  };

  await registerAuthRoutes(app, { ...sharedRouteDeps, skillService, mcpService, buildId, buildInfo });
  await registerProjectRoutes(app, { ...sharedRouteDeps, acp });
  await registerChatRoutes(app, { ...sharedRouteDeps, acp, scheduler, skillService });
  await registerFileRoutes(app, sharedRouteDeps);
  await registerEditRequestRoutes(app, { ...sharedRouteDeps, editRequestService, scheduler });
  await registerQuotaRoutes(app, { ...sharedRouteDeps, quotaService });
  await registerNotificationRoutes(app, { ...sharedRouteDeps, pushService });
  await registerSkillRoutes(app, { ...sharedRouteDeps, skillService, acp });
  await registerMcpRoutes(app, { ...sharedRouteDeps, mcpService, acp });

  app.get('/api/ws', { websocket: true }, (socket, req) => {
    const session = authenticateRequest(req, db);
    if (!session) {
      socket.close(4401, 'unauthenticated');
      return;
    }

    const isAuthorized = preview ? () => {
      try {
        const live = authenticateRequest(req, db);
        return live?.user.id === session.user.id && live?.sessionIdHash === session.sessionIdHash;
      } catch {
        return false;
      }
    } : undefined;
    const guard = () => {
      if (!isAuthorized || isAuthorized()) return true;
      socket.close(4403, 'beta_session_revoked');
      return false;
    };

    const query = req.query as { sinceSeq?: string; sinceUserSeq?: string; clientId?: string };
    const sinceSeq = query.sinceSeq ? Number.parseInt(query.sinceSeq, 10) : 0;
    const sinceUserSeq =
      query.sinceUserSeq !== undefined ? Number.parseInt(query.sinceUserSeq, 10) : undefined;
    const clientId = (query.clientId || crypto.randomUUID()).slice(0, 128);

    const unregister = hub.registerConnection({
      userId: session.user.id,
      sessionIdHash: session.sessionIdHash,
      clientId,
      ws: socket,
      isAuthorized,
      sinceSeq: Number.isFinite(sinceSeq) && sinceSeq > 0 ? sinceSeq : 0,
      sinceUserSeq:
        sinceUserSeq !== undefined && Number.isFinite(sinceUserSeq) && sinceUserSeq >= 0
          ? sinceUserSeq
          : undefined,
    });

    const pingInterval = setInterval(() => {
      if (socket.readyState === 1) {
        socket.ping();
      }
    }, 25_000);
    pingInterval.unref();
    const recheck = preview ? setInterval(guard, 1_000) : undefined;
    recheck?.unref();

    socket.on('message', (raw) => {
      if (!guard()) return;
      try {
        const msg = JSON.parse(String(raw)) as {
          kind?: string;
          sinceSeq?: number;
          visible?: unknown;
          pushEndpoint?: unknown;
        };
        if (msg.kind === 'ping') {
          hub.touchVisibleHeartbeat(
            session.user.id,
            socket,
            typeof msg.visible === 'boolean' ? msg.visible : undefined
          );
          socket.send(
            JSON.stringify({
              kind: 'pong',
              ts: Date.now(),
              latestUserSeq: hub.getLatestUserSyncSeq(session.user.id),
            })
          );
        } else if (msg.kind === 'presence') {
          const visible = typeof msg.visible === 'boolean' ? msg.visible : false;
          const pushEndpoint =
            typeof msg.pushEndpoint === 'string' &&
            msg.pushEndpoint.trim().length > 0 &&
            msg.pushEndpoint.length <= 2048
              ? msg.pushEndpoint.trim()
              : msg.pushEndpoint === null
                ? null
                : undefined;
          hub.updatePresence({
            userId: session.user.id,
            ws: socket,
            visible,
            pushEndpoint,
          });
        }
      } catch {
        // ignore invalid messages
      }
    });

    socket.on('close', () => {
      clearInterval(pingInterval);
      if (recheck) clearInterval(recheck);
      unregister();
    });

    socket.on('error', () => {
      clearInterval(pingInterval);
      if (recheck) clearInterval(recheck);
      unregister();
    });
  });

  // Serve built frontend bundle when present
  if (fs.existsSync(config.webDistDir)) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/',
      wildcard: false,
      ...(preview ? { decorateReply: false, cacheControl: false } : {}),
      setHeaders: (reply, filePath) => {
        if (
          filePath.endsWith('index.html') ||
          filePath.endsWith('sw.js') ||
          filePath.endsWith('.webmanifest')
        ) {
          reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });

    app.setNotFoundHandler((req, reply) => {
      const routePath = req.url.split('?')[0].slice(preview ? '/beta'.length : 0);
      if (routePath.startsWith('/api/')) {
        return reply.code(404).send({ error: 'NOT_FOUND', message: 'APIルートが見つかりません。' });
      }
      // A tab opened on the previous release can still request an old chunk.
      // Missing assets are not SPA routes; never return index.html as JavaScript.
      if (routePath.startsWith('/assets/') || routePath === '/sw.js' ||
          routePath === '/manifest.webmanifest' || routePath === '/icon.svg') {
        return reply.code(404).header('Cache-Control', 'no-store').send({ error: 'ASSET_NOT_FOUND' });
      }
      const indexFile = path.join(config.webDistDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        return reply
          .header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
          .type('text/html; charset=utf-8')
          .send(fs.readFileSync(indexFile, 'utf8'));
      }
      return reply.code(404).send({ error: 'NOT_FOUND' });
    });
  } else {
    app.setNotFoundHandler((req, reply) => {
      return reply.code(404).send({ error: 'NOT_FOUND' });
    });
  }

  const stopServices = async () => {
    scheduler.stopScheduling();
    await quotaService.shutdown();
    await agyAuth.shutdown();
    await acp.shutdown();
    await mcpService.shutdown();
  };
  if (preview) {
    app.addHook('preClose', stopServices);
    app.addHook('onClose', async () => db.close());
  }
  const shutdown = async () => {
    if (preview) return; // The owning stable listener closes mounted services.
    await stopServices();
    await app.close();
    db.close();
  };

  return {
    app,
    config,
    buildInfo,
    db,
    hub,
    artifactService,
    editRequestService,
    acp,
    agyAuth,
    scheduler,
    quotaService,
    pushService,
    skillService,
    mcpService,
    shutdown,
  };
}
