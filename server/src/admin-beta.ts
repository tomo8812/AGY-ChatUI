import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { hashPassword } from './auth/password.js';
import { AppDatabase } from './db/database.js';

const databaseName = 'preview.sqlite';
const markerName = '.admin-beta-secret';

function betaRoot(): string {
  const root = process.env.AGY_BETA_DATA_ROOT;
  if (!root || !path.isAbsolute(root) || path.normalize(root) === path.parse(root).root) {
    throw new Error('Set AGY_BETA_DATA_ROOT to a new absolute path dedicated to beta.');
  }
  return path.resolve(root);
}

function ensurePrivateDirectory(root: string): void {
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0) {
    throw new Error('The beta data directory must be a real, private directory (0700).');
  }
}

function readMarker(root: string): string {
  ensurePrivateDirectory(root);
  const marker = path.join(root, markerName);
  const stat = fs.lstatSync(marker);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error('Invalid beta marker permissions.');
  const secret = fs.readFileSync(marker, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invalid beta marker.');
  return secret;
}

async function addAdmin(root: string, username: string | undefined): Promise<void> {
  const name = username?.trim().toLowerCase();
  if (!name || !/^[a-z0-9_.-]{2,40}$/.test(name)) throw new Error('Usage: npm run beta:init -- <username>');
  if (process.stdin.isTTY) throw new Error('Pipe a password over stdin; do not pass it as an argument.');
  let password = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    password += chunk;
    if (password.length > 130) throw new Error('Password must contain 12–128 characters.');
  }
  password = password.replace(/\r?\n$/, '');
  if (password.length < 12 || /[\r\n]/.test(password)) throw new Error('Password must contain 12–128 characters.');
  const passwordHash = await hashPassword(password);
  try {
    fs.mkdirSync(root, { mode: 0o700 });
    fs.writeFileSync(path.join(root, markerName), crypto.randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  readMarker(root);
  const dbPath = path.join(root, databaseName);
  if (fs.lstatSync(dbPath, { throwIfNoEntry: false })?.isFile() === false) throw new Error('Invalid beta database path.');
  const db = new AppDatabase(dbPath);
  try {
    if (db.findUserByUsername(name)) throw new Error('This beta account already exists; it was not modified.');
    const id = crypto.randomUUID();
    db.createUser({ id, username: name, displayName: name, passwordHash, role: 'admin', profileDir: path.join(root, 'profiles', id) });
  } finally {
    db.close();
  }
  console.log(`Created beta administrator: ${name}`);
}

async function start(root: string): Promise<void> {
  const sessionSecret = readMarker(root);
  const dbPath = path.join(root, databaseName);
  if (!fs.lstatSync(dbPath).isFile()) throw new Error('Run beta:init first.');
  const port = Number(process.env.AGY_BETA_PORT ?? 3100);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid AGY_BETA_PORT.');
  const host = '127.0.0.1';
  const ctx = await createApp({
    adminBeta: true, allowPublicSignup: false, host, port, trustProxy: false,
    publicOrigin: `http://${host}:${port}`, secureCookies: 'never', dataRoot: root, dbPath, sessionSecret,
    profilesRoot: path.join(root, 'profiles'), workspacesRoot: path.join(root, 'workspaces'),
    projectsRoot: path.join(root, 'projects'), uploadsRoot: path.join(root, 'uploads'),
    artifactsCacheRoot: path.join(root, 'artifacts-cache'), artifactHistoryRoot: path.join(root, 'artifact-history'),
    webDistDir: path.resolve(import.meta.dirname, '../../web/dist'),
  });
  process.once('SIGINT', () => void ctx.shutdown());
  process.once('SIGTERM', () => void ctx.shutdown());
  try {
    await ctx.app.listen({ host, port });
  } catch (error) {
    await ctx.shutdown();
    throw error;
  }
  console.log(`Administrator beta: http://${host}:${port}`);
}

async function main(): Promise<void> {
  const [command, username] = process.argv.slice(2);
  if (command === 'init') await addAdmin(betaRoot(), username);
  else if (command === 'start') await start(betaRoot());
  else throw new Error('Use beta:init or beta:start.');
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Beta launcher failed.');
  process.exitCode = 1;
});
