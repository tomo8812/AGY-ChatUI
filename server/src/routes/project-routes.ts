import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { projectGlyphs, projectTones } from '../../../shared/project-appearance.js';
import { ArtifactError, isArtifactError } from '../artifacts/errors.js';
import { sanitizeFileName } from '../files/workspace.js';
import type { AcpClientManager } from '../acp/client-manager.js';
import { buildLiveSessionAuthVerifier, requireAuth, type RouteDeps } from './auth-routes.js';
import { servePinnedRevisionContent } from './file-routes.js';

export interface ProjectRouteDeps extends RouteDeps {
  acp?: AcpClientManager;
}

const appearanceSchema = z.object({
  glyph: z.enum(projectGlyphs),
  tone: z.enum(projectTones),
}).strict().nullable().optional();

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).optional(),
  instructions: z.string().max(16000).optional(),
  appearance: appearanceSchema,
});

const patchProjectSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  instructions: z.string().max(16000).optional(),
  appearance: appearanceSchema,
});

export async function registerProjectRoutes(app: FastifyInstance, deps: ProjectRouteDeps): Promise<void> {
  const { config, db, hub, acp, artifactService } = deps;

  app.get('/api/projects', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const projects = db.listProjects(session.user.id).map((p) => ({
      ...p,
      files: db.listProjectFiles(session.user.id, p.id),
    }));
    return { projects };
  });

  app.post('/api/projects', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const parsed = createProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: 'プロジェクト名を確認してください。' });
    }
    const id = crypto.randomUUID();
    const storageDir = path.join(config.projectsRoot, session.user.id, id, 'files');
    fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });

    const project = db.createProject({
      id,
      userId: session.user.id,
      name: parsed.data.name,
      description: parsed.data.description ?? '',
      instructions: parsed.data.instructions ?? '',
      appearance: parsed.data.appearance,
      storageDir,
    });
    const full = { ...project, files: [] };
    hub.emitDurable({
      userId: session.user.id,
      type: 'project.created',
      projectId: project.id,
      payload: { project: full },
    });
    return reply.code(201).send({ project: full });
  });

  app.get('/api/projects/:projectId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId } = req.params as { projectId: string };
    const project = db.getProject(session.user.id, projectId);
    if (!project) return reply.code(404).send({ error: 'NOT_FOUND', message: 'プロジェクトが見つかりません。' });
    return {
      project: {
        ...project,
        files: db.listProjectFiles(session.user.id, project.id),
      },
    };
  });

  app.patch('/api/projects/:projectId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId } = req.params as { projectId: string };
    const parsed = patchProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });
    }
    const existing = db.getProject(session.user.id, projectId);
    if (!existing) return reply.code(404).send({ error: 'NOT_FOUND', message: 'プロジェクトが見つかりません。' });

    const instructionsChanged =
      parsed.data.instructions !== undefined && parsed.data.instructions !== existing.instructions;

    const updated = db.updateProject(session.user.id, projectId, {
      ...parsed.data,
      bumpContextVersion: instructionsChanged,
    })!;

    const full = { ...updated, files: db.listProjectFiles(session.user.id, projectId) };
    hub.emitDurable({
      userId: session.user.id,
      type: 'project.updated',
      projectId,
      payload: { project: full },
    });
    return { project: full };
  });

  app.delete('/api/projects/:projectId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId } = req.params as { projectId: string };
    const assertAuthorized = buildLiveSessionAuthVerifier(req, db, session.user.id);
    const assertCanDelete = () => {
      assertAuthorized();
      if (db.listChats(session.user.id, { projectId }).some((chat) =>
        db.isProjectContextPending(session.user.id, chat.id))) {
        throw new ArtifactError(
          'PROJECT_CONTEXT_REFRESH_REQUIRED',
          '更新が途中で止まったチャットがあります。「このチャットを最新化」で復旧してからプロジェクトを削除してください。',
          409,
        );
      }
    };
    try {
      const { affectedChatIds } = await artifactService.deleteProject({
        userId: session.user.id,
        projectId,
        assertAuthorized: assertCanDelete,
      });
      if (affectedChatIds.length > 0) {
        await acp?.stopIdleWorkersForChats(session.user.id, affectedChatIds);
      }
      return { ok: true };
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }
  });

  app.post('/api/projects/:projectId/files', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId } = req.params as { projectId: string };
    const project = db.getProject(session.user.id, projectId);
    if (!project) return reply.code(404).send({ error: 'NOT_FOUND', message: 'プロジェクトが見つかりません。' });
    const assertAuthorized = buildLiveSessionAuthVerifier(req, db, session.user.id);

    const uploaded: unknown[] = [];
    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue;
        const filename = sanitizeFileName(part.filename || 'file.bin');
        const buf = await part.toBuffer();
        const { file } = await artifactService.uploadProjectFile({
          userId: session.user.id,
          projectId: project.id,
          filename,
          mimeType: part.mimetype,
          buffer: buf,
          assertAuthorized,
        });
        uploaded.push(file);
      }
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }

    if (uploaded.length === 0) {
      return reply.code(400).send({ error: 'NO_FILES', message: 'アップロードされたファイルがありません。' });
    }

    const latestProject = db.getProject(session.user.id, projectId)!;
    const full = { ...latestProject, files: db.listProjectFiles(session.user.id, projectId) };
    return reply.code(201).send({ project: full, uploaded });
  });

  app.patch('/api/projects/:projectId/files/:fileId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId, fileId } = req.params as { projectId: string; fileId: string };
    const parsed = z
      .object({
        relPath: z.string().min(1).max(500).optional(),
        filename: z.string().min(1).max(255).optional(),
        expectedRevision: z.number().int().positive().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      })
      .refine((v) => v.relPath !== undefined || v.filename !== undefined, {
        message: 'relPath または filename の指定が必要です。',
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });
    }
    try {
      const result = await artifactService.renameProjectFile({
        userId: session.user.id,
        projectId,
        fileId,
        newRelPath: parsed.data.relPath,
        newFilename: parsed.data.filename,
        expectedRevision: parsed.data.expectedRevision,
        idempotencyKey: parsed.data.idempotencyKey,
        actorKind: 'user',
        actorId: session.user.id,
        assertAuthorized: buildLiveSessionAuthVerifier(req, db, session.user.id),
      });
      return result;
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }
  });

  app.delete('/api/projects/:projectId/files/:fileId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId, fileId } = req.params as { projectId: string; fileId: string };
    try {
      const { project: full } = await artifactService.deleteProjectFile({
        userId: session.user.id,
        projectId,
        fileId,
        assertAuthorized: buildLiveSessionAuthVerifier(req, db, session.user.id),
      });
      return { project: full };
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/projects/:projectId/files/:fileId/working-copy', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId, fileId } = req.params as { projectId: string; fileId: string };
    const parsed = z.object({ chatId: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_INPUT' });

    const pf = db.getProjectFileById(session.user.id, projectId, fileId);
    const directArt = !pf ? db.getArtifact(session.user.id, fileId) : null;
    const projArtId =
      pf?.artifactId ??
      (directArt && directArt.scopeKind === 'project' && directArt.projectId === projectId ? directArt.id : null) ??
      db.findProjectArtifactByRelPath(session.user.id, projectId, pf?.relPath ?? '')?.id;
    if (!projArtId) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'プロジェクト原本ファイルが見つかりません。' });
    }

    try {
      const result = await artifactService.createProjectWorkingCopyInChat({
        userId: session.user.id,
        projectId,
        projectArtifactId: projArtId,
        chatId: parsed.data.chatId,
        assertAuthorized: buildLiveSessionAuthVerifier(req, db, session.user.id),
      });
      return reply.code(201).send(result);
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }
  });

  app.get('/api/projects/:projectId/files/:fileId/content', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { projectId, fileId } = req.params as { projectId: string; fileId: string };
    const project = db.getProject(session.user.id, projectId);
    if (!project) return reply.code(404).send({ error: 'NOT_FOUND' });

    const file = db.getProjectFileById(session.user.id, projectId, fileId);
    if (!file) return reply.code(404).send({ error: 'NOT_FOUND' });

    const projArtId = file.artifactId ?? db.findProjectArtifactByRelPath(session.user.id, projectId, file.relPath)?.id;
    if (!projArtId) {
      return reply.code(404).send({ error: 'NOT_FOUND' });
    }

    try {
      const latest = await artifactService.syncExternalIfChangedForLegacyRead({
        userId: session.user.id,
        artifactId: projArtId,
      });
      return await servePinnedRevisionContent({
        artifactService,
        req,
        reply,
        userId: session.user.id,
        artifactId: projArtId,
        revNum: latest.revision,
        query: { download: '1' },
        immutableByPath: false,
        legacyUnpinned: true,
      });
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }
  });
}
