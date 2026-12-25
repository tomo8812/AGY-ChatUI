import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createApp,type AppContext} from '../src/app.js';
import {AppDatabase} from '../src/db/database.js';
import {createTestServer,registerAndSeedAgy} from './helpers/test-harness.js';

it('joins native startup and active prompt before closing DB, preserving restart recovery',async()=>{
  const app=await createTestServer({installDocRuntime:'off',mockAgentPath:fileURLToPath(new URL('./mock-acp-agent.ts',import.meta.url))});
  const {client,userId}=await registerAndSeedAgy(app,'shutdown_actor');
  let closed=false,restarted:AppContext|undefined,gate:string|undefined;
  try{
    await client.connectWs({clientId:'shutdown-actor'});
    // A persisted chat with no native session is a legitimate cold-start
    // case. POST /api/chats eagerly starts ACP, so seed just these two
    // synthetic chat records before sending through the real messages route.
    const newColdChat=()=>{
      const id=crypto.randomUUID(),workspaceDir=path.join(app.ctx.config.workspacesRoot,userId,id);
      fs.mkdirSync(workspaceDir,{recursive:true});
      fs.writeFileSync(path.join(workspaceDir,'.acceptance-shutdown-track'),'');
      const prefs=app.ctx.db.getPreferences(userId);
      return app.ctx.db.createChat({id,userId,workspaceDir,projectId:null,projectContextVersion:0,title:'Cold shutdown actor',
        modelId:prefs.defaultModelId,effortValue:prefs.defaultEffortValue});
    };
    const active=newColdChat(),starting=newColdChat();
    const send=async(chatId:string,text:string)=>{
      const res=await client.request<{run:{id:string};assistantMessage:{id:string}}>('POST','/api/chats/'+chatId+'/messages',{text});
      expect(res.status).toBe(202);
      return res.data;
    };
    const live=await send(active.id,'[ACCEPTANCE_CHAT_STREAM] shutdown partial');
    const delta=await client.waitForFrame(f=>f.kind==='ephemeral'&&
      (f.event as {type?:string;runId?:string;payload?:{field?:string}}).type==='run.delta'&&
      (f.event as {runId?:string}).runId===live.run.id&&
      (f.event as {payload?:{field?:string}}).payload?.field==='content');
    expect(delta).toBeTruthy();
    gate=path.join(starting.workspaceDir,'.acceptance-shutdown-startup-hold');
    fs.writeFileSync(gate,'');
    const inStartup=await send(starting.id,'Do not start a new turn during shutdown');
    await vi.waitFor(()=>expect(fs.existsSync(gate!+'.entered'), JSON.stringify({run:app.ctx.db.getRun(userId,inStartup.run.id),mockAgentPath:app.ctx.config.mockAgentPath,files:fs.readdirSync(starting.workspaceDir),queue:app.ctx.scheduler.getQueueSnapshotForUser(userId)})).toBe(true),{timeout:10_000});
    const queued=await send(starting.id,'Queued behind starting turn');
    expect(app.ctx.db.getRun(userId,queued.run.id)?.status).toBe('queued');
    const pids=[active,starting].map(chat=>Number(fs.readFileSync(path.join(chat.workspaceDir,'.acceptance-shutdown-pid'),'utf8')));
    for(const pid of pids)expect(()=>process.kill(pid,0)).not.toThrow();

    client.closeWs();
    const stopping=app.ctx.shutdown();
    expect(app.ctx.shutdown()).toBe(stopping);
    const count=app.ctx.db.listMessages(userId,starting.id).length;
    expect(()=>app.ctx.scheduler.enqueueTurn({userId,chatId:starting.id,userText:'Late admission',attachments:[]})).toThrow(/停止処理中/);
    expect(app.ctx.db.listMessages(userId,starting.id)).toHaveLength(count);
    expect(app.ctx.db.getRun(userId,inStartup.run.id)?.status).toBe('running');
    // Release the existing ACP initialize RPC; shutdown must join that real
    // startup, not allow the worker to come to life after DB closure.
    fs.rmSync(gate);
    await stopping;
    closed=true;
    for(const pid of pids)expect(()=>process.kill(pid,0)).toThrow();
    const persisted=new AppDatabase(app.ctx.config.dbPath);
    try{
      expect(persisted.getRun(userId,live.run.id)?.status).toBe('running');
      expect(persisted.getMessage(userId,live.assistantMessage.id)?.contentText).not.toBe('');
      expect(persisted.getRun(userId,inStartup.run.id)?.status).toBe('running');
      expect(persisted.getRun(userId,queued.run.id)?.status).toBe('queued');
    }finally{persisted.close();}
    restarted=await createApp(app.ctx.config);
    for(const id of [live.run.id,inStartup.run.id,queued.run.id]){
      expect(restarted.db.getRun(userId,id)).toMatchObject({status:'error',stopReason:'server_restart'});
    }
    expect(restarted.db.getMessage(userId,live.assistantMessage.id)?.contentText).not.toBe('');
  }finally{
    if(gate)fs.rmSync(gate,{force:true});
    client.closeWs();
    await restarted?.shutdown();
    if(closed)fs.rmSync(app.dataRoot,{recursive:true,force:true});
    else await app.cleanup();
  }
});

it('keeps DB and ACP handoff ownership until the completed turn adoption is finished',async()=>{
  const app=await createTestServer({installDocRuntime:'off',mockAgentPath:fileURLToPath(new URL('./mock-acp-agent.ts',import.meta.url))});
  const {client,userId}=await registerAndSeedAgy(app,'shutdown_handoff');
  let closed=false;
  let release!:()=>void,entered!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const began=new Promise<void>(resolve=>{entered=resolve;});
  const acp=app.ctx.acp as unknown as {adoptWorkspaceHandoff:(...args:unknown[])=>Promise<void>};
  const actual=acp.adoptWorkspaceHandoff.bind(acp);
  const probe=vi.spyOn(acp,'adoptWorkspaceHandoff').mockImplementationOnce(async(...args)=>{
    entered();
    await hold;
    return actual(...args);
  });
  try{
    const res=await client.request<{chat:{id:string}}>('POST','/api/chats',{});
    const chatId=res.data.chat.id;
    const run=await client.request<{run:{id:string}}>('POST','/api/chats/'+chatId+'/messages',{text:'[ARTIFACT] shutdown adoption'});
    expect(run.status).toBe(202);
    await began;
    expect(app.ctx.db.getRun(userId,run.data.run.id)?.status).toBe('completed');
    expect(app.ctx.db.hasPendingWorkspaceHandoff(userId,chatId)).toBe(true);
    const stopping=app.ctx.shutdown();
    expect(app.ctx.db.hasPendingWorkspaceHandoff(userId,chatId)).toBe(true);
    release();
    await stopping;
    closed=true;
    const persisted=new AppDatabase(app.ctx.config.dbPath);
    try{
      expect(persisted.hasPendingWorkspaceHandoff(userId,chatId)).toBe(false);
      expect(persisted.getRun(userId,run.data.run.id)?.status).toBe('completed');
      expect(persisted.findArtifactByRelPath(userId,chatId,'summary.md')?.runId).toBe(run.data.run.id);
    }finally{persisted.close();}
  }finally{
    release();
    probe.mockRestore();
    if(closed)fs.rmSync(app.dataRoot,{recursive:true,force:true});
    else await app.cleanup();
  }
});
