import fs from 'node:fs';
import crypto from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { TaskWakes, WAKE_GRACE_MS } from '../src/tasks/task-wakes.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(r => { release=r; });
  return { wait, release };
}
const setup = async () => {
  const app=await createTestServer({installDocRuntime:'off',maxConcurrentAcp:1,maxAcpPerUser:1});
  const {client,userId}=await registerAndSeedAgy(app,'wakes_fences');
  const chat=(await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'予約の確認'})).data.chat;
  app.ctx.taskWakes.stop();
  return {app,client,userId,chat};
};

it.each(['cancel','expire','stop'] as const)('a wake held in preparation obeys %s and leaves no native receipt',async action=>{
  const {app,userId,chat}=await setup();
  const entered=gate(), resume=gate();
  let now=Date.now();
  const wakes=new TaskWakes(app.ctx,()=>now,async (_env,_u,_c,signal)=>{
    entered.release();
    await Promise.race([resume.wait,new Promise<void>((_,reject)=>signal!.addEventListener('abort',()=>reject(signal!.reason),{once:true}))]);
  });
  try {
    const d=wakes.create(userId,{clientTaskId:crypto.randomUUID(),chatId:chat.id,text:'  予約テスト  ',executeAt:now+1}).task;
    now++;
    wakes.start(); await entered.wait;
    if (action==='cancel') wakes.cancel(userId,d.id);
    if (action==='expire') now+=WAKE_GRACE_MS+1;
    if (action==='stop') wakes.stop(); else resume.release();
    await wakes.drain();
    expect(wakes.get(userId,d.id)).toMatchObject({
      status:action==='cancel'?'cancelled':action==='stop'?'pending':'expired',runId:null
    });
    expect(app.ctx.db.listMessages(userId,chat.id)).toHaveLength(0);
  } finally { resume.release(); wakes.stop(); await wakes.drain(); await app.cleanup(); }
});

it('expired server downtime never starts readiness and a failed atomic receipt leaves zero run/message/event',async()=>{
  const {app,userId,chat}=await setup();
  let now=Date.now();
  const prepare=vi.fn(async()=>{});
  const wakes=new TaskWakes(app.ctx,()=>now,prepare);
  try {
    const overdue=wakes.create(userId,{clientTaskId:crypto.randomUUID(),chatId:chat.id,text:'失効済み',executeAt:now+1}).task;
    now+=WAKE_GRACE_MS+2;
    wakes.start();
    await vi.waitFor(()=>expect(wakes.get(userId,overdue.id)?.status).toBe('expired'));
    expect(prepare).not.toHaveBeenCalled();
    wakes.stop();
    const d=wakes.create(userId,{clientTaskId:crypto.randomUUID(),chatId:chat.id,text:'受領保存失敗',executeAt:now+1}).task;
    const seq=app.ctx.db.getLatestUserSyncSeq(userId);
    app.ctx.db.db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE OF run_id ON task_wakes BEGIN SELECT RAISE(ABORT,'private-target-path'); END;");
    now++; wakes.start();
    await vi.waitFor(()=>expect(wakes.get(userId,d.id)?.status).toBe('needs_attention'));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(wakes.get(userId,d.id)?.errorMessage).not.toContain('private-target-path');
    expect(app.ctx.db.listMessages(userId,chat.id)).toHaveLength(0);
    expect(app.ctx.db.getLatestUserSyncSeq(userId)).toBe(seq);
    expect(app.ctx.db.db.prepare('SELECT count(*) AS n FROM runs').get()?.n).toBe(0);
  } finally { wakes.stop(); await wakes.drain(); await app.cleanup(); }
});

it.each(['account','expiry','early','project'] as const)('an admitted wake queued behind a real native approval rechecks %s before native dispatch',async change=>{
  const {app,userId,client,chat}=await setup();
  let now=Date.now();
  const wakes=new TaskWakes(app.ctx,()=>now);
  try {
    let projectId:string|undefined;
    if (change==='project') {
      const result=await client.request<{project:{id:string}}>('POST','/api/projects',{name:'予約スコープ'});
      expect(result.status).toBe(201);
      projectId=result.data.project.id;
      app.ctx.db.db.prepare('UPDATE chats SET project_id=?,project_context_version=1 WHERE id=?').run(projectId,chat.id);
    }
    const held=await client.request<{run:{id:string}}>('POST','/api/chats/'+chat.id+'/messages',{text:'待機 [PERMISSION]'});
    expect(held.status).toBe(202);
    await vi.waitFor(()=>expect(app.ctx.db.getRun(userId,held.data.run.id)?.status).toBe('awaiting_permission'),{timeout:8000});
    const d=wakes.create(userId,{clientTaskId:crypto.randomUUID(),chatId:chat.id,text:'予約の本文は送らないでください',executeAt:now+1}).task;
    now++; wakes.start();
    await vi.waitFor(()=>expect(wakes.get(userId,d.id)?.runStatus).toBe('queued'));
    const execute=vi.spyOn(app.ctx.acp,'executeTurn');
    if (change==='account') app.ctx.db.updateAgyProfile(userId,{accountLabel:'rebound',authStatus:'authenticated'});
    if (change==='expiry') now+=WAKE_GRACE_MS+1;
    if (change==='early') now-=10_000;
    if (change==='project') app.ctx.db.deleteProject(userId,projectId!);
    await client.request('POST','/api/chats/'+chat.id+'/runs/'+held.data.run.id+'/cancel',{});
    await vi.waitFor(()=>expect(wakes.get(userId,d.id)?.runStatus).toBe('error'),{timeout:10000});
    expect(wakes.get(userId,d.id)?.status).toBe(change==='expiry'?'expired':'needs_attention');
    expect(execute).not.toHaveBeenCalled();
    expect(app.ctx.db.listMessages(userId,chat.id).find(m=>m.contentText===d.text)?.status).toBe('error');
  } finally { wakes.stop(); await wakes.drain(); await app.cleanup(); }
});



it('[T01] shutdown joins an admitted wake starting a real child and never sends its prompt after stop',async()=>{
  const {app,userId,chat}=await setup();
  const record=app.ctx.db.getChat(userId,chat.id)!;
  await app.ctx.acp.stopChatWorker(userId,chat.id);
  app.ctx.db.updateChat(userId,chat.id,{acpSessionId:null});
  const hold=record.workspaceDir+'/.wake-hold-session-start';
  const pidFile=record.workspaceDir+'/.wake-starting-pid';
  fs.writeFileSync(hold,'');
  const acp=app.ctx.acp as unknown as {closing:boolean;workers:Map<string,unknown>;connecting:Map<string,Promise<unknown>>};
  let finish:Promise<void>|undefined;
  try {
    app.ctx.taskWakes.start();
    const {task}=app.ctx.taskWakes.create(userId,{clientTaskId:crypto.randomUUID(),chatId:chat.id,text:'[WAKE_CRASH_PROBE] shutdown',executeAt:Date.now()+100});
    // The real child is inside native session/new: not published in workers yet.
    await vi.waitFor(()=>expect(fs.existsSync(pidFile)).toBe(true),{timeout:10000});
    const pid=Number(fs.readFileSync(pidFile,'utf8'));
    expect(acp.workers.size).toBe(0);
    expect(app.ctx.taskWakes.get(userId,task.id)?.status).toBe('admitted');
    let done=false;
    finish=app.ctx.shutdown().then(()=>{done=true;});
    await vi.waitFor(()=>expect(acp.closing).toBe(true));
    expect(done).toBe(false);
    expect(acp.connecting.size).toBe(1);
    fs.unlinkSync(hold);
    await finish;
    expect(acp.workers.size).toBe(0);
    expect(acp.connecting.size).toBe(0);
    await vi.waitFor(()=>expect(()=>process.kill(pid,0)).toThrowError(/ESRCH/));
    expect(fs.existsSync(record.workspaceDir+'/.wake-native-receipts')).toBe(false);
  } finally {
    if(fs.existsSync(hold)) fs.unlinkSync(hold);
    if (finish) { await finish; fs.rmSync(app.dataRoot,{recursive:true,force:true}); } else await app.cleanup();
  }
});

it('a real disconnect invalidates a wake before awaited native cleanup',async()=>{
  const {app,userId,chat,client}=await setup();
  const resume=gate(), entered=gate();
  const original=app.ctx.acp.stopAllForUser.bind(app.ctx.acp);
  vi.spyOn(app.ctx.acp,'stopAllForUser').mockImplementation(async u=>{entered.release(); await resume.wait; return original(u);});
  let now=Date.now();
  const wakes=new TaskWakes(app.ctx,()=>now);
  try {
    const d=wakes.create(userId,{clientTaskId:crypto.randomUUID(),chatId:chat.id,text:'予約済み',executeAt:now+1}).task;
    const disconnect=client.request('POST','/api/agy/disconnect',{});
    await entered.wait;
    const activeGeneration=app.ctx.db.getAgyProfile(userId)?.updatedAt;
    for (const [url,body] of [
      ['/api/agy/login/start',{}],
      ['/api/agy/api-key',{apiKey:'mock-concurrent-key'}],
      ['/api/agy/disconnect',{}],
    ] as const) {
      const response=await client.request('POST',url,body);
      expect(response).toMatchObject({status:409,data:{
        error:'AGY_AUTH_CHANGE_IN_PROGRESS',
        message:'Antigravityの認証設定を変更中です。完了後に再試行してください。',
      }});
    }
    expect(app.ctx.db.getAgyProfile(userId)?.updatedAt).toBe(activeGeneration);
    expect((await client.request('POST','/api/task-wakes',{clientTaskId:crypto.randomUUID(),chatId:chat.id,text:'切替中',executeAt:Date.now()+60000})).status).toBe(403);
    now++; wakes.start();
    await vi.waitFor(()=>expect(wakes.get(userId,d.id)?.status).toBe('needs_attention'));
    expect(app.ctx.db.listMessages(userId,chat.id)).toHaveLength(0);
    resume.release(); await disconnect;
  } finally { resume.release(); wakes.stop(); await wakes.drain(); await app.cleanup(); }
});
