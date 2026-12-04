import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import { createTestServer, TestApiClient } from './helpers/test-harness.js';

it('[S04] two registration connections use the committed bootstrap state and only one account is the initial admin', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bootstrap-'));
  const dbPath = path.join(dir, 'app.db');
  const first = new AppDatabase(dbPath);
  const second = new AppDatabase(dbPath);
  const request = (username: string) => ({
    id: username, username, displayName: username, passwordHash: 'fixture', profileDir: path.join(dir, username),
  });
  const policy = (allowPublicSignup = false) => ({
    allowPublicSignup,
    canInvite: () => false,
  });
  try {
    expect(first.countUsers()).toBe(0);
    expect(second.countUsers()).toBe(0);
    expect(first.registerUser(request('owner'), policy()))
      .toMatchObject({ status: 'created', user: { role: 'admin' } });

    expect(second.registerUser(request('not-invited'), policy())).toEqual({ status: 'signup_disabled' });
    expect(second.findUserByUsername('not-invited')).toBeNull();

    expect(second.registerUser(request('member'), policy(true)))
      .toMatchObject({ status: 'created', user: { role: 'user' } });
    expect(second.registerUser(request('owner'), policy(true))).toEqual({ status: 'username_taken' });
    expect(first.countUsers()).toBe(2);
    expect(second.getAgyProfile('owner')).toMatchObject({ profileDir: path.join(dir, 'owner') });
    expect(first.getPreferences('member')).toMatchObject({ theme: 'system' });
  } finally {
    second.close();
    first.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('[S04] closed signup boots once; account creation then requires an authorized admin session', async () => {
  const app = await createTestServer({ allowPublicSignup: false, installDocRuntime: 'off' });
  const owner = new TestApiClient(app.baseUrl);
  const stranger = new TestApiClient(app.baseUrl);
  const member = new TestApiClient(app.baseUrl);
  const register = (actor: TestApiClient, username: string, omitCsrf = false) =>
    actor.request<{ user: { id: string; role: string } }>('POST', '/api/auth/register',
      { username, password: 'password123' }, { omitCsrf });
  try {
    const first = await register(owner, 'bootstrap_owner');
    expect(first.status).toBe(201);
    expect(first.data.user.role).toBe('admin');
    expect(await register(stranger, 'uninvited_member'))
      .toMatchObject({ status: 403, data: { error: 'SIGNUP_DISABLED' } });
    expect(await register(owner, 'not_confirmed', true))
      .toMatchObject({ status: 403, data: { error: 'CSRF_INVALID' } });
    const invited = await register(owner, 'invited_member');
    expect(invited.status).toBe(201);
    expect(invited.data.user.role).toBe('user');
    expect(await owner.request('GET', '/api/auth/bootstrap')).toMatchObject({
      status: 200, data: { user: { id: first.data.user.id, role: 'admin' }, userCount: 2 },
    });
    expect(await member.request('POST', '/api/auth/login', { username: 'invited_member', password: 'password123' }))
      .toMatchObject({ status: 200, data: { user: { role: 'user' } } });
    expect(await register(member, 'member_cannot_invite'))
      .toMatchObject({ status: 403, data: { error: 'SIGNUP_DISABLED' } });
  } finally {
    await app.cleanup();
  }
});

it('[S04] a refused registration discards provisional directories without ever granting built-in permissions', async () => {
  const app = await createTestServer({ allowPublicSignup: false, installDocRuntime: 'off' });
  const client = new TestApiClient(app.baseUrl);
  const credentials = { username: 'clean_bootstrap', password: 'password123' };
  const insertion = vi.spyOn(app.ctx.db, 'registerUser');
  try {
    insertion.mockImplementationOnce(({ profileDir, id }) => {
      expect(fs.existsSync(profileDir)).toBe(true);
      const key = `builtin_mcp_always_allow_seeded:dir:${path.resolve(profileDir)}`;
      expect(app.ctx.db.getAppValue(key)).toBeNull();
      expect(fs.existsSync(path.join(app.ctx.config.workspacesRoot, id))).toBe(true);
      return { status: 'signup_disabled' };
    });
    expect(await client.request('POST', '/api/auth/register', credentials))
      .toMatchObject({ status: 403, data: { error: 'SIGNUP_DISABLED' } });
    const { id, profileDir } = insertion.mock.calls[0][0];
    const key = `builtin_mcp_always_allow_seeded:dir:${path.resolve(profileDir)}`;
    for (const root of [app.ctx.config.profilesRoot, app.ctx.config.workspacesRoot, app.ctx.config.projectsRoot]) {
      expect(fs.existsSync(path.join(root, id))).toBe(false);
    }
    expect(app.ctx.db.getAppValue(key)).toBeNull();
    expect(app.ctx.db.countUsers()).toBe(0);
    expect(await client.request('POST', '/api/auth/register', credentials))
      .toMatchObject({ status: 201, data: { user: { role: 'admin' } } });
  } finally {
    insertion.mockRestore();
    await app.cleanup();
  }
});
