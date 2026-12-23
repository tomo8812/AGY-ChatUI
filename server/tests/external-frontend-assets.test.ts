import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp, type AppContext } from '../src/app.js';

it('revalidates an externally supplied frontend when the same module URL changes between builds', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-mutable-ui-'));
  let ctx: AppContext | undefined;
  try {
    const webDistDir = path.join(root, 'ui');
    const assets = path.join(webDistDir, 'assets');
    const entry = 'index-AbC123xy.js'; // External builds can reuse fingerprint-looking URLs, too.
    await mkdir(assets, { recursive: true });
    await writeFile(path.join(webDistDir, 'index.html'), `<script type="module" src="/assets/${entry}"></script>`);
    await writeFile(path.join(assets, entry), "import './answers.js';");
    await writeFile(path.join(assets, 'answers.js'), 'export const label = "first"');
    await writeFile(path.join(assets, 'answers.css'), '.chat { color: black }');
    ctx = await createApp({ agyMode: 'mock', webDistDir, dataRoot: path.join(root, 'data'), installDocRuntime: 'off' });
    const app = ctx.app;
    for (const name of [entry, 'answers.js', 'answers.css']) {
      const res = await app.inject({ method: 'GET', url: '/assets/' + name });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('public, no-cache');
    }

    const url = '/assets/answers.js';
    const initial = await app.inject({ method: 'GET', url });
    expect(initial.headers.etag).toBeTruthy();
    const headers = { 'if-none-match': String(initial.headers.etag) };
    expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(304);
    const revised = 'export const label = "revised view"';
    await writeFile(path.join(assets, 'answers.js'), revised);
    const updated = await app.inject({ method: 'GET', url, headers });
    expect(updated.statusCode).toBe(200);
    expect(updated.body).toBe(revised);
    expect(updated.headers.etag).not.toBe(initial.headers.etag);
  } finally {
    try { await ctx?.shutdown(); } finally { await rm(root, { recursive: true, force: true }); }
  }
});
