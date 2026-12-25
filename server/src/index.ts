import { createApp } from './app.js';

async function main(): Promise<void> {
  const ctx = await createApp();

  const onSignal = async (signal: string) => {
    console.log(`Received ${signal}, shutting down cleanly...`);
    try {
      await ctx.shutdown();
      process.exit(0);
    } catch (error) {
      console.error('Server shutdown failed:', error);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void onSignal('SIGINT'));
  process.on('SIGTERM', () => void onSignal('SIGTERM'));

  await ctx.app.listen({ host: ctx.config.host, port: ctx.config.port });
  console.log(
    `Antigravity Chat UI v${ctx.buildInfo.version}${ctx.buildInfo.shortSha ? ` (${ctx.buildInfo.shortSha})` : ''} listening on http://${ctx.config.host}:${ctx.config.port} (agyMode=${ctx.config.agyMode}, agyBin=${ctx.config.agyBin})`
  );
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
