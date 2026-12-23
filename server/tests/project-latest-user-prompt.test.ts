import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { ChatRecord, MessageRecord } from '../src/types.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

it('projects only the latest sent user text in the authenticated project list', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const alice = await registerAndSeedAgy(server, 'alice_prompt');
    const bob = await registerAndSeedAgy(server, 'bob_prompt');
    const project = async (name: string) => {
      const result = await alice.client.request<{ project: {id:string} }>('POST','/api/projects',{name});
      expect(result.status).toBe(201);
      return result.data.project.id;
    };
    const first = await project('first'), second = await project('second');
    const create = async (projectId: string, title: string) => {
      const result = await alice.client.request<{chat:ChatRecord}>('POST','/api/chats',{projectId,title});
      expect(result.status).toBe(201);
      return result.data.chat.id;
    };
    const one = await create(first,'既存タイトル'), blank = await create(first,'添付のみ'), empty = await create(first,'未送信');
    const two = await create(second,'別のプロジェクト');
    const write = (chatId: string, role: MessageRecord['role'], contentText: string, createdAt = 1234) =>
      server.ctx.db.createMessage({id:randomUUID(),userId:alice.userId,chatId,role,contentText,createdAt,status:'completed'});
    const list = async (projectId?: string, owner=alice) => {
      const result = await owner.client.request<{chats:ChatRecord[]}>('GET','/api/chats'+
        (projectId ? '?'+new URLSearchParams({projectId}) : ''));
      expect(result.status).toBe(200); return result.data.chats;
    };
    const text = 'これはユーザーの最新の本文です。\n'+'この長い行は保存時に切らない。'.repeat(35);
    write(one,'user','以前'); write(one,'user',text);
    write(one,'assistant','代わりに表示しない');write(one,'system','代わりに表示しない');
    write(blank,'user','前の本文');write(blank,'user','');
    write(two,'user','別プロジェクトの内容');
    const scoped = await list(first);
    expect(scoped.map(r=>r.id).sort()).toEqual([one,blank].sort());
    expect(scoped.find(r=>r.id===one)).toMatchObject({title:'既存タイトル',latestUserPrompt:text});
    expect(scoped.find(r=>r.id===blank)?.latestUserPrompt).toBe('');
    expect(scoped.find(r=>r.id===empty)).toBeUndefined();
    expect((await list(second)).map(r=>r.latestUserPrompt)).toEqual(['別プロジェクトの内容']);
    const search = async (text: string, projectId: string) =>
      (await alice.client.request<{chats:ChatRecord[]}>('GET','/api/chats?'+new URLSearchParams({projectId,search:text}))).data.chats;
    expect(await search('別プロジェクトの内容',first)).toEqual([]);
    expect((await search('別プロジェクトの内容',second)).map(({id})=>id)).toEqual([two]);
    expect((await search('代わりに表示しない',first))[0]).not.toHaveProperty('latestUserPrompt');
    expect(await list(first,bob)).toEqual([]);
    for (const row of await list()) expect(row).not.toHaveProperty('latestUserPrompt');
    const long = '🚲'.repeat(48_000);
    const longRow = write(one,'user',long,1235);
    expect((await list(first)).find(r=>r.id===one)?.latestUserPrompt).toBe('🚲'.repeat(1024)+'…');
    expect(server.ctx.db.getMessage(alice.userId,longRow.id)?.contentText).toBe(long);
    write(one,'user','次の送信',1236);
    expect((await list(first)).find(r=>r.id===one)?.latestUserPrompt).toBe('次の送信');
    await alice.client.connectWs();
    vi.spyOn(server.ctx.mcpService,'bindBuiltinArtifactServer').mockRejectedValue(new Error('fixture readiness not met'));
    // The readiness failure preserves the just-created local chat in the 503.
    const failedCreate = await alice.client.request<{chat:ChatRecord}>('POST','/api/chats',
      {projectId:first,title:'未送信復元の動作試験'});
    expect(failedCreate.status).toBe(503);
    const recovered = failedCreate.data.chat.id;
    write(recovered,'user','既に送信できた本文');
    const urls = { current: '/api/chats/'+recovered+'/messages', listing: '/api/chats?'+new URLSearchParams({projectId:first}) };
    const failure = await alice.client.request<{run:{id:string};userMessage:MessageRecord}>('POST',urls.current,
      {text:'入力欄へ戻る未送信',clientMessageId:'unsent'});
    expect(failure.status).toBe(202);
    const event = await alice.client.waitForFrame((frame) => {
      const envelope = frame.event as { type?: string; runId?: string } | undefined;
      return frame.kind === 'event' && envelope?.type === 'run.finished' && envelope.runId === failure.data.run.id;
    });
    expect(event.event).toMatchObject({payload:{unsentInput:{text:'入力欄へ戻る未送信'}}});
    const after = await alice.client.request<{chats:ChatRecord[]}>('GET',urls.listing);
    expect(after.headers.get('cache-control')).toBe('private, no-store');
    expect(after.data.chats.find(r=>r.id===recovered)?.latestUserPrompt).toBe('既に送信できた本文');
    expect(server.ctx.db.getMessage(alice.userId,failure.data.userMessage.id)?.contentText).toBe('入力欄へ戻る未送信');
  } finally {
    vi.restoreAllMocks();
    await server.cleanup();
  }
});
