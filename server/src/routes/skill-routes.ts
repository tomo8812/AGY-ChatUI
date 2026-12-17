import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AcpClientManager } from '../acp/client-manager.js';
import { PathContainmentError, sanitizeFileName } from '../files/workspace.js';
import { SkillService, SkillValidationError } from '../skills/skill-service.js';
import type { SkillOrigin, SkillScope } from '../types.js';
import { requireAuth, type RouteDeps } from './auth-routes.js';

export interface SkillRouteDeps extends RouteDeps {
  skillService: SkillService;
  acp: AcpClientManager;
}

const scopeSchema = z.literal('global');
const originSchema = z.enum(['builtin', 'custom']);

function parseOptionalOrigin(raw: unknown): SkillOrigin | undefined {
  const parsed = originSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

const createOrUpdateSkillSchema = z.object({
  scope: scopeSchema.optional(),
  origin: originSchema.optional(),
  ownerUserId: z.null().optional(),
  userId: z.null().optional(),
  projectId: z.null().optional(),
  chatId: z.null().optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  name: z.string().max(120).optional(),
  description: z.string().max(2000).optional(),
  instructions: z.string().max(120_000).optional(),
  rawSkillMd: z.string().max(150_000).optional(),
  disableModelInvocation: z.boolean().optional(),
  enabled: z.boolean().optional(),
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

function readExpectedRevision(req: FastifyRequest, bodyRevision?: string): string | undefined {
  const header = req.headers['x-agy-skill-revision'];
  if (header == null) return bodyRevision;
  if (typeof header !== 'string' || !/^[a-f0-9]{64}$/.test(header) || (bodyRevision && bodyRevision !== header)) {
    throw new SkillValidationError('INVALID_REVISION', 'スキルの版が正しくありません。');
  }
  return header;
}

function handleSkillError(reply: import('fastify').FastifyReply, err: unknown) {
  if (err instanceof SkillValidationError) {
    return reply.code(err.statusCode).send({ error: err.code, message: err.message });
  }
  if (err instanceof PathContainmentError) {
    return reply.code(err.statusCode).send({ error: 'FORBIDDEN', message: err.message });
  }
  return reply.code(400).send({
    error: 'SKILL_ERROR',
    message: err instanceof Error ? err.message : 'スキル操作に失敗しました。',
  });
}

export async function registerSkillRoutes(app: FastifyInstance, deps: SkillRouteDeps): Promise<void> {
  const { db, skillService, acp } = deps;

  function skillAccess(req: FastifyRequest, reply: FastifyReply, adminOnly = true) {
    const session = requireAuth(req, reply, db);
    if (!session) return null;
    if (adminOnly && session.user.role !== 'admin') {
      reply.code(403).send({ error: 'FORBIDDEN', message: '管理者のみ変更できます。' });
      return null;
    }
    const query = req.query as { projectId?: string; chatId?: string; scope?: string };
    if (query.projectId != null || query.chatId != null || (query.scope != null && query.scope !== 'global')) {
      reply.code(400).send({ error: 'INVALID_SCOPE' });
      return null;
    }
    reply.header('Cache-Control', 'private, no-store');
    // Previously "global" meant the current user's profile. A stale tab or
    // bundled beta must not reinterpret those write requests as shared.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-agy-skill-catalog'] !== 'shared-v1') {
      reply.code(409).send({
        error: 'SKILL_CATALOG_RELOAD_REQUIRED',
        message: '通常版を再読み込みし、設定のスキル画面から全体設定を変更してください。',
      });
      return null;
    }
    return session;
  }

  app.get('/api/skills', async (req, reply) => {
    const session = skillAccess(req, reply, false);
    if (!session) return;
    try {
      const list = skillService.listSkills(session.user.id);
      const commands = skillService.listAvailableSkillCommands(session.user.id, list.global);
      if (session.user.role === 'admin') return { ...list, commands };
      return {
        global: list.global.filter((skill) => skill.enabled).map((skill) => ({ ...skill, description: '' })),
        commands,
        templates: [],
      };
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });

  app.post('/api/skills', async (req, reply) => {
    const session = skillAccess(req, reply);
    if (!session) return;
    const parsed = createOrUpdateSkillSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.slug) {
      return reply.code(400).send({
        error: 'INVALID_INPUT',
        message: 'スキルID（スラッグ）と必須項目を入力してください。',
      });
    }
    const scope: SkillScope = parsed.data.scope ?? 'global';
    try {
      const { detail } = skillService.saveSkill(session.user.id, {
        scope,
        slug: parsed.data.slug,
        name: parsed.data.name,
        description: parsed.data.description,
        instructions: parsed.data.instructions,
        rawSkillMd: parsed.data.rawSkillMd,
        disableModelInvocation: parsed.data.disableModelInvocation,
        enabled: parsed.data.enabled,
        createOnly: true,
      });
      await acp.stopIdleWorkersForAllUsers();
      return reply.code(201).send({ skill: detail });
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });

  app.get('/api/skills/:scope/:slug', async (req, reply) => {
    const session = skillAccess(req, reply);
    if (!session) return;
    const { scope: rawScope, slug } = req.params as { scope: string; slug: string };
    const parsedScope = scopeSchema.safeParse(rawScope);
    if (!parsedScope.success) {
      return reply.code(400).send({ error: 'INVALID_SCOPE', message: '無効なスキルスコープです。' });
    }
    const query = (req.query ?? {}) as { origin?: string };
    try {
      const detail = skillService.getSkillDetail(session.user.id, {
        scope: parsedScope.data,
        slug,
        origin: parseOptionalOrigin(query.origin),
      });
      return { skill: detail };
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });

  app.put('/api/skills/:scope/:slug', async (req, reply) => {
    const session = skillAccess(req, reply);
    if (!session) return;
    const { scope: rawScope, slug } = req.params as { scope: string; slug: string };
    const parsedScope = scopeSchema.safeParse(rawScope);
    if (!parsedScope.success) {
      return reply.code(400).send({ error: 'INVALID_SCOPE', message: '無効なスキルスコープです。' });
    }
    const parsedBody = createOrUpdateSkillSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });
    }

    const query = (req.query ?? {}) as { origin?: string };
    const origin = parsedBody.data.origin ?? parseOptionalOrigin(query.origin);

    try {
      const expectedRevision = readExpectedRevision(req, parsedBody.data.expectedRevision);
      // Toggle-only shortcut when no content fields are passed
      if (
        parsedBody.data.enabled !== undefined &&
        parsedBody.data.rawSkillMd === undefined &&
        parsedBody.data.description === undefined &&
        parsedBody.data.instructions === undefined &&
        parsedBody.data.name === undefined &&
        parsedBody.data.disableModelInvocation === undefined
      ) {
        const { detail } = skillService.setSkillEnabled(session.user.id, {
          scope: parsedScope.data,
          slug,
          origin,
          enabled: parsedBody.data.enabled,
          expectedRevision,
        });
        await acp.stopIdleWorkersForAllUsers();
        return { skill: detail };
      }

      const { detail } = skillService.saveSkill(session.user.id, {
        scope: parsedScope.data,
        origin,
        slug,
        name: parsedBody.data.name,
        description: parsedBody.data.description,
        instructions: parsedBody.data.instructions,
        rawSkillMd: parsedBody.data.rawSkillMd,
        disableModelInvocation: parsedBody.data.disableModelInvocation,
        enabled: parsedBody.data.enabled,
        existingOnly: true,
        expectedRevision,
      });
      await acp.stopIdleWorkersForAllUsers();
      return { skill: detail };
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });

  app.delete('/api/skills/:scope/:slug', async (req, reply) => {
    const session = skillAccess(req, reply);
    if (!session) return;
    const { scope: rawScope, slug } = req.params as { scope: string; slug: string };
    const parsedScope = scopeSchema.safeParse(rawScope);
    if (!parsedScope.success) {
      return reply.code(400).send({ error: 'INVALID_SCOPE', message: '無効なスキルスコープです。' });
    }
    const query = (req.query ?? {}) as { origin?: string };
    try {
      skillService.deleteSkill(session.user.id, {
        scope: parsedScope.data,
        slug,
        expectedRevision: readExpectedRevision(req),
        origin: parseOptionalOrigin(query.origin),
      });
      await acp.stopIdleWorkersForAllUsers();
      return { ok: true };
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });

  app.post('/api/skills/:scope/:slug/files', async (req, reply) => {
    const session = skillAccess(req, reply);
    if (!session) return;
    const { scope: rawScope, slug } = req.params as { scope: string; slug: string };
    const parsedScope = scopeSchema.safeParse(rawScope);
    if (!parsedScope.success) {
      return reply.code(400).send({ error: 'INVALID_SCOPE', message: '無効なスキルスコープです。' });
    }
    const query = (req.query ?? {}) as { folder?: string; origin?: string };
    const allowedFolders = new Set(['scripts', 'references', 'examples', 'resources', 'assets']);
    const folderPrefix = query.folder && allowedFolders.has(query.folder) ? query.folder : '';

    try {
      let expectedRevision = readExpectedRevision(req);
      const contentType = String(req.headers['content-type'] || '');
      if (contentType.includes('application/json')) {
        const jsonSchema = z.object({
          relPath: z.string().trim().min(1).max(200),
          content: z.string().max(500_000),
          origin: originSchema.optional(),
          ownerUserId: z.null().optional(),
          userId: z.null().optional(),
          projectId: z.null().optional(),
          chatId: z.null().optional(),
          scope: scopeSchema.optional(),
        });
        const parsed = jsonSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: 'INVALID_INPUT', message: 'ファイルパスと内容を指定してください。' });
        }
        const { detail } = skillService.upsertResourceFile(session.user.id, {
          scope: parsedScope.data,
          slug,
          origin: parsed.data.origin ?? parseOptionalOrigin(query.origin),
          relPath: parsed.data.relPath,
          expectedRevision,
          content: Buffer.from(parsed.data.content, 'utf8'),
        });
        await acp.stopIdleWorkersForAllUsers();
        return reply.code(201).send({ skill: detail });
      }

      let lastDetail = null;
      let count = 0;
      const origin = parseOptionalOrigin(query.origin);
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue;
        const safeName = sanitizeFileName(part.filename || 'resource.txt');
        const relPath = folderPrefix ? `${folderPrefix}/${safeName}` : `resources/${safeName}`;
        const buf = await part.toBuffer();
        const res = skillService.upsertResourceFile(session.user.id, {
          scope: parsedScope.data,
          slug,
          origin,
          relPath,
          expectedRevision,
          content: buf,
        });
        lastDetail = res.detail;
        if (expectedRevision) expectedRevision = lastDetail.revision;
        count += 1;
      }

      if (count === 0 || !lastDetail) {
        return reply.code(400).send({ error: 'NO_FILES', message: 'アップロードされたファイルがありません。' });
      }
      await acp.stopIdleWorkersForAllUsers();
      return reply.code(201).send({ skill: lastDetail });
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });

  app.get('/api/skills/:scope/:slug/files', async (req, reply) => {
    const session = skillAccess(req, reply);
    if (!session) return;
    const { scope: rawScope, slug } = req.params as { scope: string; slug: string };
    const parsedScope = scopeSchema.safeParse(rawScope);
    if (!parsedScope.success) {
      return reply.code(400).send({ error: 'INVALID_SCOPE' });
    }
    const query = (req.query ?? {}) as { path?: string; origin?: string };
    if (!query.path) {
      return reply.code(400).send({ error: 'PATH_REQUIRED', message: 'path クエリが必要です。' });
    }
    try {
      const { absPath, relPath } = skillService.readResourceFile(session.user.id, {
        scope: parsedScope.data,
        slug,
        origin: parseOptionalOrigin(query.origin),
        relPath: query.path,
      });
      const fs = await import('node:fs');
      const content = fs.readFileSync(absPath, 'utf8');
      return { relPath, content };
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });

  app.delete('/api/skills/:scope/:slug/files', async (req, reply) => {
    const session = skillAccess(req, reply);
    if (!session) return;
    const { scope: rawScope, slug } = req.params as { scope: string; slug: string };
    const parsedScope = scopeSchema.safeParse(rawScope);
    if (!parsedScope.success) {
      return reply.code(400).send({ error: 'INVALID_SCOPE' });
    }
    const query = (req.query ?? {}) as { path?: string; origin?: string };
    if (!query.path) {
      return reply.code(400).send({ error: 'PATH_REQUIRED', message: 'path クエリが必要です。' });
    }
    try {
      const { detail } = skillService.deleteResourceFile(session.user.id, {
        scope: parsedScope.data,
        slug,
        origin: parseOptionalOrigin(query.origin),
        relPath: query.path,
        expectedRevision: readExpectedRevision(req),
      });
      await acp.stopIdleWorkersForAllUsers();
      return { skill: detail };
    } catch (err) {
      return handleSkillError(reply, err);
    }
  });
}
