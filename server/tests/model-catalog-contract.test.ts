import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { normalizeConfigOptions, type ParsedSessionOptions } from '../src/acp/client-manager.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

const select = (id: string, category?: string): SessionConfigOption => ({
  type: 'select', id, name: 'Same label', category, currentValue: 'v', options: [{ value: 'v', name: 'v' }],
});

it('resolves categories independently of labels, with only the exact uncategorized AGY IDs as compatibility', () => {
  const misleading = [select('preferred_model_cache'), select('agent_reasoning_mode', 'model_config')];
  expect(normalizeConfigOptions(misleading)).toMatchObject({ modelOptionId: null, effortOptionId: null });
  expect(normalizeConfigOptions([select('model'), select('thought_level')])).toMatchObject({
    modelOptionId: 'model', effortOptionId: 'thought_level',
  });
  expect(normalizeConfigOptions([...misleading, select('unfamiliar A', 'model'), select('unfamiliar B', 'thought_level')]))
    .toMatchObject({ modelOptionId: 'unfamiliar A', effortOptionId: 'unfamiliar B' });
  expect(normalizeConfigOptions([select('model', 'mode'), select('thought_level', '_extension')])).toMatchObject({
    modelOptionId: null, effortOptionId: null,
  });
  expect(normalizeConfigOptions([select('a', 'model'), select('b', 'model'), select('model')])).toMatchObject({ modelOptionId: 'a' });
});

it('keeps grouped option labels and opaque values unmodified', () => {
  const grouped: SessionConfigOption[] = [{ type: 'select', id: 'm', category: 'model', name: 'Model', currentValue: 'A/B 9',
    options: [{ group: 'g', name: 'Provider', options: [{ value: 'A/B 9', name: 'A  B (preview)', description: 'Original' }] }] }];
  expect(normalizeConfigOptions(grouped).configOptions[0].options).toEqual([
    { group: { id: 'g', name: 'Provider' }, value: 'A/B 9', name: 'A  B (preview)', description: 'Original' },
  ]);
});

it('uses session-scoped catalogs over real stdio and HTTP, without guessing values or caching stale preferences', async () => {
  // Synthetic wire fixture: not an authenticated Antigravity capture.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-model-contract-'));
  const agent = path.join(dir, 'fixture.cjs');
  const log = path.join(dir, 'requests.jsonl');
  fs.writeFileSync(agent, `
    const fs = require('node:fs');
    const session = 'parent-' + process.pid;
    const isDraft = process.cwd().includes('options-probe');
    const out = (data) => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...data}) + '\\n');
    const catalog = (value, levels) => [
      {type:'select', id:'opaque', name:'Picker', category:'model', currentValue:value, options:
        [{group:'g', name:'Group', options:['A','B / trial','reject','auth-required'].map(value=>({value,name:'same label'}))}]},
      {type:'select', id:'depth', name:'Depth', category:'thought_level', currentValue:levels[0], options:levels.map(value=>({value,name:value}))}];
    const update = (id, list) => out({method:'session/update',params:{sessionId:id,update:{sessionUpdate:'config_option_update',configOptions:list}}});
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const r=JSON.parse(line); if (r.id === undefined) return;
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({method:r.method, config:r.params?.configId, value:r.params?.value})+'\\n');
      if (r.method === 'initialize') return out({id:r.id,result:{protocolVersion:r.params.protocolVersion,
        agentCapabilities:{loadSession:true,sessionCapabilities:{close:{}},mcpCapabilities:{http:true}}}});
      if (r.method === 'session/new' || r.method === 'session/load') {
        const id = r.params.sessionId ?? session;
        update(id,catalog('A',isDraft ? ['basic'] : ['chat-only'])); update('unrelated',catalog('foreign',['unknown']));
        return out({id:r.id,result:r.method === 'session/new'?{sessionId:id}:{}});
      }
      if (r.method === 'session/set_config_option') {
        if (r.params.value === 'reject') return out({id:r.id,error:{code:-32602,message:'Selection rejected by fixture'}});
        if (r.params.value === 'auth-required') return out({id:r.id,error:{code:-32000,message:'Fixture auth expired'}});
        if (r.params.value === 'A') {
          // A live parent notification arrives while its corresponding older
          // response is pending. Neither its older response nor a foreign
          // session's notification may undo the published parent state.
          update(r.params.sessionId,catalog('A',['live-notification']));
          update('unrelated',catalog('foreign',['unknown']));
          return out({id:r.id,result:{configOptions:catalog('A',['old-response'])}});
        }
        const levels = isDraft ? ['extra','deep'] : ['chat-only','working'];
        const list = catalog(r.params.value,levels);
        // Complete newer response must supersede the older parent update.
        update(r.params.sessionId,catalog('A',['outdated']));
        update('unrelated',catalog('foreign',['unknown']));
        out({id:r.id,result:{configOptions:list}});
      }
      out({id:r.id,result:{}});
    });
  `);
  const srv = await createTestServer({ mockAgentPath: agent, installDocRuntime:'off' });
  try {
    const { client,userId } = await registerAndSeedAgy(srv,'model_contract');
    const get = (id?: string) => client.request<{ sessionOptions: ParsedSessionOptions }>('GET',
      '/api/agy/options' + (id === undefined ? '' : '?modelId=' + encodeURIComponent(id)));
    const stale = await get('B / trial ');
    expect(stale.status).toBe(200);
    expect(stale.data.sessionOptions).toMatchObject({currentModelId:'A', currentEffortValue:'basic'});
    const chosen = await get('B / trial');
    expect(chosen.data.sessionOptions).toMatchObject({currentModelId:'B / trial', currentEffortValue:'extra'});
    srv.ctx.db.updatePreferences(userId, { defaultModelId: 'B / trial' });
    for (const blank of ['', '   ']) {
      expect((await get(blank)).data.sessionOptions.currentModelId).toBe('B / trial');
    }
    srv.ctx.db.updatePreferences(userId, { defaultModelId: null });
    for (let attempt = 0; attempt < 2; attempt++) {
      const rejected = await get('reject');
      expect(rejected.status).toBe(200);
      expect(rejected.data.sessionOptions).toMatchObject({currentModelId:'A', currentEffortValue:'basic'});
    }
    expect((await get('auth-required')).status).toBe(503);
    const after = await get('B / trial ');
    expect(after.data.sessionOptions.currentModelId).toBe('A');
    const created = await client.request<{chat:{id:string},sessionOptions:ParsedSessionOptions}>('POST','/api/chats',{modelId:'removed'});
    expect(created.status).toBe(201);
    const url = '/api/chats/'+created.data.chat.id;
    expect(created.data.sessionOptions).toMatchObject({currentModelId:'A', currentEffortValue:'chat-only'});
    const second = await client.request<{chat:{id:string},sessionOptions:ParsedSessionOptions}>('POST','/api/chats',{modelId:'B / trial'});
    expect(second.status).toBe(201);
    expect(second.data.sessionOptions).toMatchObject({currentModelId:'B / trial', currentEffortValue:'chat-only'});
    // Drafts cannot reuse either live chat, even when model IDs are equal.
    expect((await get()).data.sessionOptions).toMatchObject({currentModelId:'A', currentEffortValue:'basic'});
    expect((await get('B / trial')).data.sessionOptions).toMatchObject({currentModelId:'B / trial', currentEffortValue:'extra'});
    const secondUrl = '/api/chats/'+second.data.chat.id;
    const patched = await client.request<{chat:{title:string},sessionOptions:ParsedSessionOptions}>(
      'PATCH',secondUrl,{ title:'Combined change', modelId:'A' }
    );
    expect(patched.status).toBe(200);
    expect(patched.data.chat.title).toBe('Combined change');
    expect(patched.data.sessionOptions).toMatchObject({currentModelId:'A', currentEffortValue:'live-notification'});
    const secondState = await client.request<{sessionOptions:ParsedSessionOptions}>('GET',secondUrl);
    expect(secondState.data.sessionOptions).toMatchObject({currentModelId:'A', currentEffortValue:'live-notification'});
    const originalTitle = srv.ctx.db.getChat(userId,created.data.chat.id)?.title;
    for (const patch of [{modelId:'same label'},{effortValue:'extra'}, {modelId:'reject'}]) {
      const bad = await client.request('PATCH',url,{...patch,title:'No title change on rejection'});
      expect(bad.status).toBe(400);
      expect(bad.data.error).toBe('CONFIG_VALUE_UNAVAILABLE');
      expect(srv.ctx.db.getChat(userId,created.data.chat.id)?.title).toBe(originalTitle);
    }
    await srv.ctx.acp.stopChatWorker(userId,created.data.chat.id);
    srv.ctx.db.updateChat(userId,created.data.chat.id,{modelId:'reject', effortValue:'removed'});
    const restored = await client.request<{sessionOptions:ParsedSessionOptions}>('GET',url);
    expect(restored.data.sessionOptions).toMatchObject({currentModelId:'A',currentEffortValue:'chat-only'});
    // An advertised ID rejected by the native backend is a real error even
    // during startup: do not report a successful chat using a different model.
    const failed = await client.request('POST','/api/chats',{modelId:'reject'});
    expect(failed.status).toBe(503);
    const requests = fs.readFileSync(log,'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(requests.filter(r=>r.method==='session/set_config_option').map(r=>[r.config,r.value]))
      .toEqual([
        ['opaque','B / trial'],['opaque','reject'],['opaque','reject'],['opaque','auth-required'],
        ['opaque','B / trial'],['opaque','A'],['opaque','reject'],['opaque','reject'],
      ]);
    expect(requests.filter(r=>r.method==='session/new')).toHaveLength(10);
    expect(requests.some(r=>r.method==='session/load')).toBe(true);
  } finally {
    await srv.cleanup();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
