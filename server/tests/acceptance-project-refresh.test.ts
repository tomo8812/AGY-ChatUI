import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

type Chat = { id: string; workspaceDir: string; projectContextVersion: number; acpSessionId: string };
type Run = { id: string; status: string };

for (const phase of ['queued', 'detached child'] as const) {
  it(`[W04] project refresh preserves a ${phase} native job and succeeds after it settles`, async () => {
    const app = await createTestServer({ installDocRuntime: 'off', maxConcurrentAcp: 1, maxAcpPerUser: 1 });
    const { client, userId } = await registerAndSeedAgy(app, 'project_refresh', 'user:project-refresh');
    try {
      await client.connectWs();
      const { data: { project } } = await client.request<{ project: { id: string } }>(
        'POST', '/api/projects', { name: 'Project refresh fence' },
      );
      const { data: { chat } } = await client.request<{ chat: Chat }>('POST', '/api/chats', { projectId: project.id });
      const chatUrl = '/api/chats/' + chat.id;
      const runEvent = (type: string, runId: string) => client.waitForFrame(
        frame => frame.event?.type === type && frame.event?.runId === runId,
      );

      let holdingRun: Run | undefined;
      let holdingUrl: string | undefined;
      if (phase === 'queued') {
        const { data: { chat: other } } = await client.request<{ chat: Chat }>('POST', '/api/chats', {});
        holdingUrl = '/api/chats/' + other.id;
        const held = await client.request<{ run: Run }>('POST', holdingUrl + '/messages', { text: 'Hold capacity [PERMISSION]' });
        expect(held.status).toBe(202);
        holdingRun = held.data.run;
        await runEvent('permission.requested', holdingRun.id);
      }

      const sent = await client.request<{ run: Run }>('POST', chatUrl + '/messages', {
        text: phase === 'queued' ? 'Do not discard my queued message' : 'Detached child [MULTI_TURN_BG] [GATED_CHILD]',
      });
      expect(sent.status).toBe(202);
      const runId = sent.data.run.id;
      if (phase === 'queued') {
        expect(sent.data.run.status).toBe('queued');
      } else {
        await runEvent('run.finished', runId);
        expect(app.ctx.db.getActiveRunForChat(userId, chat.id)).toBeNull();
        expect(app.ctx.acp.hasChatWorkerActivity(userId, chat.id)).toBe(true);
      }

      const patched = await client.request('PATCH', '/api/projects/' + project.id, { instructions: 'New project instructions' });
      expect(patched.status).toBe(200);
      const before = app.ctx.db.getChat(userId, chat.id)!;
      const rejected = await client.request('POST', chatUrl + '/sync-project', {});
      expect(rejected.status).toBe(409);
      expect(rejected.data).toMatchObject({ error: 'PROJECT_CONTEXT_REFRESH_BUSY' });
      expect(app.ctx.db.getChat(userId, chat.id)).toMatchObject({
        projectContextVersion: before.projectContextVersion, acpSessionId: before.acpSessionId,
      });

      if (holdingRun) {
        const cancel = await client.request('POST', holdingUrl + '/runs/' + holdingRun.id + '/cancel', {});
        expect(cancel.status).toBe(200);
        await runEvent('run.finished', runId);
      } else {
        await writeFile(path.join(chat.workspaceDir, '.acceptance-child-release'), '');
        await expect.poll(() => app.ctx.db.listMessages(userId, chat.id).some(message =>
          message.toolCalls.some(tool => tool.subagentContentText?.includes('ターンA子の遅延出力')),
        )).toBe(true);
      }
      await expect.poll(() => app.ctx.acp.hasChatWorkerActivity(userId, chat.id)).toBe(false);
      const refreshed = await client.request<{ chat: Chat }>('POST', chatUrl + '/sync-project', {});
      expect(refreshed.status).toBe(200);
      expect(refreshed.data.chat.projectContextVersion).toBeGreaterThan(before.projectContextVersion);
      expect(app.ctx.db.getRun(userId, runId)?.status).toBe('completed');
    } finally {
      client.closeWs();
      await app.cleanup();
    }
  });
}

it('[W04] a second tab cannot reopen the old ACP session during an in-flight project refresh', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  const { client, userId } = await registerAndSeedAgy(app, 'project_refresh_race');
  const second = new TestApiClient(app.baseUrl);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = app.ctx.artifactService.syncProjectFilesToChat.bind(app.ctx.artifactService);
  let refresh: Promise<unknown> | undefined;
  try {
    await client.connectWs();
    expect((await second.request('POST', '/api/auth/login', {
      username: 'project_refresh_race', password: 'password123',
    })).status).toBe(200);
    const project = (await client.request<{ project: { id: string } }>(
      'POST', '/api/projects', { name: 'Concurrent refresh', instructions: 'Old instructions' },
    )).data.project;
    const chat = (await client.request<{ chat: Chat }>('POST', '/api/chats', { projectId: project.id })).data.chat;
    const url = '/api/chats/' + chat.id;
    expect(chat.acpSessionId).toBeTruthy();
    expect((await client.request('PATCH', '/api/projects/' + project.id, { instructions: 'Updated instructions' })).status).toBe(200);
    const gate = vi.spyOn(app.ctx.artifactService, 'syncProjectFilesToChat').mockImplementationOnce(async (params) => {
      entered.resolve();
      await release.promise;
      return original(params);
    });
    const pendingRefresh = client.request<{ chat: Chat }>('POST', url + '/sync-project', {});
    refresh = pendingRefresh;
    await entered.promise;
    expect(app.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(chat.acpSessionId);
    const sentWhileRefreshing = await second.request('POST', url + '/messages', {
      text: 'Send during copy',
    });
    expect(sentWhileRefreshing).toMatchObject({ status: 409, data: { error: 'PROJECT_CONTEXT_REFRESH_BUSY' } });
    expect(app.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(chat.acpSessionId);
    expect(app.ctx.db.listMessages(userId, chat.id)).toHaveLength(0);
    release.resolve();
    const refreshed = await pendingRefresh;
    expect(refreshed.status).toBe(200);
    expect(refreshed.data.chat.acpSessionId).toBeTruthy();
    expect(refreshed.data.chat.acpSessionId).not.toBe(chat.acpSessionId);
    expect(refreshed.data.chat.projectContextVersion).toBeGreaterThan(chat.projectContextVersion);
    gate.mockRestore();

    const sentAfter = await second.request<{ run: Run }>('POST', url + '/messages', {
      text: 'Send with the refreshed session',
    });
    expect(sentAfter.status).toBe(202);
    const finished = await client.waitForFrame(
      frame => frame.event?.type === 'run.finished' && frame.event?.runId === sentAfter.data.run.id,
    );
    expect(finished.event?.payload).toMatchObject({ run: { status: 'completed' } });
    const newId = app.ctx.db.getChat(userId, chat.id)?.acpSessionId;
    expect(newId).toBeTruthy();
    expect(newId).toBe(refreshed.data.chat.acpSessionId);
  } finally {
    release.resolve();
    await refresh?.catch(() => {});
    client.closeWs();
    await app.cleanup();
  }
});

for (const { fault, code } of [
  { fault: 'invalid built-in skills', code: 'BUILTIN_SKILLS_UNAVAILABLE' },
  { fault: 'an Artifact MCP binding failure', code: 'BUILTIN_MCP_STARTUP_FAILED' },
  { fault: 'native ACP replacement rejection', code: 'ACP_STARTUP_UNAVAILABLE' },
] as const) {
  it(`[W04] project refresh retains the old session and history after ${fault}`, async () => {
    const app = await createTestServer({ installDocRuntime: 'off' });
    const { client, userId } = await registerAndSeedAgy(app, 'project_refresh_fault', 'user:project-refresh-fault');
    try {
      await client.connectWs();
      const { data: { project } } = await client.request<{ project: { id: string; contextVersion: number } }>(
        'POST', '/api/projects', { name: 'Failure-safe refresh', instructions: 'PROJECT_OLD' },
      );
      const filePath = '/api/projects/' + project.id + '/files';
      const upload = async (name: string, contents: string) => {
        const form = new FormData();
        form.append('files', new Blob([contents], { type: 'text/plain' }), name);
        expect((await client.request('POST', filePath, form)).status).toBe(201);
      };
      await upload('old.txt', 'Visible before refresh');
      const { data: { chat } } = await client.request<{ chat: Chat }>('POST', '/api/chats', { projectId: project.id });
      const url = '/api/chats/' + chat.id;
      const turn = async (text: string) => {
        const reply = await client.request<{ run: Run }>('POST', url + '/messages', { text });
        expect(reply.status).toBe(202);
        const done = await client.waitForFrame(
          frame => frame.event?.type === 'run.finished' && frame.event?.runId === reply.data.run.id,
        );
        const payload = done.event?.payload as { run: Run; message: { id: string; contentText: string } };
        expect(payload.run.status).toBe('completed');
        await vi.waitFor(() => expect(app.ctx.acp.hasChatWorkerActivity(userId, chat.id)).toBe(false));
        return payload.message;
      };
      const originalAnswer = await turn('Keep this earlier turn [CONTEXT_CHECK]');
      expect(originalAnswer.contentText).toContain('Instructions: PROJECT_OLD');
      const edit = await client.request('PATCH', '/api/projects/' + project.id, { instructions: 'PROJECT_NEW' });
      expect(edit.status).toBe(200);
      await upload('new.txt', 'Visible only after successful refresh');
      const targetVersion = app.ctx.db.getProject(userId, project.id)!.contextVersion;
      const originalSessionId = app.ctx.db.getChat(userId, chat.id)!.acpSessionId;
      expect(originalSessionId).toBeTruthy();

      let fixFault: () => void | Promise<void>;
      if (fault === 'invalid built-in skills') {
        const skillsDir = app.ctx.config.builtinSkillsDir;
        const blocked = path.join(skillsDir, '.builtin-skills-manifest.json');
        await mkdir(skillsDir, { recursive: true });
        const previous = await readFile(blocked).catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return null;
          throw e;
        });
        await writeFile(blocked, '{broken json');
        fixFault = () => previous ? writeFile(blocked, previous) : rm(blocked, { force: true });
      } else if (fault === 'an Artifact MCP binding failure') {
        // Fail the actual built-in binding seam; leave regular checks and
        // the native ACP worker path untouched for the successful retry.
        const bind = vi.spyOn(app.ctx.mcpService, 'bindBuiltinArtifactServer')
          .mockRejectedValueOnce(new Error('intentional Artifact MCP binding failure'));
        fixFault = () => { bind.mockRestore(); };
      } else {
        const refusal = path.join(chat.workspaceDir, '.acceptance-reject-session-new');
        await writeFile(refusal, '');
        fixFault = () => rm(refusal, { force: true });
      }

      const failed = await client.request<{ error: string; message: string }>('POST', url + '/sync-project', {});
      await fixFault();
      expect(failed).toMatchObject({ status: 503, data: { error: code, message: expect.any(String) } });
      expect(failed.data.message).toMatch(/再試行|管理者/);
      expect(app.ctx.db.getChat(userId, chat.id)).toMatchObject({
        acpSessionId: originalSessionId, projectContextVersion: chat.projectContextVersion,
      });
      expect(app.ctx.db.getMessage(userId, originalAnswer.id)?.contentText).toBe(originalAnswer.contentText);
      await expect(readFile(path.join(chat.workspaceDir, '.project-context', 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      const view = await client.request<{ chat: Chat }>('GET', url);
      expect(view.data.chat).toMatchObject({ acpSessionId: originalSessionId, projectContextVersion: chat.projectContextVersion });

      const oldAnswer = await turn('Continue in the old native context [CONTEXT_CHECK]');
      expect(oldAnswer.contentText).toContain('Instructions: PROJECT_OLD');
      expect(oldAnswer.contentText).toContain('Visible before refresh');
      expect(oldAnswer.contentText).not.toContain('PROJECT_NEW');
      expect(oldAnswer.contentText).not.toContain('new.txt');
      expect(app.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(originalSessionId);

      const retried = await client.request<{ chat: Chat; syncedPaths: string[] }>('POST', url + '/sync-project', {});
      expect(retried.status).toBe(200);
      expect(retried.data.chat).toMatchObject({ projectContextVersion: targetVersion });
      expect(retried.data.chat.acpSessionId).toBeTruthy();
      expect(retried.data.chat.acpSessionId).not.toBe(originalSessionId);
      expect(retried.data.syncedPaths).toContain('.project-context/new.txt');
      const updatedAnswer = await turn('Check applied project [CONTEXT_CHECK]');
      expect(updatedAnswer.contentText).toContain('Instructions: PROJECT_NEW');
      expect(updatedAnswer.contentText).toContain('Visible only after successful refresh');
      await turn('Use the required built-in [MCP_ARTIFACT_CREATE]');
      expect(app.ctx.db.findArtifactByRelPath(userId, chat.id, 'mcp-fixture.md')).toBeTruthy();
      expect(app.ctx.db.getMessage(userId, originalAnswer.id)?.contentText).toBe(originalAnswer.contentText);
    } finally {
      client.closeWs();
      await app.cleanup();
    }
  });
}

it('[W04] a failed first project snapshot cannot become ready without completing the project refresh', async () => {
  const app = await createTestServer();
  const { client, userId } = await registerAndSeedAgy(app, 'initial_project_snapshot');
  const copy = vi.spyOn(app.ctx.artifactService, 'syncProjectFilesToChat').mockRejectedValueOnce(new Error('fixture: project mirror failed'));
  try {
    const { data: { project } } = await client.request<{ project: { id: string; contextVersion: number } }>(
      'POST', '/api/projects', { name: 'Initial project', instructions: 'User-authored project context' },
    );
    const creation = await client.request<{ chat: Chat; message: string }>('POST', '/api/chats', { projectId: project.id });
    expect(creation.status).toBe(503);
    expect(creation.data.message).toContain('このチャットを最新化');
    const { id } = creation.data.chat;
    expect(app.ctx.db.getChat(userId, id)).toMatchObject({ acpSessionId: null, projectContextVersion: 0 });
    const retry = await client.request<{ error: string; message: string }>('POST', `/api/chats/${id}/session/retry`, {});
    expect(retry.status).toBe(503);
    expect(retry.data.message).toContain('このチャットを最新化');
    expect(app.ctx.db.getChat(userId, id)?.acpSessionId).toBeNull();
    const recovered = await client.request<{ chat: Chat }>('POST', `/api/chats/${id}/sync-project`, {});
    expect(recovered.status).toBe(200);
    expect(recovered.data.chat).toMatchObject({ id, projectContextVersion: project.contextVersion, acpSessionId: expect.any(String) });
    expect(copy).toHaveBeenCalledTimes(2);
    const duplicate = await client.request<{ chat: Chat; syncedPaths: string[] }>('POST', `/api/chats/${id}/sync-project`, {});
    expect(duplicate.status).toBe(200);
    expect(duplicate.data.chat.acpSessionId).toBe(recovered.data.chat.acpSessionId);
    expect(duplicate.data.syncedPaths).toEqual([]);
  } finally {
    copy.mockRestore();
    await app.cleanup();
  }
});

it('[W04] a partially copied project mirror cannot reach the old native session before explicit refresh recovery', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  const { client, userId } = await registerAndSeedAgy(app, 'project_partial_mirror');
  let reopened: Awaited<ReturnType<typeof createTestServer>> | undefined;
  let restartedClient: TestApiClient | undefined;
  let stopped = false;
  try {
    await client.connectWs();
    const { data: { project } } = await client.request<{ project: { id: string } }>(
      'POST', '/api/projects', { name: 'Partial mirror', instructions: 'ORIGINAL_PROJECT' },
    );
    const projectUrl = '/api/projects/' + project.id;
    const { data: { chat } } = await client.request<{ chat: Chat }>('POST', '/api/chats', { projectId: project.id });
    const chatUrl = '/api/chats/' + chat.id;
    expect(chat.acpSessionId).toBeTruthy();
    const sent = await client.request<{ run: Run }>('POST', chatUrl + '/messages', { text: 'Keep earlier user input' });
    expect(sent.status).toBe(202);
    await client.waitForFrame(frame => frame.event?.type === 'run.finished' && frame.event.runId === sent.data.run.id);
    await vi.waitFor(() => expect(app.ctx.acp.hasChatWorkerActivity(userId, chat.id)).toBe(false));
    const originalMessages = app.ctx.db.listMessages(userId, chat.id).map(m => ({ id: m.id, text: m.contentText }));

    expect((await client.request('PATCH', projectUrl, { instructions: 'UPDATED_PROJECT' })).status).toBe(200);
    for (const [name, contents] of [['first.txt', 'First project file'], ['second.txt', 'Second project file']]) {
      const form = new FormData();
      form.append('files', new Blob([contents], { type: 'text/plain' }), name);
      expect((await client.request('POST', projectUrl + '/files', form)).status).toBe(201);
    }
    const targetVersion = app.ctx.db.getProject(userId, project.id)!.contextVersion;

    // Real SQLite failure in the second file's Artifact journal. The first
    // copy has already been committed independently before this transaction.
    app.ctx.db.db.exec(`
      CREATE TEMP TRIGGER fail_second_project_copy BEFORE INSERT ON artifacts
      WHEN NEW.scope_kind = 'chat' AND NEW.rel_path = '.project-context/second.txt'
      BEGIN SELECT RAISE(ABORT, 'fixture: interrupted second project mirror copy'); END;
    `);
    const failed = await client.request('POST', chatUrl + '/sync-project', {});
    expect(failed).toMatchObject({ status: 503, data: { error: 'ACP_STARTUP_UNAVAILABLE' } });
    expect(await readFile(path.join(chat.workspaceDir, '.project-context', 'first.txt'), 'utf8')).toBe('First project file');
    await expect(readFile(path.join(chat.workspaceDir, '.project-context', 'second.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(app.ctx.db.isProjectContextPending(userId, chat.id)).toBe(true);
    expect(app.ctx.db.getChat(userId, chat.id)).toMatchObject({
      acpSessionId: chat.acpSessionId, projectContextVersion: chat.projectContextVersion,
    });

    // A new server instance points at the same SQLite and workspace. No in-memory
    // scheduler state or TEMP trigger survives; the pending fence must still hold.
    client.closeWs();
    await app.ctx.shutdown();
    stopped = true;
    reopened = await createTestServer({ installDocRuntime: 'off', dataRoot: app.dataRoot });
    const after = reopened;
    const tab = new TestApiClient(after.baseUrl);
    restartedClient = tab;
    expect((await tab.request('POST', '/api/auth/login', { username: 'project_partial_mirror', password: 'password123' })).status).toBe(200);
    await tab.connectWs();
    expect(after.ctx.db.isProjectContextPending(userId, chat.id)).toBe(true);
    const view = await tab.request<{ chat: Chat; builtinReadinessError?: { code: string; message: string } }>('GET', chatUrl);
    expect(view.status).toBe(200);
    expect(view.data.chat).toMatchObject({
      acpSessionId: chat.acpSessionId, projectContextVersion: chat.projectContextVersion,
    });
    expect(view.data.builtinReadinessError).toMatchObject({ code: 'ACP_STARTUP_UNAVAILABLE', message: expect.stringContaining('このチャットを最新化') });

    for (const [endpoint, payload] of [
      ['/messages', { text: 'Do not inspect the mixed mirror [CONTEXT_CHECK]' }],
      ['/session/retry', {}],
      ['/session/reset', { expectedSessionId: chat.acpSessionId }],
    ] as const) {
      const blocked = await tab.request('POST', chatUrl + endpoint, payload);
      expect(blocked).toMatchObject({
        status: 503,
        data: { error: 'ACP_STARTUP_UNAVAILABLE', message: expect.stringContaining('このチャットを最新化') },
      });
    }
    const deleteWhileIncomplete = await tab.request('DELETE', projectUrl);
    expect(deleteWhileIncomplete).toMatchObject({
      status: 409,
      data: { error: 'PROJECT_CONTEXT_REFRESH_REQUIRED', message: expect.stringContaining('このチャットを最新化') },
    });
    expect(after.ctx.acp.hasLiveWorker(userId, chat.id)).toBe(false);
    expect(after.ctx.db.listMessages(userId, chat.id).map(m => ({ id: m.id, text: m.contentText }))).toEqual(originalMessages);

    const recovered = await tab.request<{ chat: Chat }>('POST', chatUrl + '/sync-project', {});
    expect(recovered.status).toBe(200);
    expect(recovered.data.chat.projectContextVersion).toBe(targetVersion);
    expect(recovered.data.chat.acpSessionId).toBeTruthy();
    expect(recovered.data.chat.acpSessionId).not.toBe(chat.acpSessionId);
    expect(after.ctx.db.isProjectContextPending(userId, chat.id)).toBe(false);
    const checked = await tab.request<{ run: Run }>('POST', chatUrl + '/messages', {
      text: 'Observe both project files and instructions [CONTEXT_CHECK]',
    });
    expect(checked.status).toBe(202);
    const completed = await tab.waitForFrame(frame => frame.event?.type === 'run.finished' && frame.event.runId === checked.data.run.id);
    const result = completed.event?.payload as { run: Run; message: { contentText: string } };
    expect(result.run.status).toBe('completed');
    expect(result.message.contentText).toContain('Instructions: UPDATED_PROJECT');
    expect(result.message.contentText).toContain('first.txt: First project file');
    expect(result.message.contentText).toContain('second.txt: Second project file');
  } finally {
    restartedClient?.closeWs();
    if (reopened) await reopened.cleanup();
    client.closeWs();
    if (!stopped) await app.cleanup();
    else await rm(app.dataRoot, { recursive: true, force: true });
  }
});

it('[W04] a current-project duplicate acknowledges only a ready live session without disturbing approval', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  const { client, userId } = await registerAndSeedAgy(app, 'project_duplicate_refresh');
  const second = new TestApiClient(app.baseUrl);
  const ensure = vi.spyOn(app.ctx.acp, 'ensureSessionOptions');
  const prepare = vi.spyOn(app.ctx.artifactService, 'syncProjectFilesToChat');
  try {
    await client.connectWs();
    expect((await second.request('POST', '/api/auth/login', {
      username: 'project_duplicate_refresh', password: 'password123',
    })).status).toBe(200);
    const { data: { project } } = await client.request<{ project: { id: string } }>(
      'POST', '/api/projects', { name: 'Duplicate refresh', instructions: 'Original instructions' },
    );
    const { data: { chat } } = await client.request<{ chat: Chat }>('POST', '/api/chats', { projectId: project.id });
    const chatUrl = '/api/chats/' + chat.id;
    expect((await client.request('PATCH', '/api/projects/' + project.id, { instructions: 'New instructions' })).status).toBe(200);
    const first = await client.request<{ chat: Chat }>('POST', chatUrl + '/sync-project', {});
    expect(first.status).toBe(200);
    const current = first.data.chat;
    expect(current.acpSessionId).toBeTruthy();
    expect(current.acpSessionId).not.toBe(chat.acpSessionId);

    const run = await client.request<{ run: Run }>('POST', chatUrl + '/messages', {
      text: 'Do not interrupt this native approval [PERMISSION]',
    });
    expect(run.status).toBe(202);
    await client.waitForFrame(frame => frame.event?.type === 'permission.requested' && frame.event.runId === run.data.run.id);
    const [approval] = app.ctx.db.listPendingPermissionsForChat(userId, chat.id);
    expect(approval).toBeTruthy();
    ensure.mockClear();
    prepare.mockClear();
    const decision = () => second.request<{ chat: Chat; syncedPaths: string[] }>('POST', chatUrl + '/sync-project', {});
    const duplicate = await decision();
    expect(duplicate.status).toBe(200);
    expect(duplicate.data).toMatchObject({ chat: { acpSessionId: current.acpSessionId, projectContextVersion: current.projectContextVersion }, syncedPaths: [] });
    expect(ensure).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();

    const skills = app.ctx.config.builtinSkillsDir;
    await mkdir(skills, { recursive: true });
    const invalid = path.join(skills, '.builtin-skills-manifest.json');
    await writeFile(invalid, '{invalid manifest');
    const missingBuiltins = await decision();
    await rm(invalid);
    expect(missingBuiltins).toMatchObject({ status: 503, data: { error: 'BUILTIN_SKILLS_UNAVAILABLE' } });

    await app.ctx.acp.stopIdleWorkersForChats(userId, [chat.id]);
    expect(await decision()).toMatchObject({ status: 409, data: { error: 'PROJECT_CONTEXT_REFRESH_BUSY' } });
    expect(app.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(current.acpSessionId);
    expect(app.ctx.db.listPendingPermissionsForChat(userId, chat.id).map(p => p.id)).toEqual([approval.id]);
    expect((await client.request('POST', chatUrl + '/permissions/' + approval.id, { optionId: 'allow_once' })).status).toBe(200);
    await client.waitForFrame(frame => frame.event?.type === 'run.finished' && frame.event.runId === run.data.run.id);
    await vi.waitFor(() => expect(app.ctx.acp.hasChatWorkerActivity(userId, chat.id)).toBe(false));
    const idleDuplicate = await decision();
    expect(idleDuplicate.status).toBe(200);
    expect(idleDuplicate.data).toMatchObject({ chat: { acpSessionId: current.acpSessionId }, syncedPaths: [] });
    expect(prepare).not.toHaveBeenCalled();
  } finally {
    ensure.mockRestore();
    prepare.mockRestore();
    client.closeWs();
    await app.cleanup();
  }
});
