import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

test('stop verification reads only the exact run owned by the chat owner and has no side effect', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const owner = await registerAndSeedAgy(app,'read_run_owner');
    const other = await registerAndSeedAgy(app,'read_run_other');
    const res = await owner.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'verify'});
    assert.equal(res.status,201);
    const chatId = res.data.chat.id;
    const sent = await owner.client.request<{run:{id:string}}>('POST','/api/chats/'+chatId+'/messages',{text:'hello'});
    assert.equal(sent.status,202);
    const id = sent.data.run.id;
    const count = app.ctx.db.listMessages(owner.userId,chatId).length;
    const path = '/api/chats/'+chatId+'/runs/'+id;
    const result = await owner.client.request<{run:{id:string;chatId:string}}>('GET',path);
    assert.equal(result.status,200);
    assert.equal(result.data.run.id,id);
    assert.equal(result.data.run.chatId,chatId);
    assert.equal((await other.client.request('GET',path)).status,404);
    assert.equal((await owner.client.request('GET','/api/chats/wrong/runs/'+id)).status,404);
    assert.equal(app.ctx.db.listMessages(owner.userId,chatId).length,count);
  } finally { await app.cleanup(); }
});
