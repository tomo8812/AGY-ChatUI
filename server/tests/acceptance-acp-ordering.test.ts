import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTestServer, registerAndSeedAgy, TestApiClient, type RecordedWsFrame } from './helpers/test-harness.js';

type Event = {
  type: string;
  runId?: string;
  payload?: {
    message?: { id: string; status: string; artifactIds: string[]; toolCalls?: Array<{ subagentContentText?: string }> };
    run?: { status: string; stopReason: string };
    errors?: Array<{ relPath: string | null; message: string }>;
  };
};

function event(frame: RecordedWsFrame) {
  return frame.kind === 'event' ? frame.event as Event : undefined;
}

function waitRun(client: TestApiClient, type: string, id: string, timeout?: number) {
  return client.waitForFrame((frame) => event(frame)?.type === type && event(frame)?.runId === id, timeout);
}

function hasChildResult(msg: NonNullable<Event['payload']>['message']) {
  return msg?.toolCalls?.some((tool) => tool.subagentContentText?.includes('ターンA子の遅延出力')) ?? false;
}

it('[C06] a late ACP child update stays on its owning turn across cancellation and reconnect', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  const { client: a, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  const b = new TestApiClient(server.baseUrl);
  try {
    await a.connectWs({ clientId: 'actor-a' });
    expect((await b.request('POST', '/api/auth/login', { username: 'acceptance_acp', password: 'password123' })).status).toBe(200);
    const { data: { chat } } = await a.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', {});
    const hello = await b.connectWs({ clientId: 'actor-b' });
    const sinceSeq = Number(hello.latestSeq);
    b.closeWs();

    const aText = 'Start child [MULTI_TURN_BG] [GATED_CHILD]';
    const runA = await a.request<{ run: { id: string } }>('POST', '/api/chats/' + chat.id + '/messages', { text: aText });
    expect(runA.status).toBe(202);
    const finishedA = event(await waitRun(a, 'run.finished', runA.data.run.id))!;
    expect(finishedA.payload?.run?.stopReason).toBe('end_turn');
    expect(hasChildResult(finishedA.payload?.message)).toBe(false);

    const bText = 'Ask next question [PERMISSION]';
    const runB = await a.request<{ run: { id: string } }>('POST', '/api/chats/' + chat.id + '/messages', { text: bText });
    expect(runB.status).toBe(202);
    await waitRun(a, 'permission.requested', runB.data.run.id);

    // The fixture child cannot respond until the next turn has started and is awaiting an actor.
    fs.writeFileSync(path.join(chat.workspaceDir, '.acceptance-child-release'), '');
    await a.waitForFrame((frame) => event(frame)?.type === 'message.updated' &&
      event(frame)?.runId === runA.data.run.id && hasChildResult(event(frame)?.payload?.message));
    const cancel = await a.request('POST', '/api/chats/' + chat.id + '/runs/' + runB.data.run.id + '/cancel', {});
    expect(cancel.status).toBe(200);
    const finishedB = event(await waitRun(a, 'run.finished', runB.data.run.id))!;
    expect(finishedB.payload?.run?.status).toBe('cancelled');
    expect(hasChildResult(finishedB.payload?.message)).toBe(false);

    const replay = await b.connectWs({ clientId: 'actor-b', sinceSeq });
    const events = replay.events as Event[];
    expect(events.some((e) => e.type === 'message.updated' && e.runId === runA.data.run.id &&
      hasChildResult(e.payload?.message))).toBe(true);
    expect(events.some((e) => e.type === 'run.finished' && e.runId === runB.data.run.id &&
      e.payload?.run?.status === 'cancelled')).toBe(true);
    const messages = server.ctx.db.listMessages(userId, chat.id);
    expect(messages.filter((m) => m.role === 'user').map((m) => m.contentText)).toEqual([aText, bText]);
    expect(messages.filter((m) => m.role === 'assistant').map((m) => m.status)).toEqual(['completed', 'cancelled']);
  } finally {
    a.closeWs();
    b.closeWs();
    await server.cleanup();
  }
});

it('[C07] ACP completion frees capacity across chats while same-chat writes wait for workspace ownership', async () => {
  const server = await createTestServer({ installDocRuntime: 'off', maxConcurrentAcp: 1, maxAcpPerUser: 1 });
  const { client, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const ingesterEntered = new Promise<void>((resolve) => { entered = resolve; });
  let delayedMessageId: string | undefined;
  const realIngest = server.ctx.artifactService.ingestWorkspaceFile.bind(server.ctx.artifactService);
  const probe = vi.spyOn(server.ctx.artifactService, 'ingestWorkspaceFile').mockImplementation(async (params) => {
    if (params.relPath === 'summary.md' && !delayedMessageId) {
      delayedMessageId = params.messageId ?? undefined;
      entered();
      await gate;
    }
    return realIngest(params);
  });

  try {
    await client.connectWs();
    const chatA = (await client.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', {})).data.chat;
    const otherChat = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', {})).data.chat;
    const first = await client.request<{ run: { id: string } }>('POST', '/api/chats/' + chatA.id + '/messages',
      { text: 'Produce a report [ARTIFACT] [ACCEPTANCE_WORKSPACE_A]' });
    expect(first.status).toBe(202);
    await ingesterEntered;

    // Gate remains closed: timeout is a watchdog, not an assertion on wall-clock performance.
    // Cross-chat capacity is released now. The mutable workspace of this chat still has
    // an explicit ownership fence; cap-one configuration proves it consumes no ACP slot.
    const beforeRelease = await waitRun(client, 'run.finished', first.data.run.id, 3000).catch(() => null);
    if (!beforeRelease) {
      const heldStatus = server.ctx.db.getRun(userId, first.data.run.id)?.status;
      release();
      const settled = event(await waitRun(client, 'run.finished', first.data.run.id));
      throw new Error(
        `run.finished was blocked by artifact ingestion (while held: ${heldStatus}; after release: ${settled?.payload?.run?.status})`,
      );
    }
    const done = event(beforeRelease)!;
    expect(done.payload?.run?.status).toBe('completed');
    expect(done.payload?.run?.stopReason).toBe('end_turn');
    expect(server.ctx.db.findArtifactByRelPath(userId, chatA.id, 'summary.md')).toBeFalsy();

    const cancelQueued = await client.request<{ run: { id: string; status: string } }>(
      'POST', '/api/chats/' + chatA.id + '/messages', { text: 'This turn must never enter ACP [ARTIFACT] [ACCEPTANCE_WORKSPACE_B]' },
    );
    expect(cancelQueued.data.run.status).toBe('queued');
    const cancellation = await client.request('POST', '/api/chats/' + chatA.id + '/runs/' + cancelQueued.data.run.id + '/cancel', {});
    expect(cancellation.status).toBe(200);
    const cancelled = event(await waitRun(client, 'run.finished', cancelQueued.data.run.id))!;
    expect(cancelled.payload?.run?.stopReason).toBe('cancelled');

    const sameChat = await client.request<{ run: { id: string; status: string } }>(
      'POST', '/api/chats/' + chatA.id + '/messages', { text: 'Rewrite the report [ARTIFACT] [ACCEPTANCE_WORKSPACE_B]' },
    );
    expect(sameChat.data.run.status).toBe('queued');

    const other = await client.request<{ run: { id: string } }>('POST', '/api/chats/' + otherChat.id + '/messages',
      { text: 'Independent chat can run while first report is processed' });
    expect(other.status).toBe(202);
    const otherFinished = event(await waitRun(client, 'run.finished', other.data.run.id))!;
    expect(otherFinished.payload?.run?.status).toBe('completed');
    expect(server.ctx.db.getRun(userId, sameChat.data.run.id)?.status).toBe('queued');
    expect(fs.readFileSync(path.join(chatA.workspaceDir, 'summary.md'), 'utf8')).toBe('# Workspace A\n');
    expect(client.wsFrames.some((f) => event(f)?.type === 'run.started' && event(f)?.runId === cancelQueued.data.run.id)).toBe(false);

    release();
    const originalId = done.payload?.message?.id;
    expect(delayedMessageId).toBe(originalId);
    const latest = event(await waitRun(client, 'run.finished', sameChat.data.run.id))!;
    expect(latest.payload?.run?.status).toBe('completed');
    const nextMessageId = latest.payload?.message?.id;
    const artifact = await vi.waitFor(() => {
      const row = server.ctx.db.findArtifactByRelPath(userId, chatA.id, 'summary.md');
      expect(row?.messageId).toBe(nextMessageId);
      expect(row?.revision).toBe(2);
      return row!;
    }, { timeout: 6000 });
    await client.waitForFrame((frame) => event(frame)?.type === 'message.updated' &&
      event(frame)?.runId === sameChat.data.run.id && Boolean(event(frame)?.payload?.message?.artifactIds.includes(artifact.id)));

    const messageWithArtifactIndex = client.wsFrames.findIndex((frame) => event(frame)?.type === 'message.updated' &&
      event(frame)?.runId === first.data.run.id && Boolean(event(frame)?.payload?.message?.artifactIds.includes(artifact.id)));
    const nextStartIndex = client.wsFrames.findIndex((frame) => event(frame)?.type === 'run.started' &&
      event(frame)?.runId === sameChat.data.run.id);
    expect(messageWithArtifactIndex).toBeGreaterThan(-1);
    expect(nextStartIndex).toBeGreaterThan(messageWithArtifactIndex);
    for (const [revision, content] of [[1, '# Workspace A\n'], [2, '# Workspace B\n']] as const) {
      const saved = await client.request<string>('GET', `/api/files/${artifact.id}/revisions/${revision}/content`);
      expect(saved.status).toBe(200);
      expect(saved.data).toBe(content);
    }
    expect(server.ctx.db.getMessage(userId, originalId!)?.status).toBe('completed');
    expect(server.ctx.db.getMessage(userId, otherFinished.payload!.message!.id)?.artifactIds).not.toContain(artifact.id);
  } finally {
    release();
    probe.mockRestore();
    client.closeWs();
    await server.cleanup();
  }
});


it('[C07] artifact-only failure is observable without rewriting successful ACP status', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  const { client, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  const realIngest = server.ctx.artifactService.ingestWorkspaceFile.bind(server.ctx.artifactService);
  const probe = vi.spyOn(server.ctx.artifactService, 'ingestWorkspaceFile').mockImplementation(async (params) => {
    if (params.relPath === 'summary.md') throw new Error('fixture: summary ingestion unavailable');
    return realIngest(params);
  });
  try {
    await client.connectWs();
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {});
    const send = await client.request<{ run: { id: string } }>('POST', '/api/chats/' + chat.id + '/messages',
      { text: 'Produce a partial report [ARTIFACT]' });
    expect(send.status).toBe(202);
    const finished = event(await waitRun(client, 'run.finished', send.data.run.id))!;
    expect(finished.payload?.run).toMatchObject({ status: 'completed', stopReason: 'end_turn' });
    const error = event(await waitRun(client, 'artifact.sync_error', send.data.run.id))!;
    expect(error.payload?.errors).toEqual([{ relPath: 'summary.md', message: 'fixture: summary ingestion unavailable' }]);
    expect(server.ctx.db.findArtifactByRelPath(userId, chat.id, 'summary.md')).toBeFalsy();
    expect(server.ctx.db.findArtifactByRelPath(userId, chat.id, 'metrics.csv')?.messageId)
      .toBe(finished.payload?.message?.id);
    expect(server.ctx.db.getMessage(userId, finished.payload!.message!.id)).toMatchObject({
      status: 'completed', artifactSyncWarnings: { paths: ['summary.md'], hasOtherFailures: false },
    });
    const reloaded = await client.request<{ messages: Array<{ id: string }> }>('GET', '/api/chats/' + chat.id);
    expect(reloaded.data.messages.find((m) => m.id === finished.payload!.message!.id)).toMatchObject({
      status: 'completed', artifactSyncWarnings: { paths: ['summary.md'], hasOtherFailures: false },
    });
    const next = await client.request<{ run: { id: string } }>('POST', '/api/chats/' + chat.id + '/messages',
      { text: 'A file failure must not block the next turn' });
    expect(next.status).toBe(202);
    const nextFinished = event(await waitRun(client, 'run.finished', next.data.run.id))!;
    expect(nextFinished.payload?.run).toMatchObject({ status: 'completed', stopReason: 'end_turn' });
  } finally {
    probe.mockRestore();
    client.closeWs();
    await server.cleanup();
  }
});

it('[C07] deletion fences a completed turn’s pending workspace and never starts queued prompts for the deleted chat', async () => {
  const server = await createTestServer({ installDocRuntime: 'off', maxConcurrentAcp: 1, maxAcpPerUser: 1 });
  const { client, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const held = new Promise<void>((resolve) => { entered = resolve; });
  const realIngest = server.ctx.artifactService.ingestWorkspaceFile.bind(server.ctx.artifactService);
  const probe = vi.spyOn(server.ctx.artifactService, 'ingestWorkspaceFile').mockImplementation(async (params) => {
    if (params.relPath === 'summary.md') {
      entered();
      await gate;
    }
    return realIngest(params);
  });
  let deletion: Promise<unknown> | undefined;
  try {
    await client.connectWs();
    const { data: { chat } } = await client.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', {});
    const chatUrl = '/api/chats/' + chat.id;
    const independent = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {});
    const first = await client.request<{ run: { id: string } }>('POST', chatUrl + '/messages', {
      text: 'First turn produces file [ARTIFACT]',
    });
    expect(first.status).toBe(202);
    await held;
    await waitRun(client, 'run.finished', first.data.run.id);

    const sessionId = server.ctx.db.getChat(userId, chat.id)?.acpSessionId;
    expect(sessionId).toBeTruthy();
    const reset = await client.request<{ reason: string }>('POST', chatUrl + '/session/reset', { expectedSessionId: sessionId });
    expect(reset.status).toBe(409);
    expect(reset.data.reason).toBe('active_run');
    expect(server.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(sessionId);

    const queued = await client.request<{ run: { id: string; status: string } }>('POST', chatUrl + '/messages', {
      text: 'Queued prompt which must never run',
    });
    expect(queued.data.run.status).toBe('queued');
    const removing = client.request('DELETE', chatUrl);
    deletion = removing;
    await vi.waitFor(() => expect(server.ctx.scheduler.isChatDeleting(chat.id)).toBe(true));
    const duringDeletion = await client.request<{ error: string }>('POST', chatUrl + '/messages', {
      text: 'Do not send during deletion',
    });
    expect(duringDeletion.status).toBe(409);
    expect(duringDeletion.data.error).toBe('CHAT_DELETING');
    const duringRetry = await client.request<{ error: string }>('POST', chatUrl + '/session/retry', {});
    expect(duringRetry.status).toBe(409);
    const duringRead = await client.request<{ sessionOptions: unknown }>('GET', chatUrl);
    expect(duringRead.status).toBe(200);
    expect(duringRead.data.sessionOptions).toBeNull();
    expect(server.ctx.acp.hasLiveWorker(userId, chat.id)).toBe(false);

    release();
    expect((await removing).status).toBe(200);
    expect((await client.request('GET', chatUrl)).status).toBe(404);
    expect(server.ctx.db.listMessages(userId, chat.id)).toEqual([]);
    expect(server.ctx.db.listArtifactsForChat(userId, chat.id)).toEqual([]);
    expect(fs.existsSync(chat.workspaceDir)).toBe(false);
    expect(client.wsFrames.some((frame) => event(frame)?.type === 'run.started' &&
      event(frame)?.runId === queued.data.run.id)).toBe(false);

    const other = await client.request<{ run: { id: string } }>(
      'POST', '/api/chats/' + independent.data.chat.id + '/messages', { text: 'Next valid chat still runs' },
    );
    expect(other.status).toBe(202);
    const finished = event(await waitRun(client, 'run.finished', other.data.run.id))!;
    expect(finished.payload?.run?.stopReason).toBe('end_turn');
  } finally {
    release();
    await deletion?.catch(() => {});
    probe.mockRestore();
    client.closeWs();
    await server.cleanup();
  }
});

it('[C12] a stranded journal fails closed and returns already queued input for recovery', async () => {
  const server = await createTestServer({ installDocRuntime: 'off', maxConcurrentAcp: 1, maxAcpPerUser: 1 });
  const { client, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let enter!: () => void;
  const held = new Promise<void>((resolve) => { enter = resolve; });
  const ingest = server.ctx.artifactService.ingestWorkspaceFile.bind(server.ctx.artifactService);
  const probe = vi.spyOn(server.ctx.artifactService, 'ingestWorkspaceFile').mockImplementation(async (params) => {
    if (params.relPath === 'summary.md') {
      enter();
      await gate;
    }
    return ingest(params);
  });
  const finalization = vi.spyOn(server.ctx.db, 'deleteWorkspaceHandoffInTx').mockImplementationOnce(() => {
    throw new Error('fixture: workspace journal finalization unavailable');
  });
  try {
    await client.connectWs();
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {});
    const chatUrl = '/api/chats/' + chat.id;
    const first = await client.request<{ run: { id: string } }>('POST', chatUrl + '/messages', {
      text: 'Report whose file adoption succeeds [ARTIFACT]',
    });
    expect(first.status).toBe(202);
    await held;
    await waitRun(client, 'run.finished', first.data.run.id);
    const draft = 'Queued input must not be sent or lost';
    const queued = await client.request<{ run: { id: string; status: string } }>('POST', chatUrl + '/messages', { text: draft });
    expect(queued.data.run.status).toBe('queued');

    release();
    const warning = event(await waitRun(client, 'artifact.sync_error', first.data.run.id));
    expect(warning?.payload?.errors).toEqual([{ relPath: null, message: 'fixture: workspace journal finalization unavailable' }]);
    const blocked = event(await waitRun(client, 'run.finished', queued.data.run.id));
    expect(blocked?.payload).toMatchObject({
      run: { status: 'error', stopReason: 'WORKSPACE_RECOVERY_REQUIRED' },
      errorCode: 'WORKSPACE_RECOVERY_REQUIRED',
      unsentInput: { text: draft, attachments: [] },
    });
    expect(server.ctx.db.getRun(userId, first.data.run.id)).toMatchObject({ status: 'completed', stopReason: 'end_turn' });
    expect(server.ctx.db.hasPendingWorkspaceHandoff(userId, chat.id)).toBe(true);
    expect(client.wsFrames.some((frame) => event(frame)?.type === 'run.started' && event(frame)?.runId === queued.data.run.id)).toBe(false);

    const rejected = await client.request('POST', chatUrl + '/messages', { text: 'Rejected rather than queued forever' });
    expect(rejected.status).toBe(409);
    expect(rejected.data).toMatchObject({ error: 'WORKSPACE_RECOVERY_REQUIRED' });
    const reset = await client.request('POST', chatUrl + '/session/reset', {
      expectedSessionId: server.ctx.db.getChat(userId, chat.id)?.acpSessionId,
    });
    expect(reset.status).toBe(409);
    expect(reset.data).toMatchObject({ error: 'WORKSPACE_RECOVERY_REQUIRED' });
    expect(server.ctx.scheduler.getQueueSnapshotForUser(userId)).toEqual({ queuedCount: 0, runningCount: 0 });
  } finally {
    release();
    finalization.mockRestore();
    probe.mockRestore();
    client.closeWs();
    await server.cleanup();
  }
});

it('[C12] a paused ACP turn cannot claim another tab’s managed upload or edit as generated output', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  const { client: tabA, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  const tabB = new TestApiClient(server.baseUrl);
  async function upload(chatUrl: string, file: string, content: string) {
    const form = new FormData();
    form.append('files', new Blob([content], { type: 'text/markdown' }), file);
    const result = await tabB.request<{ attachments: Array<{ artifactId: string }> }>('POST', chatUrl + '/attachments', form);
    expect(result.status).toBe(201);
    return result.data.attachments[0].artifactId;
  }
  try {
    await tabA.connectWs();
    expect((await tabB.request('POST', '/api/auth/login', { username: 'acceptance_acp', password: 'password123' })).status).toBe(200);
    const { data: { chat } } = await tabA.request<{ chat: { id: string } }>('POST', '/api/chats', {});
    const chatUrl = '/api/chats/' + chat.id;
    const editId = await upload(chatUrl, 'owner-edit.md', '# Owner v1\n');
    const prompt = await tabA.request<{ run: { id: string }; assistantMessage: { id: string } }>(
      'POST', chatUrl + '/messages', { text: 'Paused ACP produces a separate report [PERMISSION] [ARTIFACT]' },
    );
    expect(prompt.status).toBe(202);
    const firstRun = prompt.data.run.id;
    const approval = event(await waitRun(tabA, 'permission.requested', firstRun)) as
      { payload: { permission: { id: string } } };
    const addedId = await upload(chatUrl, 'owner-upload.md', '# User upload\n');
    const edited = await tabB.request('POST', '/api/files/' + editId + '/edit', {
      expectedRevision: 1, operations: [{ op: 'replace_source', content: '# Owner v2\n' }],
    });
    expect(edited.status).toBe(200);
    const approved = await tabA.request('POST', chatUrl + '/permissions/' + approval.payload.permission.id, { optionId: 'allow_once' });
    expect(approved.status).toBe(200);
    await waitRun(tabA, 'run.finished', firstRun);
    await vi.waitFor(() => expect(server.ctx.db.hasPendingWorkspaceHandoff(userId, chat.id)).toBe(false));

    expect(server.ctx.db.getArtifact(userId, addedId)).toMatchObject({
      source: 'attachment', runId: null, messageId: null, revision: 1,
    });
    expect(server.ctx.db.getArtifact(userId, editId)).toMatchObject({
      source: 'attachment', runId: null, messageId: null, revision: 2,
    });
    const authored = server.ctx.db.findArtifactByRelPath(userId, chat.id, 'summary.md');
    expect(authored).toMatchObject({ source: 'generated', runId: firstRun, messageId: prompt.data.assistantMessage.id, revision: 1 });
    const output = server.ctx.db.getMessage(userId, prompt.data.assistantMessage.id)?.artifactIds ?? [];
    expect(output).toContain(authored?.id);
    expect(output).not.toContain(addedId);
    expect(output).not.toContain(editId);
    expect((await tabB.request('GET', '/api/files/' + editId + '/revisions/2/content')).data).toBe('# Owner v2\n');
  } finally {
    tabA.closeWs();
    await server.cleanup();
  }
});

it('[W04] project refresh awaits a late background workspace projector without stopping native ACP', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  const { client, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  // Test-only wait at the projector boundary; normal actor operations remain
  // project refresh and chat submission over HTTP and agent notifications over ACP.
  const manager = server.ctx.acp as unknown as {
    syncBackgroundWorkspaceArtifacts(...args: unknown[]): Promise<Array<{ relPath: string | null; message: string }>>;
  };
  const real = manager.syncBackgroundWorkspaceArtifacts.bind(manager);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let signal!: () => void;
  const held = new Promise<void>((resolve) => { signal = resolve; });
  const probe = vi.spyOn(manager, 'syncBackgroundWorkspaceArtifacts').mockImplementation(async (...args) => {
    signal();
    await gate;
    return real(...args);
  });

  try {
    await client.connectWs();
    const project = await client.request<{ project: { id: string } }>('POST', '/api/projects', {
      name: 'Background refresh project', instructions: 'Original instructions',
    });
    expect(project.status).toBe(201);
    const created = await client.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', {
      projectId: project.data.project.id,
    });
    expect(created.status).toBe(201);
    const { id: chatId, workspaceDir } = created.data.chat;
    const chatUrl = '/api/chats/' + chatId;
    const run = await client.request<{ run: { id: string } }>('POST', chatUrl + '/messages', {
      text: 'Parent native reply [MULTI_TURN_BG] [GATED_CHILD] [ACCEPTANCE_LATE_PROJECT_ARTIFACT]',
    });
    expect(run.status).toBe(202);
    await waitRun(client, 'run.finished', run.data.run.id);
    await vi.waitFor(() => expect(server.ctx.db.hasPendingWorkspaceHandoff(userId, chatId)).toBe(false), { timeout: 4_000 });
    const sessionId = server.ctx.db.getChat(userId, chatId)?.acpSessionId;
    expect(sessionId).toBeTruthy();
    expect((await client.request('PATCH', '/api/projects/' + project.data.project.id, { instructions: 'New instructions' })).status).toBe(200);
    fs.writeFileSync(path.join(workspaceDir, '.acceptance-child-release'), '');
    await held;
    expect(server.ctx.acp.hasBackgroundWorkspaceProjection(userId, chatId)).toBe(true);
    expect(fs.readFileSync(path.join(workspaceDir, 'late-background-output.md'), 'utf8')).toBe('Late output\n');

    const refused = await client.request('POST', chatUrl + '/sync-project', {});
    expect(refused.status).toBe(409);
    expect(server.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(sessionId);
    expect(server.ctx.acp.hasLiveWorker(userId, chatId)).toBe(true);

    release();
    const late = await vi.waitFor(() => {
      expect(server.ctx.acp.hasChatWorkerActivity(userId, chatId)).toBe(false);
      const artifact = server.ctx.db.findArtifactByRelPath(userId, chatId, 'late-background-output.md');
      expect(artifact?.runId).toBe(run.data.run.id);
      return artifact!;
    }, { timeout: 4_000 });
    const refreshed = await client.request('POST', chatUrl + '/sync-project', {});
    expect(refreshed.status).toBe(200);
    expect(server.ctx.db.getArtifact(userId, late.id)?.runId).toBe(run.data.run.id);
    expect(server.ctx.db.getChat(userId, chatId)?.acpSessionId).toBeNull();
  } finally {
    release();
    probe.mockRestore();
    client.closeWs();
    await server.cleanup();
  }
});

it('[C07] late child workspace projection keeps same-chat overwrite queued and cancelable', async () => {
  const server = await createTestServer({ installDocRuntime: 'off', maxConcurrentAcp: 1, maxAcpPerUser: 1 });
  const { client, userId } = await registerAndSeedAgy(server, 'acceptance_acp', 'user:acceptance-acp@gmail.com');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let enter!: () => void;
  const held = new Promise<void>((resolve) => { enter = resolve; });
  const realIngest = server.ctx.artifactService.ingestWorkspaceFile.bind(server.ctx.artifactService);
  let oldRunId: string;
  const probe = vi.spyOn(server.ctx.artifactService, 'ingestWorkspaceFile').mockImplementation(async (params) => {
    if (params.runId === oldRunId && params.relPath === 'summary.md') {
      enter();
      await gate;
    }
    return realIngest(params);
  });
  try {
    await client.connectWs();
    const { data: { chat } } = await client.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', {});
    const { data: { chat: independent } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {});
    const chatUrl = '/api/chats/' + chat.id;
    const first = await client.request<{ run: { id: string } }>('POST', chatUrl + '/messages', {
      text: 'Let a child write a late report [MULTI_TURN_BG] [GATED_CHILD] [ACCEPTANCE_WORKSPACE_A]',
    });
    expect(first.status).toBe(202);
    oldRunId = first.data.run.id;
    const native = event(await waitRun(client, 'run.finished', oldRunId))!;
    await vi.waitFor(() => expect(server.ctx.db.hasPendingWorkspaceHandoff(userId, chat.id)).toBe(false));
    // The parent native turn is complete. Only the child ACP fixture writes A.
    fs.writeFileSync(path.join(chat.workspaceDir, '.acceptance-child-release'), '');
    await held;
    const cancelMe = await client.request<{ run: { id: string; status: string } }>('POST', chatUrl + '/messages', {
      text: 'This queued overwrite is cancelled before it can run [ARTIFACT] [ACCEPTANCE_WORKSPACE_B]',
    });
    expect(cancelMe.data.run.status).toBe('queued');
    const cancellation = await client.request('POST', chatUrl + '/runs/' + cancelMe.data.run.id + '/cancel', {});
    expect(cancellation.status).toBe(200);
    const cancelled = event(await waitRun(client, 'run.finished', cancelMe.data.run.id))!;
    expect(cancelled.payload?.run?.status).toBe('cancelled');

    const next = await client.request<{ run: { id: string; status: string }; assistantMessage: { id: string } }>(
      'POST', chatUrl + '/messages', { text: 'Rewrite same path [ARTIFACT] [ACCEPTANCE_WORKSPACE_B]' },
    );
    expect(next.data.run.status).toBe('queued');
    const other = await client.request<{ run: { id: string } }>(
      'POST', '/api/chats/' + independent.id + '/messages', { text: 'Independent chat still uses free ACP capacity' },
    );
    expect(other.status).toBe(202);
    await waitRun(client, 'run.finished', other.data.run.id);
    expect(fs.readFileSync(path.join(chat.workspaceDir, 'summary.md'), 'utf8')).toBe('# Workspace A\n');
    expect(server.ctx.db.getRun(userId, next.data.run.id)?.status).toBe('queued');
    release();

    await waitRun(client, 'run.finished', next.data.run.id);
    const artifact = await vi.waitFor(() => {
      const summary = server.ctx.db.findArtifactByRelPath(userId, chat.id, 'summary.md');
      expect(summary).toMatchObject({ revision: 2, messageId: next.data.assistantMessage.id, runId: next.data.run.id });
      return summary!;
    });
    expect(server.ctx.db.getMessage(userId, native.payload!.message!.id)?.artifactIds).toContain(artifact.id);
    expect(client.wsFrames.some((frame) => event(frame)?.type === 'run.started' && event(frame)?.runId === cancelMe.data.run.id)).toBe(false);
    for (const [revision, content] of [[1, '# Workspace A\n'], [2, '# Workspace B\n']] as const) {
      const saved = await client.request<string>('GET', `/api/files/${artifact.id}/revisions/${revision}/content`);
      expect(saved.status).toBe(200);
      expect(saved.data).toBe(content);
    }
  } finally {
    release();
    probe.mockRestore();
    client.closeWs();
    await server.cleanup();
  }
});

it('[C07] a projector admitted during worker preparation fences the next native prompt and cancellation', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  const { client, userId } = await registerAndSeedAgy(server, 'acceptance_preflight', 'user:acceptance-preflight@gmail.com');
  const latch = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => { open = resolve; });
    return { open, closed };
  };
  const preparation = latch();
  const preparationStarted = latch();
  const ingestion = latch();
  const ingestionStarted = latch();
  const fenceReached = latch();
  type ManagerProbe = {
    getOrStartWorker(...args: unknown[]): Promise<unknown>;
    waitForBackgroundWorkspaceProjection(...args: unknown[]): Promise<void>;
  };
  const manager = server.ctx.acp as unknown as ManagerProbe;
  const realGet = manager.getOrStartWorker.bind(manager);
  const realFence = manager.waitForBackgroundWorkspaceProjection.bind(manager);
  const realIngest = server.ctx.artifactService.ingestWorkspaceFile.bind(server.ctx.artifactService);
  let oldRunId = '';
  const getProbe = vi.spyOn(manager, 'getOrStartWorker');
  const fenceProbe = vi.spyOn(manager, 'waitForBackgroundWorkspaceProjection').mockImplementation((...args) => {
    fenceReached.open();
    return realFence(...args);
  });
  const ingestProbe = vi.spyOn(server.ctx.artifactService, 'ingestWorkspaceFile').mockImplementation(async (args) => {
    if (args.runId === oldRunId && args.relPath === 'summary.md') {
      ingestionStarted.open();
      await ingestion.closed;
    }
    return realIngest(args);
  });

  try {
    await client.connectWs();
    const { data: { chat } } = await client.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', {});
    const chatUrl = '/api/chats/' + chat.id;
    const { data: parent } = await client.request<{ run: { id: string }; assistantMessage: { id: string } }>(
      'POST', chatUrl + '/messages', { text: 'Child writes old report [MULTI_TURN_BG] [GATED_CHILD] [ACCEPTANCE_WORKSPACE_A]' },
    );
    oldRunId = parent.run.id;
    await waitRun(client, 'run.finished', oldRunId);
    await vi.waitFor(() => expect(server.ctx.db.hasPendingWorkspaceHandoff(userId, chat.id)).toBe(false));
    getProbe.mockImplementationOnce(async (...args) => {
      preparationStarted.open();
      await preparation.closed;
      return realGet(...args);
    });
    const next = await client.request<{ run: { id: string } }>('POST', chatUrl + '/messages', {
      text: 'This reserved command must not reach ACP [ARTIFACT] [ACCEPTANCE_WORKSPACE_B]',
    });
    await preparationStarted.closed;
    await waitRun(client, 'run.started', next.data.run.id);

    fs.writeFileSync(path.join(chat.workspaceDir, '.acceptance-child-release'), '');
    await ingestionStarted.closed;
    preparation.open();
    await fenceReached.closed;
    expect(fs.readFileSync(path.join(chat.workspaceDir, 'summary.md'), 'utf8')).toBe('# Workspace A\n');
    const cancelled = await client.request('POST', chatUrl + '/runs/' + next.data.run.id + '/cancel', {});
    expect(cancelled.status).toBe(200);
    expect(event(await waitRun(client, 'run.finished', next.data.run.id))?.payload?.run?.status).toBe('cancelled');
    expect(fs.readFileSync(path.join(chat.workspaceDir, 'summary.md'), 'utf8')).toBe('# Workspace A\n');

    const replay = await client.request<{ run: { id: string; status: string } }>('POST', chatUrl + '/messages', {
      text: 'Rewrite after the older artifact is saved [ARTIFACT] [ACCEPTANCE_WORKSPACE_B]',
    });
    expect(replay.data.run.status).toBe('queued');
    ingestion.open();
    await waitRun(client, 'run.finished', replay.data.run.id);
    const artifact = await vi.waitFor(() => {
      const summary = server.ctx.db.findArtifactByRelPath(userId, chat.id, 'summary.md');
      expect(summary).toMatchObject({ revision: 2, runId: replay.data.run.id });
      return summary!;
    });
    expect(server.ctx.db.getMessage(userId, parent.assistantMessage.id)?.artifactIds).toContain(artifact.id);
    const old = await client.request<string>('GET', `/api/files/${artifact.id}/revisions/1/content`);
    expect(old.status).toBe(200);
    expect(old.data).toBe('# Workspace A\n');
  } finally {
    preparation.open();
    ingestion.open();
    getProbe.mockRestore();
    fenceProbe.mockRestore();
    ingestProbe.mockRestore();
    client.closeWs();
    await server.cleanup();
  }
});
