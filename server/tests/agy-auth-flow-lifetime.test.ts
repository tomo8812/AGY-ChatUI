import {expect,it,vi} from 'vitest';
import {createTestServer,registerAndSeedAgy} from './helpers/test-harness.js';
import fs from 'node:fs';
import {AppDatabase} from '../src/db/database.js';

for(const action of ['replace','shutdown'] as const){
  it(`a detached verifying OAuth flow cannot write profile or emit progress after ${action}`,async()=>{
    const app=await createTestServer({installDocRuntime:'off'});
    const {client,userId}=await registerAndSeedAgy(app,'auth_lifetime_'+action);
    let closed=false,release!:()=>void,entered!:()=>void,returned!:()=>void;
    const hold=new Promise<void>(resolve=>{release=resolve;});
    const began=new Promise<void>(resolve=>{entered=resolve;});
    const returnGate=new Promise<void>(resolve=>{returned=resolve;});
    const original=app.ctx.acp.verifyProfileViaOfficialAcp.bind(app.ctx.acp);
    const verifier=vi.spyOn(app.ctx.acp,'verifyProfileViaOfficialAcp').mockImplementationOnce(async(...args)=>{
      const verified=await original(...args);
      expect(verified.authenticated).toBe(true);
      entered();
      await hold;
      returned();
      return verified;
    });
    let submitting:Promise<unknown>|undefined;
    try{
      const started=await client.request('POST','/api/agy/login/start',{accountLabel:'old@example.test'});
      expect(started.status).toBe(200);
      // PTY + native ACP verifier are real. Hold only its completed result to
      // deterministically race the detached close callback with a new owner.
      submitting=client.request('POST','/api/agy/login/code',{code:'user:old@example.test'}).catch(error=>error);
      await began;
      expect(app.ctx.agyAuth.getFlowState(userId).status).toBe('verifying');
      if(action==='replace'){
        expect((await client.request('POST','/api/agy/login/cancel',{})).status).toBe(200);
        const next=await client.request('POST','/api/agy/login/start',{accountLabel:'new@example.test'});
        expect(next.status).toBe(200);
        const current=app.ctx.agyAuth.getFlowState(userId);
        const lastSeq=app.ctx.db.getLatestUserSyncSeq(userId);
        expect(current.status).toBe('awaiting_code');
        release();
        await returnGate;
        await new Promise<void>(resolve=>setImmediate(resolve));
        expect(app.ctx.agyAuth.getFlowState(userId)).toMatchObject({status:'awaiting_code',startedAt:current.startedAt,authUrl:current.authUrl});
        expect(app.ctx.db.getAgyProfile(userId)?.authStatus).toBe('pending_login');
        expect(app.ctx.db.getLatestUserSyncSeq(userId)).toBe(lastSeq);
        await client.request('POST','/api/agy/login/cancel',{});
        await submitting;
      }else{
        await app.ctx.shutdown();
        closed=true;
        release();
        await returnGate;
        await new Promise<void>(resolve=>setImmediate(resolve));
        await submitting;
        // Vitest fails on unhandled late DB access from a detached callback.
        // The flow is gone and the closed DB must not be reopened or touched.
        expect(app.ctx.agyAuth.getFlowState(userId).status).toBe('idle');
      }
    }finally{
      release();
      verifier.mockRestore();
      if(closed)fs.rmSync(app.dataRoot,{recursive:true,force:true});
      else{
        await app.ctx.agyAuth.cancelLogin(userId);
        await submitting;
        await app.cleanup();
      }
    }
  });
}

it('stops admitting OAuth flows before a single shutdown, including an HTTP start already awaiting ACP',async()=>{
  // Use the normal HTTP graceful-close policy so the previously admitted
  // request can return its shutdown error, rather than a forced test socket close.
  const app=await createTestServer({installDocRuntime:'off',nodeEnv:'development'});
  const {client,userId}=await registerAndSeedAgy(app,'auth_shutdown_admission');
  const initial=app.ctx.db.getAgyProfile(userId)!;
  let release!:()=>void,entered!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const began=new Promise<void>(resolve=>{entered=resolve;});
  const stopOriginal=app.ctx.acp.stopAllForUser.bind(app.ctx.acp);
  const stop=vi.spyOn(app.ctx.acp,'stopAllForUser').mockImplementationOnce(async(...args)=>{
    await stopOriginal(...args);
    entered();
    await hold;
  });
  const authShutdown=vi.spyOn(app.ctx.agyAuth,'shutdown');
  let request:ReturnType<typeof client.request>|undefined;
  try{
    request=client.request('POST','/api/agy/login/start',{accountLabel:'late@example.test'},{headers:{Connection:'close'}});
    await began;
    expect(app.ctx.agyAuth.getFlowState(userId).status).toBe('idle');
    const stopping=app.ctx.shutdown();
    expect(app.ctx.shutdown()).toBe(stopping);
    release();
    const response=await request;
    expect(response.status).toBe(503);
    expect(response.data).toMatchObject({code:'SERVER_SHUTTING_DOWN'});
    await stopping;
    expect(authShutdown).toHaveBeenCalledTimes(1);
    expect(app.ctx.agyAuth.getFlowState(userId).status).toBe('idle');
    await expect(app.ctx.agyAuth.startCodePasteLogin(userId)).rejects.toMatchObject({code:'SERVER_SHUTTING_DOWN',statusCode:503});
    const db=new AppDatabase(app.ctx.config.dbPath);
    try{expect(db.getAgyProfile(userId)).toEqual(initial);}finally{db.close();}
  }finally{
    release();
    await request?.catch(()=>{});
    await app.cleanup();
    stop.mockRestore();authShutdown.mockRestore();
  }
});
