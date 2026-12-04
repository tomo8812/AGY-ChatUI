import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(serverDir, '..');
const sharedDistDir = path.join(repoRoot, 'shared', 'dist');
const serverDistDir = path.join(serverDir, 'dist');
const targetSharedDir = path.join(serverDistDir, 'shared');

fs.mkdirSync(targetSharedDir, { recursive: true });
for (const entry of fs.readdirSync(sharedDistDir, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.js')) {
    fs.copyFileSync(path.join(sharedDistDir, entry.name), path.join(targetSharedDir, entry.name));
  }
}

function rewriteDir(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (fullPath !== targetSharedDir) rewriteDir(fullPath);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const content = fs.readFileSync(fullPath, 'utf8');
    if (!content.includes('/shared/')) continue;
    const relToShared = path.relative(path.dirname(fullPath), targetSharedDir).split(path.sep).join('/');
    const prefix = relToShared.startsWith('.') ? relToShared : `./${relToShared}`;
    const updated = content.replace(/(from\s+['"])(?:\.\.\/)+shared\/([^'"]+['"])/g, `$1${prefix}/$2`);
    if (updated !== content) {
      fs.writeFileSync(fullPath, updated, 'utf8');
    }
  }
}

rewriteDir(serverDistDir);
