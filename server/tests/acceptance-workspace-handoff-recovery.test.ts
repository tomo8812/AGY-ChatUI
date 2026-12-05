import { randomUUID } from 'node:crypto';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { TestApiClient } from './helpers/test-harness.js';

type Artifact = { id: string; relPath: string; revision: number; messageId: string; runId: string };
type Detail = {
  messages: Array<{ id: string; role: string; contentText: string; status: string; artifactIds: string[] }>;
  artifacts: Artifact[];
};
type Marker = { type: 'ready'; baseUrl: string } | {
  type: 'paused'; adopted: Array<Pick<Artifact, 'id' | 'relPath' | 'revision'>>; nextPath: string;
};

function startProcess(dataRoot: string, pauseAfter: number) {
  const filename = fileURLToPath(new URL('./fixtures/workspace-handoff-server.ts', import.meta.url));
  const child = fork(filename, [dataRoot, String(pauseAfter)], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const seen: Marker[] = [];
  child.on('message', (marker: Marker) => { seen.push(marker); });

  function waitMarker<T extends Marker['type']>(type: T): Promise<Extract<Marker, { type: T }>> {
    const existing = seen.find((marker) => marker.type === type);
    if (existing) return Promise.resolve(existing as Extract<Marker, { type: T }>);
    return new Promise((resolve, reject) => {
      function clean() {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
      }
      function onMessage(marker: Marker) {
        if (marker.type !== type) return;
        clean();
        resolve(marker as Extract<Marker, { type: T }>);
      }
      function onExit() {
        clean();
        reject(new Error(`Server exited before ${type}: ${stderr}`));
      }
      const timer = setTimeout(() => {
        clean();
        reject(new Error(`Server did not send ${type}: ${stderr}`));
      }, 12_000);
      child.on('message', onMessage);
      child.once('exit', onExit);
    });
  }
  return { child, waitMarker };
}

async function stop(child: ChildProcess | undefined, signal: NodeJS.Signals) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit');
  child.kill(signal);
  await exit;
}

async function login(baseUrl: string) {
  const client = new TestApiClient(baseUrl);
  expect((await client.request('POST', '/api/auth/login', { username: 'acceptance_crash', password: 'password123' })).status).toBe(200);
  return client;
}

function finished(client: TestApiClient, id: string) {
  return client.waitForFrame((frame) => {
    const e = frame.kind === 'event' ? frame.event as { type: string; runId: string } : null;
    return e?.type === 'run.finished' && e.runId === id;
  }, 10_000);
}

for (const pauseAfter of [0, 1]) {
  it(`[C12] recovers a native-completed workspace after abrupt process death with ${pauseAfter} adopted files`, async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-crash-acceptance-'));
    const initial = startProcess(dataRoot, pauseAfter);
    let restarted: ReturnType<typeof startProcess> | undefined;
    let before: TestApiClient | undefined;
    let after: TestApiClient | undefined;
    try {
      before = await login((await initial.waitMarker('ready')).baseUrl);
      const initialSocket = await before.connectWs({ clientId: 'pre-crash-actor' });
      const created = await before.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Crash acceptance' });
      expect(created.status).toBe(201);
      const chatUrl = '/api/chats/' + created.data.chat.id;
      const firstRequest = await before.request<{ run: { id: string }; assistantMessage: { id: string } }>(
        'POST', chatUrl + '/messages', { text: 'Original report [ARTIFACT] [ACCEPTANCE_WORKSPACE_A]' },
      );
      expect(firstRequest.status).toBe(202);
      const { run: { id: firstRunId }, assistantMessage: { id: firstMessageId } } = firstRequest.data;
      const nativeCompletion = await finished(before, firstRunId);
      expect(nativeCompletion.event).toMatchObject({ payload: { run: { status: 'completed', stopReason: 'end_turn' } } });
      const paused = await initial.waitMarker('paused');
      expect(paused.adopted).toHaveLength(pauseAfter);

      await stop(initial.child, 'SIGKILL');
      before.closeWs();
      restarted = startProcess(dataRoot, -1);
      after = await login((await restarted.waitMarker('ready')).baseUrl);
      const replay = await after.connectWs({ clientId: 'post-crash-actor', sinceSeq: Number(initialSocket.latestSeq) });
      const replayed = (replay.events as Array<{ type: string; runId: string }>).filter((e) =>
        e.type === 'run.finished' && e.runId === firstRunId);
      expect(replayed).toHaveLength(1);
      expect(replayed[0]).toMatchObject({ payload: { run: { status: 'completed', stopReason: 'end_turn' } } });
      const recovered = await after.request<Detail>('GET', chatUrl);
      expect(recovered.status).toBe(200);
      expect(recovered.data.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(recovered.data.messages[1]).toMatchObject({ id: firstMessageId, status: 'completed' });
      expect(recovered.data.artifacts.map((a) => a.relPath).sort()).toEqual(['metrics.csv', 'summary.md', 'widget.html']);
      const oldRevision = recovered.data.artifacts.find((a) => a.relPath === 'summary.md')!;
      expect(oldRevision).toMatchObject({ revision: 1, messageId: firstMessageId, runId: firstRunId });
      expect(new Set(recovered.data.messages[1].artifactIds)).toEqual(new Set(recovered.data.artifacts.map((a) => a.id)));
      for (const old of paused.adopted) {
        expect(recovered.data.artifacts.find((a) => a.relPath === old.relPath)).toMatchObject(old);
      }

      const second = await after.request<{ run: { id: string }; assistantMessage: { id: string } }>(
        'POST', chatUrl + '/messages', { text: 'Subsequent report [ARTIFACT] [ACCEPTANCE_WORKSPACE_B]' },
      );
      expect(second.status).toBe(202);
      await finished(after, second.data.run.id);
      await after.waitForFrame((frame) => {
        const e = frame.kind === 'event' ? frame.event as { type: string; runId: string; payload?: { message?: { artifactIds: string[] } } } : null;
        return e?.type === 'message.updated' && e.runId === second.data.run.id &&
          Boolean(e.payload?.message?.artifactIds.includes(oldRevision.id));
      }, 10_000);
      const updated = await after.request<Detail>('GET', chatUrl);
      expect(updated.data.messages.filter((m) => m.role === 'user')).toHaveLength(2);
      expect(updated.data.artifacts.find((a) => a.relPath === 'summary.md')).toMatchObject({
        id: oldRevision.id, revision: 2, messageId: second.data.assistantMessage.id, runId: second.data.run.id,
      });
      for (const [rev, content] of [[1, '# Workspace A\n'], [2, '# Workspace B\n']] as const) {
        const file = await after.request<string>('GET', `/api/files/${oldRevision.id}/revisions/${rev}/content`);
        expect(file.status).toBe(200);
        expect(file.data).toBe(content);
      }
    } finally {
      before?.closeWs();
      after?.closeWs();
      await stop(initial.child, 'SIGKILL');
      await stop(restarted?.child, 'SIGKILL');
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  }, 30_000);
}


it('[T01] a scheduled prompt already received by ACP is never redelivered after SIGKILL', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(),'agy-scheduled-crash-'));
  const initial = startProcess(dataRoot,99);
  let restarted: ReturnType<typeof startProcess> | undefined;
  try {
    const before = await login((await initial.waitMarker('ready')).baseUrl);
    const created = await before.request<{chat:{id:string;workspaceDir:string}}>('POST','/api/chats',{title:'再起動'});
    expect(created.status).toBe(201);
    const {id:chatId,workspaceDir}=created.data.chat;
    const id=randomUUID(), text='受領後に停止 [WAKE_CRASH_PROBE] [PERMISSION]';
    const request={clientTaskId:id,chatId,text,executeAt:Date.now()+1000};
    expect((await before.request('POST','/api/task-wakes',request)).status).toBe(201);
    type View = {tasks:Array<{id:string;runId:string;status:string;runStatus:string;errorMessage?:string}>};
    const read = async(c:TestApiClient) => (await c.request<View>('GET','/api/task-wakes')).data.tasks.find(t=>t.id===id)!;
    await expect.poll(async()=>(await read(before)).runStatus,{timeout:8000}).toBe('awaiting_permission');
    const runId=(await read(before)).runId;
    const nativeReceipt=path.join(workspaceDir,'.wake-native-receipts');
    expect(fs.readFileSync(nativeReceipt,'utf8')).toBe('received\n');
    await stop(initial.child,'SIGKILL');
    restarted=startProcess(dataRoot,-1);
    const after=await login((await restarted.waitMarker('ready')).baseUrl);
    expect(await read(after)).toMatchObject({runId,status:'admitted',runStatus:'error',errorMessage:expect.stringContaining('再起動')});
    expect((await after.request('POST','/api/task-wakes',request)).status).toBe(200);
    const barrier=randomUUID();
    expect((await after.request('POST','/api/task-wakes',{clientTaskId:barrier,chatId,text:'再起動後の新規予約',executeAt:Date.now()+500})).status).toBe(201);
    await expect.poll(async()=>(await after.request<View>('GET','/api/task-wakes')).data.tasks.find(t=>t.id===barrier)?.runStatus,{timeout:12000}).toBe('completed');
    const chat=(await after.request<Detail>('GET','/api/chats/'+chatId)).data;
    expect(chat.messages.filter(m=>m.role==='user').map(m=>m.contentText)).toEqual([text,'再起動後の新規予約']);
    expect(fs.readFileSync(nativeReceipt,'utf8')).toBe('received\n');
  } finally {
    await stop(initial.child,'SIGKILL');
    await stop(restarted?.child,'SIGKILL');
    fs.rmSync(dataRoot,{recursive:true,force:true});
  }
},30000);
