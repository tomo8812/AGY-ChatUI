import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { v1ViewAliases, openUiMarkdownExpose, openUiMarkdownOptimizeDeps } from './build/openui-v1-views';
import { appsSdkUiPlugin, v87ChatKitTransformPlugin } from './build/apps-sdk-ui-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import {assertProductionModulePaths,assertProductionModuleContent} from './build/production-boundary';

function resolveWebBuildVersion(): string {
  const fromEnv = (process.env.VITE_APP_VERSION || process.env.APP_VERSION || '').trim();
  if (fromEnv) return fromEnv.replace(/^v/, '');
  try {
    const rootPkg = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')
    ) as { version?: string };
    if (rootPkg.version) return rootPkg.version;
  } catch {
    // ignore
  }
  return '1.0.0';
}

function resolveWebCommitSha(): string {
  const fromEnv = (process.env.VITE_APP_COMMIT_SHA || process.env.GITHUB_SHA || '').trim();
  if (fromEnv) return fromEnv.slice(0, 8);
  try {
    return execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], {
      cwd: path.resolve(import.meta.dirname, '..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

export default defineConfig({
  resolve: {alias:v1ViewAliases},
  optimizeDeps: openUiMarkdownOptimizeDeps,
  plugins: [appsSdkUiPlugin(import.meta.dirname), openUiMarkdownExpose, react(), v87ChatKitTransformPlugin(import.meta.dirname), {
    name:'production-module-boundary',
    apply:'build',
    generateBundle(_options,bundle){
      const ids=Object.values(bundle).flatMap(chunk=>chunk.type==='chunk'?Object.keys(chunk.modules):[]);
      const root=path.resolve(import.meta.dirname,'..');
      assertProductionModulePaths(ids,root);
      for(const id of new Set(ids)){
        const file=id.split(/[?#]/)[0];
        if(!path.isAbsolute(file)||!/\.[cm]?[jt]sx?$/.test(file))continue;
        const rel=path.relative(root,file).split(path.sep).join('/');
        if(rel.startsWith('../')||rel.split('/').includes('node_modules'))continue;
        assertProductionModuleContent(rel,fs.readFileSync(file,'utf8'));
      }
    },
  }],
  define: {
    __APP_VERSION__: JSON.stringify(resolveWebBuildVersion()),
    __APP_COMMIT_SHA__: JSON.stringify(resolveWebCommitSha()),
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api/ws': {
        target: 'ws://127.0.0.1:3000',
        ws: true,
        changeOrigin: true,
      },
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'v87-theme',
              test: /[\\/]src[\\/]v87[\\/](?:styles\.ts|.*\.css)$|virtual:v87-sdk\.css/,
              priority: 35,
            },
            {
              name: 'vendor-react',
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'vendor-hljs',
              test: /[\\/]node_modules[\\/]highlight\.js[\\/]/,
              priority: 25,
            },
            {
              name: 'vendor-katex',
              test: /[\\/]node_modules[\\/]katex[\\/]/,
              priority: 22,
            },
            {
              name: 'vendor-markdown',
              test: /[\\/]node_modules[\\/](react-markdown|remark-.*|rehype-.*|unified|mdast-.*|hast-.*|micromark.*|unist-.*|vfile.*|property-information|comma-separated-tokens|space-separated-tokens|dompurify)[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
