import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { buildAgyCommandSpec } from '../src/acp/env-isolation.js';
import { loadConfig } from '../src/config.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

describe('Antigravity profile HOME consistency & cross-account isolation', () => {
  test('real non-sandbox probe/login/options-probe commands keep HOME=profileDir instead of splitting into .chat-homes', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-probe-home-'));
    try {
      const profileDir = path.join(tmpRoot, 'profile');
      const probeDir = path.join(profileDir, '.probe');
      const optionsProbeDir = path.join(profileDir, '.tmp', 'options-probe');
      const chatWorkspaceDir = path.join(tmpRoot, 'workspaces', 'chat-123');
      fs.mkdirSync(probeDir, { recursive: true });
      fs.mkdirSync(optionsProbeDir, { recursive: true });
      fs.mkdirSync(chatWorkspaceDir, { recursive: true });

      const config = loadConfig({
        dataRoot: tmpRoot,
        agyMode: 'real',
        sandboxMode: 'off',
      });

      const loginSpec = buildAgyCommandSpec({
        config,
        subcommandArgs: ['acp', '--login'],
        profileDir,
        workspaceDir: probeDir,
        enableSandboxBwrap: false,
      });
      expect(loginSpec.env.HOME).toBe(path.resolve(profileDir));
      expect(loginSpec.env.USERPROFILE).toBe(path.resolve(profileDir));

      const logoutSpec = buildAgyCommandSpec({
        config,
        subcommandArgs: ['auth', 'logout'],
        profileDir,
        workspaceDir: probeDir,
        enableSandboxBwrap: false,
      });
      expect(logoutSpec.env.HOME).toBe(path.resolve(profileDir));

      const optionsSpec = buildAgyCommandSpec({
        config,
        subcommandArgs: ['acp'],
        profileDir,
        workspaceDir: optionsProbeDir,
        enableSandboxBwrap: false,
      });
      expect(optionsSpec.env.HOME).toBe(path.resolve(profileDir));
      expect(fs.existsSync(path.join(profileDir, '.chat-homes', '.probe'))).toBe(false);
      expect(fs.existsSync(path.join(profileDir, '.chat-homes', 'options-probe'))).toBe(false);

      const chatSpec = buildAgyCommandSpec({
        config,
        subcommandArgs: ['acp'],
        profileDir,
        workspaceDir: chatWorkspaceDir,
        enableSandboxBwrap: false,
      });
      expect(chatSpec.env.HOME).toBe(path.join(path.resolve(profileDir), '.chat-homes', 'chat-123'));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('two different web accounts linked to the same Antigravity account stay isolated without breaking chat access', async () => {
    const app = await createTestServer({ installDocRuntime: 'off' });
    try {
      const sharedAgyLabel = 'shared-paid@example.test';
      const userA = await registerAndSeedAgy(app, 'web_user_a', sharedAgyLabel);
      const userB = await registerAndSeedAgy(app, 'web_user_b', sharedAgyLabel);

      const createdA = await userA.client.request<{ chat: { id: string } }>('POST', '/api/chats', {
        title: 'User A Chat',
      });
      expect(createdA.status, JSON.stringify(createdA.data)).toBe(201);
      const chatAId = createdA.data.chat.id;

      // User B requesting User A's chat ID must receive 404 NOT_FOUND.
      const crossRead = await userB.client.request<{ error: string; message: string }>('GET', `/api/chats/${chatAId}`);
      expect(crossRead.status).toBe(404);
      expect(crossRead.data.error).toBe('NOT_FOUND');

      // User B's own chat lifecycle works cleanly with the same Antigravity account label.
      const createdB = await userB.client.request<{ chat: { id: string } }>('POST', '/api/chats', {
        title: 'User B Chat',
      });
      expect(createdB.status).toBe(201);
      const readB = await userB.client.request<{ chat: { id: string } }>('GET', `/api/chats/${createdB.data.chat.id}`);
      expect(readB.status).toBe(200);
      expect(readB.data.chat.id).toBe(createdB.data.chat.id);
    } finally {
      await app.cleanup();
    }
  });
});
