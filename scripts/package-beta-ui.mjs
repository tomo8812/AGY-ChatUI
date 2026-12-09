#!/usr/bin/env node
// Create and verify the dev-only static archive. Stable runtime assets are never read.
import * as fs from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

export const archiveName = 'beta-ui.tar.gz';
export const versionPattern = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const shaPattern = /^[a-f0-9]{40}$/;
const assetNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,190}\.(?:js|mjs|css|woff2?|ttf|otf|svg|png|jpe?g|webp|avif|wasm)$/;
const maxArchive = 32 * 1024 * 1024;
const maxExtracted = 64 * 1024 * 1024;

const fail = (message) => { throw new Error(message); };
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isAsset = (name) => (assetNamePattern.test(name) && !/^(?:sw|service[-_]?worker)(?:[.-]|$)/i.test(name));

export function buildIdentity(version, commitSha) {
  if (!versionPattern.test(version)) fail('Expected a beta version in X.Y.Z form');
  if (!shaPattern.test(commitSha)) fail('Expected a 40-character lowercase commit SHA');
  return { channel: 'beta', apiVersion: 1, version, tag: 'beta-v' + version, commitSha };
}

function compareVersions(a, b) {
  const parts = a.split('.').map(Number), other = b.split('.').map(Number);
  return parts[0] - other[0] || parts[1] - other[1] || parts[2] - other[2];
}

export function selectVersion(allTags, ownTags, explicit = '') {
  const versions = (list) => list.filter((item) => item.startsWith('beta-v') && versionPattern.test(item.slice(6)))
    .map((item) => item.slice(6)).sort(compareVersions);
  const latest = versions(allTags).at(-1);
  const current = versions(ownTags).at(-1);
  if (explicit && !versionPattern.test(explicit)) fail('Explicit beta version must be X.Y.Z');
  if (explicit && latest && compareVersions(explicit, latest) <= 0 && explicit !== current) {
    fail('Explicit beta version must be newer than the last beta tag');
  }
  if (explicit) return explicit;
  if (current) return current; // A workflow retry must not publish a second version for a SHA already tagged.
  if (!latest) return '1.0.0';
  const parts = latest.split('.').map(Number);
  const next = [parts[0], parts[1], parts[2] + 1].join('.');
  if (!versionPattern.test(next)) fail('Beta patch counter exhausted; dispatch with a new minor version');
  return next;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) fail(`${command}: ${result.stderr.trim() || result.status}`);
  return result.stdout;
}

function noLinks(filePath, expected) {
  const info = fs.lstatSync(filePath);
  if (expected === 'file' ? !info.isFile() : !info.isDirectory()) fail(`Unexpected file type: ${basename(filePath)}`);
  return info;
}

function validateIndex(html, assets) {
  const entries = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1]);
  if (!/<script\b[^>]*\btype=["']module["']/i.test(html) || !entries.some((item) => /\.m?js$/.test(item))) {
    fail('Beta HTML is missing a module entry');
  }
  if (entries.length === 0 || entries.some((item) => !item.startsWith('/beta/assets/') || !assets.has(item.slice(13)))) {
    fail('Beta HTML references an asset outside its verified bundle');
  }
  if (/<base\b|<link\b[^>]*\bmanifest\b/i.test(html)) fail('Beta HTML must not install a PWA or replace its base');
}

function octal(bytes) {
  const value = bytes.toString('ascii').replace(/\0.*$/, '').trim();
  if (!/^[0-7]+$/.test(value)) fail('Invalid tar numeric field');
  return Number.parseInt(value, 8);
}

function tarEntries(archive) {
  const plain = gunzipSync(archive, { maxOutputLength: maxExtracted });
  const entries = new Map();
  let offset = 0;
  while (offset + 512 <= plain.length) {
    const header = plain.subarray(offset, offset + 512);
    if (header.every((value) => value === 0)) {
      if (plain.length - offset < 1024 || !plain.subarray(offset).every((value) => value === 0)) fail('Invalid tar trailer');
      return entries;
    }
    if (header.subarray(257, 263).toString('ascii') !== 'ustar\0') fail('Expected an ordinary ustar archive');
    const headerSum = header.reduce((acc, byte, index) => acc + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (headerSum !== octal(header.subarray(148, 156))) fail('Invalid tar header checksum');
    const field = (start, end) => header.subarray(start, end).toString('utf8').split('\0')[0];
    const prefix = field(345, 500);
    const name = (prefix ? prefix + '/' : '') + field(0, 100);
    const mode = header[156];
    const size = octal(header.subarray(124, 136));
    const start = offset + 512;
    const end = start + size;
    if (end > plain.length || entries.has(name) || entries.size >= 2048) fail('Invalid/duplicate tar member');
    if (name === 'assets/') {
      if (mode !== 53 || size !== 0) fail('Invalid assets directory entry');
    } else {
      if (mode !== 48 || size === 0 || (name !== 'index.html' && name !== 'BUILD_INFO.json' &&
        (!name.startsWith('assets/') || !isAsset(name.slice(7))))) fail('Unexpected beta tar member');
    }
    entries.set(name, plain.subarray(start, end));
    offset = start + Math.ceil(size / 512) * 512;
  }
  return fail('Missing tar trailer');
}

export function verifyArchive(outDir, version, commitSha) {
  const expected = buildIdentity(version, commitSha);
  const archivePath = join(outDir, archiveName);
  const checksumPath = archivePath + '.sha256';
  if (noLinks(archivePath, 'file').size > maxArchive || noLinks(checksumPath, 'file').size > 1024) fail('Oversized beta archive/checksum');
  const bytes = fs.readFileSync(archivePath);
  const checksum = digest(bytes);
  if (fs.readFileSync(checksumPath, 'utf8') !== `${checksum}  ${archiveName}\n`) fail('Beta archive checksum mismatch');
  const members = tarEntries(bytes);
  if (!members.has('index.html') || !members.has('BUILD_INFO.json') || !members.has('assets/')) fail('Incomplete beta archive');
  const meta = JSON.parse(members.get('BUILD_INFO.json').toString('utf8'));
  if (Object.keys(meta).length !== 5 || Object.entries(expected).some(([k, v]) => meta[k] !== v)) fail('Beta manifest identity mismatch');
  const assets = new Set([...members.keys()].filter((name) => name.startsWith('assets/') && name !== 'assets/').map((name) => name.slice(7)));
  validateIndex(members.get('index.html').toString('utf8'), assets);
  return { ...expected, checksum, assets: assets.size };
}

export function packageBeta(dist, outDir, version, commitSha) {
  const expected = buildIdentity(version, commitSha);
  noLinks(dist, 'dir');
  const index = join(dist, 'index.html');
  const assetsPath = join(dist, 'assets');
  const distNames = fs.readdirSync(dist).sort();
  if (distNames.length !== 2 || distNames[0] !== 'assets' || distNames[1] !== 'index.html') {
    fail('Beta dist must contain only index.html and assets/');
  }
  let unpacked = noLinks(index, 'file').size;
  noLinks(assetsPath, 'dir');
  const assetNames = fs.readdirSync(assetsPath).sort();
  if (!assetNames.length || assetNames.length > 2045) fail('Beta asset count is not supported');
  for (const name of assetNames) {
    if (!isAsset(name)) fail('Unexpected beta asset: ' + name);
    const length = noLinks(join(assetsPath, name), 'file').size;
    if (!length) fail('Empty beta asset: ' + name);
    unpacked += length;
  }
  if (unpacked > maxExtracted - 2 * 1024 * 1024) fail('Beta dist is too large');
  validateIndex(fs.readFileSync(index, 'utf8'), new Set(assetNames));
  fs.mkdirSync(outDir, { recursive: true });
  const stage = fs.mkdtempSync(join(tmpdir(), 'agy-beta-package-'));
  const output = join(outDir, archiveName);
  const checksum = output + '.sha256';
  const installed = [];
  try {
    const source = join(stage, 'source');
    fs.mkdirSync(join(source, 'assets'), { recursive: true, mode: 0o755 });
    fs.chmodSync(join(source, 'assets'), 0o755);
    fs.copyFileSync(index, join(source, 'index.html'));
    fs.writeFileSync(join(source, 'BUILD_INFO.json'), JSON.stringify(expected, null, 2) + '\n');
    for (const name of assetNames) fs.copyFileSync(join(assetsPath, name), join(source, 'assets', name));
    for (const name of ['index.html', 'BUILD_INFO.json', ...assetNames.map((name) => 'assets/' + name)]) fs.chmodSync(join(source, name), 0o644);
    const archivePath = join(stage, archiveName);
    run('tar', ['--format=ustar', '--sort=name', '--numeric-owner', '--owner=0', '--group=0', '--mtime=@0',
      '-C', source, '-czf', archivePath, 'BUILD_INFO.json', 'index.html', 'assets'], { env: { ...process.env, LC_ALL: 'C', TAR_OPTIONS: '' } });
    const shaPath = archivePath + '.sha256';
    fs.writeFileSync(shaPath, `${digest(fs.readFileSync(archivePath))}  ${archiveName}\n`, { flag: 'wx' });
    const checked = verifyArchive(stage, version, commitSha);
    fs.copyFileSync(archivePath, output, fs.constants.COPYFILE_EXCL);
    installed.push(output);
    fs.copyFileSync(shaPath, checksum, fs.constants.COPYFILE_EXCL);
    installed.push(checksum);
    return checked;
  } catch (error) {
    for (const file of installed) fs.rmSync(file, { force: true });
    throw error;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function cli([command, ...args]) {
  if (command === 'resolve' && args.length <= 1) {
    const tags = (extra) => run('git', ['tag', '--list', ...extra, 'beta-v*']).trim().split(/\s+/);
    const commit = run('git', ['rev-parse', 'HEAD']).trim();
    return buildIdentity(selectVersion(tags([]), tags(['--points-at', commit]), args[0]), commit);
  }
  if (command === 'package' && args.length === 4) return packageBeta(resolve(args[0]), resolve(args[1]), args[2], args[3]);
  if (command === 'verify' && args.length === 3) return verifyArchive(resolve(args[0]), args[1], args[2]);
  return fail('Usage: package-beta-ui.mjs resolve [X.Y.Z] | package DIST OUT VERSION SHA | verify OUT VERSION SHA');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(cli(process.argv.slice(2)))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
