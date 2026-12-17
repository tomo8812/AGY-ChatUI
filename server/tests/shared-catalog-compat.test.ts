import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

it('requires explicit shared-catalog intent on all writes and leaves native ACP descriptions intact', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client: admin } = await registerAndSeedAgy(app, 'shared-intent-admin');
    const { client: member } = await registerAndSeedAgy(app, 'shared-intent-member');
    const legacy = { omitSkillCatalogHeader: true };
    const stable = '/api/skills/global/shared-stable';
    const description = 'Detailed shared catalog instructions';
    expect((await admin.request('POST', '/api/skills', { slug: 'shared-stable', description })).status).toBe(201);
    expect((await admin.request('POST', stable + '/files', {
      relPath: 'fixture.txt', content: 'catalog resource',
    })).status).toBe(201);

    const privateBody = { scope: 'global', projectId: null, chatId: null, description: 'Private text from an old tab' };
    const form = new FormData();
    form.append('file', new Blob(['Private resource']), 'private.txt');
    for (const [method, url, body] of [
      ['POST', '/api/skills', { ...privateBody, slug: 'private-draft' }],
      ['PUT', stable, privateBody],
      ['PUT', stable, { enabled: false }],
      ['DELETE', stable, undefined],
      ['POST', stable + '/files', form],
      ['DELETE', stable + '/files?path=fixture.txt', undefined],
    ] as const) {
      const response = await admin.request<{ error: string }>(method, url, body, legacy);
      expect(response.status, method + ' ' + url).toBe(409);
      expect(response.data.error).toBe('SKILL_CATALOG_RELOAD_REQUIRED');
    }
    expect((await admin.request('GET', '/api/skills/global/private-draft')).status).toBe(404);
    expect((await admin.request<{ skill: { description: string; enabled: boolean } }>('GET', stable)).data.skill)
      .toMatchObject({ description, enabled: true });
    expect((await admin.request('GET', stable + '/files?path=fixture.txt')).data).toMatchObject({ content: 'catalog resource' });
    expect((await admin.request('GET', stable + '/files?path=private.txt')).status).toBe(403);
    expect((await member.request('PUT', stable, privateBody, legacy)).status).toBe(403);

    type Commands = { sessionOptions: { availableCommands: Array<{ name: string; source: string; description: string }> } };
    const privileged = await admin.request<Commands>('GET', '/api/agy/options');
    const regular = await member.request<Commands>('GET', '/api/agy/options');
    expect(privileged.status).toBe(200);
    expect(regular.status).toBe(200);
    const adminCommands = privileged.data.sessionOptions.availableCommands;
    const memberCommands = regular.data.sessionOptions.availableCommands;
    // The mock ACP may discover native custom commands itself. Verify the
    // synthetic fallback separately from the unchanged native notifications.
    const { commands: adminSynthetic } = (await admin.request<{ commands: Commands['sessionOptions']['availableCommands'] }>('GET', '/api/skills')).data;
    const { commands: memberSynthetic } = (await member.request<{ commands: Commands['sessionOptions']['availableCommands'] }>('GET', '/api/skills')).data;
    expect(adminSynthetic.find(c => c.source === 'skill' && c.name === 'shared-stable')?.description).toBe(description);
    expect(memberSynthetic.find(c => c.source === 'skill' && c.name === 'shared-stable')?.description).toBe('');
    const native = memberCommands.filter(c => c.source === 'acp');
    expect(native.length).toBeGreaterThan(0);
    expect(native).toEqual(adminCommands.filter(c => c.source === 'acp'));
  } finally {
    await app.cleanup();
  }
}, 30000);

it('rejects non-shared MCP import metadata without promoting its connection settings or overwriting a shared name', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, 'mcp-intent-admin');
    const created = await client.request<{ server: { id: string } }>('POST', '/api/mcp/servers', {
      name: 'shared-stable', scope: 'shared', transport: 'stdio', command: 'node', description: 'keep existing',
    });
    expect(created.status).toBe(201);
    for (const raw of [
      { scope: 'profile', mcpServers: { 'private-root': { command: 'node' } } },
      { projectId: 'private-project', 'private-flat': { command: 'node' } },
    ]) {
      expect((await client.request('POST', '/api/mcp/import', { rawJson: JSON.stringify(raw), overwrite: true })).status).toBe(400);
    }

    const result = await client.request<{ imported: Array<{ name: string }>; skipped: Array<string> }>('POST', '/api/mcp/import', {
      rawJson: JSON.stringify({ mcpServers: {
        'shared-stable': { scope: 'profile', command: 'node', description: 'must not overwrite' },
        'private-chat': { scope: 'shared', chat_id: 'private-chat', command: 'node' },
        'explicit-shared': { scope: 'shared', command: 'node' },
      } }), overwrite: true,
    });
    expect(result.status).toBe(201);
    expect(result.data.imported.map(row => row.name)).toEqual(['explicit-shared']);
    expect(result.data.skipped).toEqual(['shared-stable', 'private-chat']);
    expect(app.ctx.db.listMcpServersForAdmin('').map(row => row.name).sort()).toEqual(['explicit-shared', 'shared-stable']);
    expect(app.ctx.db.getMcpServerById(created.data.server.id)?.description).toBe('keep existing');
  } finally {
    await app.cleanup();
  }
}, 30000);

it('cannot silently resurrect a deleted or overwritten shared skill from a stale editor', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, 'skilleditor');
    type Result = { skill: { revision: string; enabled: boolean; description: string } };
    const stable = '/api/skills/global/versioned';
    const created = await client.request<Result>('POST', '/api/skills', { slug: 'versioned', description: 'Creates version' });
    expect(created.status).toBe(201);
    const before = created.data.skill.revision;
    expect(before).toMatch(/^[a-f0-9]{64}$/);
    expect((await client.request('POST', stable + '/files', { relPath: 'fixture.txt', content: 'resource' })).status).toBe(201);
    expect((await client.request<Result>('GET', stable)).data.skill.revision).not.toBe(before);
    const disable = await client.request<Result>('PUT', stable, { enabled: false });
    expect(disable.status).toBe(200);
    expect(disable.data.skill.revision).not.toBe(before);
    const stale = { description: 'Stale editor overwrite', enabled: true, expectedRevision: before };
    const conflict = await client.request<{ error: string }>('PUT', stable, stale);
    expect(conflict.status).toBe(409);
    expect(conflict.data.error).toBe('SKILL_CHANGED');
    expect((await client.request<Result>('GET', stable)).data.skill).toMatchObject({ enabled: false, description: 'Creates version' });
    const fresh = await client.request<Result>('PUT', stable, {
      description: 'Fresh revision', expectedRevision: disable.data.skill.revision,
    });
    expect(fresh.status).toBe(200);
    expect(fresh.data.skill).toMatchObject({ enabled: false, description: 'Fresh revision' });
    expect((await client.request('DELETE', stable)).status).toBe(200);
    expect((await client.request('PUT', stable, stale)).status).toBe(404);
    expect((await client.request('GET', stable)).status).toBe(404);
  } finally {
    await app.cleanup();
  }
}, 30000);

it('rejects stale shared attachment and deletion requests and reserves the manifest on either write path', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, 'resourceeditor');
    type Result = { skill: { revision: string; description: string; resources: Array<{ relPath: string }> } };
    const stable = '/api/skills/global/resource-case';
    const headers = (revision: string) => ({ headers: { 'x-agy-skill-revision': revision } });
    const creating = await client.request<Result>('POST', '/api/skills', { slug: 'resource-case', description: 'Original' });
    expect(creating.status).toBe(201);
    const first = await client.request<Result>('POST', stable + '/files',
      { relPath: 'example.txt', content: 'initial' }, headers(creating.data.skill.revision));
    expect(first.status).toBe(201);
    const version = first.data.skill.revision;
    const changed = await client.request<Result>('POST', stable + '/files',
      { relPath: 'example.txt', content: 'new value' }, headers(version));
    expect(changed.status).toBe(201);
    expect(changed.data.skill.revision).not.toBe(version);
    for (const [method, url, body] of [
      ['POST', stable + '/files', { relPath: 'example.txt', content: 'stale overwrite' }],
      ['DELETE', stable + '/files?path=example.txt', undefined],
      ['PUT', stable, { enabled: false }],
      ['DELETE', stable, undefined],
    ] as const) {
      expect((await client.request(method, url, body, headers(version))).status).toBe(409);
    }
    expect((await client.request('GET', stable + '/files?path=example.txt')).data).toMatchObject({ content: 'new value' });
    const skillDir = path.join(app.ctx.config.dataRoot, 'global', 'skills', 'resource-case');
    fs.symlinkSync('SKILL.md', path.join(skillDir, 'alias.txt'));
    for (const relPath of ['SKILL.md', 'alias.txt']) {
      const blocked = await client.request('POST', stable + '/files', { relPath, content: 'must not become a manifest' },
        headers(changed.data.skill.revision));
      expect(blocked.status, relPath).toBe(400);
    }
    expect((await client.request<Result>('GET', stable)).data.skill.description).toBe('Original');
    const multipart = new FormData();
    multipart.append('files', new Blob(['first']), 'one.txt');
    multipart.append('files', new Blob(['second']), 'two.txt');
    const uploaded = await client.request<Result>('POST', stable + '/files', multipart, headers(changed.data.skill.revision));
    expect(uploaded.status).toBe(201);
    expect(uploaded.data.skill.resources.map(row => row.relPath)).toEqual(['example.txt', 'resources/one.txt', 'resources/two.txt']);
    expect((await client.request('DELETE', stable, undefined, headers(changed.data.skill.revision))).status).toBe(409);
    expect((await client.request('DELETE', stable, undefined, headers(uploaded.data.skill.revision))).status).toBe(200);
    const replacement = await client.request<Result>('POST', '/api/skills', { slug: 'resource-case', description: 'New skill' });
    expect(replacement.status).toBe(201);
    expect((await client.request('DELETE', stable, undefined, headers(uploaded.data.skill.revision))).status).toBe(409);
    expect((await client.request<Result>('GET', stable)).data.skill.description).toBe('New skill');
  } finally {
    await app.cleanup();
  }
}, 30000);

it('does not restore a revoked MCP grant or an old connection from a stale editor', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(app, 'mcpeditor');
    type Mcp = { id: string; revision: string; alwaysAllowTools: string[]; description: string };
    const mockServer = [
      "const rl=require('node:readline').createInterface({input:process.stdin});",
      "rl.on('line',line=>{const msg=JSON.parse(line); if(msg.id==null)return;",
      "const result=msg.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'version-fixture',version:'1'}}:",
      "msg.method==='tools/list'?{tools:[{name:'read',description:'fixture tool',inputSchema:{type:'object'}}]}:{};",
      "console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result}));});",
    ].join('');
    const made = await client.request<{ server: Mcp }>('POST', '/api/mcp/servers', {
      name: 'versioned-policy', scope: 'shared', transport: 'stdio', command: 'node', args: ['-e', mockServer],
      allowedTools: ['read', 'write'], alwaysAllowTools: ['read'], description: 'Initial',
    });
    expect(made.status).toBe(201);
    const endpoint = '/api/mcp/servers/' + made.data.server.id;
    const firstRevision = made.data.server.revision;
    const tested = await client.request<{ server: Mcp & { discoveredTools: Array<{ name: string }> }; result: { ok: boolean } }>(
      'POST', endpoint + '/test', {});
    expect(tested.status).toBe(200);
    expect(tested.data.result.ok).toBe(true);
    expect(tested.data.server.discoveredTools.map(tool => tool.name)).toEqual(['read']);
    expect(tested.data.server.revision).toBe(firstRevision);
    const revoked = await client.request<{ server: Mcp }>('PATCH', endpoint, { alwaysAllowTools: [], expectedRevision: firstRevision });
    expect(revoked.status).toBe(200);
    expect(revoked.data.server.revision).not.toBe(firstRevision);
    const stale = await client.request<{ error: string }>('PATCH', endpoint, {
      allowedTools: ['read', 'write'], disabledTools: [], alwaysAllowTools: ['read', 'write'], expectedRevision: firstRevision,
      description: 'Stale',
    });
    expect(stale.status).toBe(409);
    expect(stale.data.error).toBe('MCP_CHANGED');
    expect((await client.request('DELETE', endpoint, undefined, { headers: { 'x-agy-mcp-revision': firstRevision } })).status).toBe(409);
    const fresh = await client.request<{ server: Mcp }>('PATCH', endpoint, {
      description: 'Updated after reload', expectedRevision: revoked.data.server.revision,
    });
    expect(fresh.status).toBe(200);
    expect(fresh.data.server).toMatchObject({ description: 'Updated after reload', alwaysAllowTools: [] });
  } finally {
    await app.cleanup();
  }
}, 30000);
