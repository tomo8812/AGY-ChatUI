// A disposable real server process for crash/restart acceptance. Production
// code has no fault-injection endpoints or knobs.
import path from 'node:path';
import { createApp } from '../../src/app.js';
import { registerAndSeedAgy } from '../helpers/test-harness.js';

const [dataRoot, pauseArgument] = process.argv.slice(2);
if (!dataRoot || pauseArgument === undefined) throw new Error('Missing isolated test server arguments');
const pauseAfter = Number(pauseArgument);
const ctx = await createApp({
  nodeEnv: 'test', host: '127.0.0.1', port: 0, agyMode: 'mock',
  dataRoot, builtinSkillsDir: path.join(dataRoot, '.empty-builtin-skills'),
  docRuntimeDir: path.join(dataRoot, '.empty-doc-runtime'), installDocRuntime: 'off',
  maxConcurrentAcp: 1, maxAcpPerUser: 1, allowPublicSignup: true, secureCookies: 'never',
});
if (pauseAfter >= 0) {
  const realIngest = ctx.artifactService.ingestWorkspaceFile.bind(ctx.artifactService);
  const adopted: Array<{ id: string; relPath: string; revision: number }> = [];
  ctx.artifactService.ingestWorkspaceFile = async (params) => {
    if (adopted.length === pauseAfter) {
      process.send?.({ type: 'paused', adopted, nextPath: params.relPath });
      // Hold until the test kills this process, not until any wall-clock delay.
      await new Promise<never>(() => {});
    }
    const result = await realIngest(params);
    const { id, relPath, revision } = result.artifact;
    adopted.push({ id, relPath, revision });
    return result;
  };
}
const baseUrl = await ctx.app.listen({ host: '127.0.0.1', port: 0 });
if (pauseAfter >= 0) {
  await registerAndSeedAgy({ baseUrl, ctx }, 'acceptance_crash', 'user:acceptance-crash@gmail.com');
}
process.on('message', (message) => {
  if (message === 'shutdown') {
    void ctx.shutdown().then(() => process.exit(0));
  }
});
process.send?.({ type: 'ready', baseUrl });
