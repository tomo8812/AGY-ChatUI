import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { createApp, type AppContext } from '../src/app.js';
import { OPENUI_ACP_STREAM_CHUNKS, OPENUI_ACP_STREAM_PROMPT } from './fixtures/openui-acp-stream.js';
import { seedAuthenticatedMockProfile } from './helpers/test-harness.js';

let ctx: AppContext, root: string, userId: string, chatId: string;
const cookies = new Map<string, string>();
const cookie = () => [...cookies].map(([k, v]) => k + '=' + v).join('; ');
const sockets: WebSocket[] = [];
async function request(method: 'GET'|'POST', url: string, payload?: Record<string, unknown>) {
  const headers: Record<string, string> = { host: 'localhost', cookie: cookie() };
  const csrf = cookies.get('agy_chat_csrf');
  if (csrf) headers['x-csrf-token'] = decodeURIComponent(csrf);
  const res = await ctx.app.inject({ method, url, headers, payload });
  for (const item of res.cookies) cookies.set(item.name, item.value);
  return { status: res.statusCode, body: res.json() };
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-site-turn-'));
  cookies.clear();
  ctx = await createApp({ nodeEnv: 'test', agyMode: 'mock', dataRoot: root, dbPath: path.join(root,'test.sqlite'),
    allowPublicSignup: true, secureCookies: 'never', installDocRuntime: 'off',
    builtinSkillsDir: path.join(root, 'empty-skills'), docRuntimeDir: path.join(root,'empty-runtime') });
  const reg = await request('POST', '/api/auth/register', { username:'site_user', displayName:'Site', password:'test-password-ok' });
  expect(reg.status).toBe(201);
  userId = reg.body.user.id;
  seedAuthenticatedMockProfile(ctx, userId);
  const created = await request('POST', '/api/chats', { title:'Follow-up contract' });
  expect(created.status).toBe(201);
  chatId = created.body.chat.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const ws of sockets.splice(0)) ws.terminate();
  try { await ctx?.shutdown(); } finally { fs.rmSync(root, { recursive:true, force:true }); }
});

it('keeps paired messages and the next stop target in submission order even within one clock tick', async () => {
  ctx.scheduler.stopScheduling(); // An occupied slot is immaterial to the ordering of queued turns.
  const now = Date.now();
  vi.spyOn(Date,'now').mockReturnValue(now);
  let n=10000;
  vi.spyOn(crypto,'randomUUID').mockImplementation(() => `ffffffff-ffff-4fff-8fff-${String(n--).padStart(12,'0')}`);
  const turns = ['action-1','action-2','action-3','composer'].map((clientMessageId) =>
    ctx.scheduler.enqueueTurn({ userId, chatId, attachments:[], clientMessageId, userText:'同じ内容' }));
  // The unchanged Sites bundle uses a strict createdAt > runCreatedAt check
  // to dismiss a stop notice only for a subsequent assistant turn.
  for (const [index, stopped] of turns.entries()) {
    const newer = turns.filter(candidate => candidate.run.id !== stopped.run.id &&
      candidate.assistantMessage.createdAt > stopped.run.createdAt).map(t => t.run.id);
    expect.soft(newer).toEqual(turns.slice(index + 1).map(t => t.run.id));
  }
  const first = turns[0].run.id;
  expect.soft(ctx.db.listMessages(userId,chatId).map(m => m.id)).toEqual(turns.flatMap(t => [t.userMessage.id, t.assistantMessage.id]));
  expect.soft(ctx.db.getActiveRunForChat(userId,chatId)?.id).toBe(first);
  // The history search should show the latest matching row, not a lexical UUID winner.
  ctx.db.updateMessage(userId, turns[3].assistantMessage.id, { contentText:'同じ内容の最新回答' });
  expect.soft(ctx.db.listChats(userId, { search:'同じ内容' })[0]?.searchSnippet).toBe('同じ内容の最新回答');
  const snap = ctx.db.getSyncSnapshot(userId,chatId);
  expect.soft(snap.activeChatDetail?.activeRun?.id).toBe(first);
  expect.soft(snap.chats.find(c => c.id === chatId)?.activeRun?.id).toBe(first);
  // R4's message merge checks updatedAt before terminal status.
  const later = turns[3];
  await ctx.scheduler.cancelRun(userId, chatId, later.run.id);
  const cancelled = ctx.db.getMessage(userId, later.assistantMessage.id)!;
  expect(cancelled.status).toBe('cancelled');
  expect(cancelled.updatedAt).toBeGreaterThanOrEqual(later.assistantMessage.updatedAt);
});

type EventRow = { kind: string; event?: { type: string; runId: string; userSeq?: number; payload: {
  field?: string; chunk?: string; offset?: number; nextActiveRun?: { id: string }|null; message?:{contentText:string} } };
  latestUserSeq?: number; events?: {type:string;runId:string;userSeq:number}[] };
async function openSocket(cursor: number) {
  const frames: EventRow[] = [];
  sockets.push(await ctx.app.injectWS('/api/ws?sinceUserSeq='+cursor+'&clientId=site-tab',
    { headers: { host:'localhost', cookie: cookie() } },
    { onInit(ws){ ws.on('message', raw => frames.push(JSON.parse(String(raw)))); } }));
  await vi.waitFor(() => expect(frames[0]?.kind).toBe('hello'));
  return frames;
}

it('accepts independent action/composer follow-ups, deduplicates retries, cancels the selected run and replays completed turns', async () => {
  const base = '/api/chats/'+chatId;
  const submit = (clientMessageId: string, text: string) =>
    request('POST',base+'/messages',{ clientMessageId, text, attachmentIds:[] });
  const frames = await openSocket(0);
  const since = frames[0].latestUserSeq!;
  const input = [OPENUI_ACP_STREAM_PROMPT,'詳しく説明して','詳しく説明して','  こんにちは！🎋  '];
  const turns = [];
  for (const [i,text] of input.entries()) {
    const sent = await submit('site-'+i,text);
    expect(sent.status).toBe(202);
    expect(sent.body.userMessage.contentText).toBe(text);
    turns.push(sent.body.run.id as string);
  }
  const retry = await submit('site-2',input[2]);
  expect(retry.status).toBe(200);
  expect(retry.body).toMatchObject({ deduplicated:true, run:{ id:turns[2] } });
  expect((await request('GET',base+'/messages/site-2/receipt')).body.receipt.run.id).toBe(turns[2]);

  const cancelled = await request('POST',base+'/runs/'+turns[1]+'/cancel');
  expect(cancelled.body.run.status).toBe('cancelled');
  expect((await request('GET',base+'/runs/'+turns[1])).body.run.status).toBe('cancelled');
  // Let native ACP begin before cancelling the active run. Its terminal event, not the HTTP ack, is authoritative.
  await vi.waitFor(() => expect(frames.some(f=>f.event?.runId===turns[0] && f.event.type==='run.delta' && f.event.payload.field==='content')).toBe(true),{timeout:12000});
  expect((await request('POST',base+'/runs/'+turns[0]+'/cancel')).status).toBe(200);
  await vi.waitFor(() => expect(frames.some(f=>f.event?.runId===turns[3] && f.event.type==='run.finished')).toBe(true),{timeout:16000});
  expect(turns.map(id => ctx.db.getRun(userId,id)?.status)).toEqual(['cancelled','cancelled','completed','completed']);
  expect(ctx.db.getMessage(userId,ctx.db.getRun(userId,turns[0])!.assistantMessageId)?.contentText).toBe(OPENUI_ACP_STREAM_CHUNKS[0]);
  for (const i of [2,3]) {
    const rows=frames.filter(f=>f.kind==='ephemeral' && f.event?.runId===turns[i] && f.event.type==='run.delta' && f.event.payload.field==='content');
    let content='';
    for (const row of rows) {
      expect(row.event!.payload.offset).toBe(content.length);
      content+=row.event!.payload.chunk;
    }
    const finished = frames.find(f=>f.event?.runId===turns[i] && f.event.type==='run.finished');
    expect(content.length).toBeGreaterThan(0);
    expect(finished?.event?.payload.message?.contentText).toBe(content);
    expect(ctx.db.getMessage(userId,ctx.db.getRun(userId,turns[i])!.assistantMessageId)?.contentText).toBe(content);
  }
  expect(ctx.db.listMessages(userId,chatId).filter(m=>m.role==='user').map(m=>m.contentText)).toEqual(input);
  const replay = (await openSocket(since))[0].events!;
  expect(replay.map(e=>e.userSeq)).toEqual(frames.filter(f=>f.kind==='event').map(f=>f.event!.userSeq));
  expect(replay.filter(e=>e.type==='run.started').map(e=>e.runId)).toEqual([turns[0],turns[2],turns[3]]);
});
