import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppContext } from '../src/app.js';
import type { ParsedSessionOptions } from '../src/acp/client-manager.js';
import { seedAuthenticatedMockProfile } from './helpers/test-harness.js';

// Request/response shapes consumed by the project hub and settings in the
// served Sites index-DwhwFJzZ.js. Test the real routes; never install the
// demo fetch shim or depend on a model name supplied by its fixture.
describe('Sites project hub and settings with the R4 HTTP backend', () => {
  let ctx: AppContext, root: string, owner: string;
  let headers: Record<string, string>;
  beforeEach(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'agy-sites-project-'));
    ctx = await createApp({
      nodeEnv:'test', host:'127.0.0.1', port:0, dataRoot:root,
      builtinSkillsDir:path.join(root, 'empty-skills'), installDocRuntime:'0',
      agyMode:'mock', secureCookies:'never', allowPublicSignup:true,
    });
    const registered = await ctx.app.inject({ method:'POST', url:'/api/auth/register',
      payload:{ username:'projecttester', password:'test-password-123' } });
    expect(registered.statusCode).toBe(201);
    owner = registered.json().user.id;
    const csrf = registered.cookies.find(c => c.name === 'agy_chat_csrf');
    expect(csrf).toBeDefined();
    headers = {cookie:registered.cookies.map(c => c.name + '=' + c.value).join('; '),
      'x-csrf-token':decodeURIComponent(csrf!.value)};
  });
  afterEach(async () => {
    try { await ctx?.shutdown(); } finally { if (root) rmSync(root, { recursive:true, force:true }); }
  });
  const get = (url: string) => ctx.app.inject({ method:'GET', url, headers });
  const patch = (url: string, payload: Record<string, unknown>) =>
    ctx.app.inject({ method:'PATCH', url, headers, payload });

  it('persists the unified title/instructions editor and Japanese text sources through overwrite, download, removal and delete', async () => {
    const created = await ctx.app.inject({ method:'POST', url:'/api/projects', headers,
      payload:{ name:'資料', description:'', instructions:'前の指示' } });
    expect(created.statusCode).toBe(201);
    const projectPath = '/api/projects/' + created.json().project.id;
    const edited = await patch(projectPath, {name:'資料室', description:'', instructions:'新しい指示'});
    expect(edited.statusCode).toBe(200);
    expect(edited.json().project).toMatchObject({name:'資料室', instructions:'新しい指示', files:[]});
    expect(edited.json().project.contextVersion).toBeGreaterThan(created.json().project.contextVersion);
    const filename = '議事メモ.txt';
    const upload = async (text: string) => {
      const form = new FormData();
      const note = new File([text], filename, {type:'text/plain'});
      form.append('files', note, note.name);
      const body = new Response(form);
      return ctx.app.inject({ method:'POST', url:projectPath + '/files', headers:{
        ...headers, 'content-type':body.headers.get('content-type')!,
      }, payload:Buffer.from(await body.arrayBuffer()) });
    };
    const first = await upload('比較元\n');
    expect(first.statusCode).toBe(201);
    const id = first.json().uploaded[0].id;
    const text = '追記\n  余白・改行も維持。\n';
    const replacement = await upload(text);
    expect(replacement.statusCode).toBe(201);
    expect(replacement.json().uploaded).toMatchObject([{id, filename, sizeBytes:Buffer.byteLength(text)}]);
    expect(replacement.json().project.files).toEqual(replacement.json().uploaded);
    const list = await get('/api/projects');
    expect(list.json().projects).toEqual([replacement.json().project]);
    const filePath = projectPath + '/files/' + encodeURIComponent(id);
    const download = await get(filePath + '/content');
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload).toEqual(Buffer.from(text));
    expect(download.headers['content-disposition']).toContain(encodeURIComponent(filename));
    const removed = await ctx.app.inject({method:'DELETE', url:filePath, headers});
    expect(removed.statusCode).toBe(200);
    expect(removed.json().project.files).toEqual([]);
    expect((await ctx.app.inject({method:'DELETE', url:projectPath, headers})).statusCode).toBe(200);
    expect((await get('/api/projects')).json().projects).toEqual([]);
  });

  it('uses the model/effort values returned by ACP and round-trips the settings used by the current frontend', async () => {
    seedAuthenticatedMockProfile(ctx, owner);
    const initial = await get('/api/agy/options');
    expect(initial.statusCode).toBe(200);
    const opts = initial.json().sessionOptions as ParsedSessionOptions;
    const selection = opts.configOptions.find(o => o.id === opts.modelOptionId)!.options
      .find(o => o.value !== opts.currentModelId)!;
    expect(selection.value).toBeTruthy();
    const selected = await get('/api/agy/options?modelId=' + encodeURIComponent(selection.value));
    expect(selected.statusCode).toBe(200);
    const live = selected.json().sessionOptions as ParsedSessionOptions;
    expect(live.currentModelId).toBe(selection.value);
    const chosen = {defaultModelId:live.currentModelId, defaultEffortValue:live.currentEffortValue,
      theme:'dark', hapticFeedback:false, notifyOnResponse:false};
    const saved = await patch('/api/preferences',chosen);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().preferences).toMatchObject({userId:owner,...chosen});
    expect((await get('/api/auth/bootstrap')).json().preferences).toEqual(saved.json().preferences);
    expect((await patch('/api/agy/agent-mode', {agentMode:'plan'})).json()).toEqual({agentMode:'plan'});
    expect((await get('/api/agy/agent-mode')).json()).toEqual({agentMode:'plan'});
  });
});
