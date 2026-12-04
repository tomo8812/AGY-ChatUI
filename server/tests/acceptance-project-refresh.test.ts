import { writeFile } from 'node:fs/promises';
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
    expect(app.ctx.acp.hasLiveWorker(userId, chat.id)).toBe(false);
    const sentWhileRefreshing = await second.request('POST', url + '/messages', {
      text: 'Send during copy',
    });
    expect(sentWhileRefreshing).toMatchObject({ status: 409, data: { error: 'PROJECT_CONTEXT_REFRESH_BUSY' } });
    expect(app.ctx.acp.hasLiveWorker(userId, chat.id)).toBe(false);
    expect(app.ctx.db.listMessages(userId, chat.id)).toHaveLength(0);
    release.resolve();
    const refreshed = await pendingRefresh;
    expect(refreshed.status).toBe(200);
    expect(refreshed.data.chat.acpSessionId).toBeNull();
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
    expect(newId).not.toBe(chat.acpSessionId);
  } finally {
    release.resolve();
    await refresh?.catch(() => {});
    client.closeWs();
    await app.cleanup();
  }
});
