import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const updater = fileURLToPath(new URL('../deploy/update-beta-ui.sh', import.meta.url));
const BUNDLE = 'beta-ui.tar.gz';
const CHECKSUM = BUNDLE + '.sha256';
const SHA = 'a'.repeat(40);
const FAKE_CURL = String.raw`#!/usr/bin/env python3
import json, sys
from pathlib import Path
args = sys.argv[1:]
cfg = json.loads(Path(__file__).with_name("fake.json").read_text())
url = args[args.index("--url") + 1]
out = Path(args[args.index("--output") + 1])
headers = sys.stdin.read()
with Path(__file__).with_name("requests.log").open("a") as f:
    print(url, file=f)
assert "sample_token" not in repr(args)
assert ("Authorization: Bearer sample_token" in headers) == cfg.get("auth", False)
prefix = "https://api.github.com/repos/owner/project"
if url.startswith(prefix + "/releases?"):
    part = int(url.split("page=")[-1])
    data = cfg["pages"].get(str(part), [])
    out.write_text(json.dumps(data))
elif url.startswith(prefix + "/git/ref/tags/"):
    tag = url.split("/")[-1]
    out.write_text(json.dumps({"ref":"refs/tags/" + tag, "object":{"type":"commit","sha":cfg["tag_sha"]}}))
else:
    file = cfg["downloads"].get(url)
    if file is None:
        sys.exit(22)
    out.write_bytes(Path(file).read_bytes())
`;
const MAKE_TAR = String.raw`
import io, json, sys, tarfile
archive, tag, sha, kind = sys.argv[1:]
with tarfile.open(archive, "w:gz", format=tarfile.USTAR_FORMAT) as t:
    def add(name, blob):
        info = tarfile.TarInfo(name)
        info.size = len(blob)
        t.addfile(info, io.BytesIO(blob))
    metadata = {"channel":"beta","apiVersion":2 if kind == "incompatible" else 1,
                "version":tag[6:],"tag":tag,"commitSha":sha}
    add("BUILD_INFO.json", json.dumps(metadata).encode())
    name = "app-good.js"
    href = "absent.js" if kind == "missing_asset" else name
    add("index.html", ('<script type="module" src="/beta/assets/' + href + '"></script>').encode())
    add("assets/" + name, b"console.info('beta fixture')")
    if kind == "extra_runtime":
        add("server/index.js", b"state must never be installed here")
    if kind == "duplicate":
        add("assets/" + name, b"duplicate")
    if kind == "link":
        info=tarfile.TarInfo("assets/linked.js")
        info.type=tarfile.SYMTYPE
        info.linkname = "app-good.js"
        t.addfile(info)
`;

function fixture(t, auth = false) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'beta-update-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'beta-ui-releases');
  const stable = path.join(dir, 'stable.txt');
  fs.writeFileSync(stable, 'kept stable');
  const shim = path.join(dir, 'curl');
  fs.writeFileSync(shim, FAKE_CURL, { mode: 0o755 });
  const cfg = { auth, tag_sha: SHA, pages: {}, downloads: {} };
  const vars = { ...process.env, CURL_BIN: shim, GITHUB_READ_TOKEN: auth ? 'sample_token' : '', GITHUB_TOKEN: '', GH_TOKEN: '' };
  let nextId = 10;
  function rel(tag, { draft = false, prerelease = true, kind = 'good', commit = SHA, incomplete = false, corrupt = false } = {}) {
    const files = [];
    if (!incomplete) {
      const name = path.join(dir, tag + '.' + kind + '.' + nextId);
      const tar = spawnSync('python3', ['-c', MAKE_TAR, name, tag, commit, kind], { encoding: 'utf8' });
      assert.equal(tar.status, 0, tar.stderr);
      const digest = createHash('sha256').update(fs.readFileSync(name)).digest('hex');
      fs.writeFileSync(name + '.sha', (corrupt ? '0'.repeat(64) : digest) + '  ' + BUNDLE + '\n');
      for (const [asset, source] of [[BUNDLE, name], [CHECKSUM, name + '.sha']]) {
        const id = ++nextId;
        files.push({ name: asset, id, size: fs.statSync(source).size, state: 'uploaded' });
        const url = auth ? `https://api.github.com/repos/owner/project/releases/assets/${id}`
          : `https://github.com/owner/project/releases/download/${tag}/${asset}`;
        cfg.downloads[url] = source;
      }
    }
    return { tag_name: tag, draft, prerelease, published_at: '2026-12-09T01:00:00Z', assets: files };
  }
  function run(...releases) {
    cfg.pages = { 1: releases };
    return runPages(cfg.pages);
  }
  function runPages(pages) {
    cfg.pages = pages;
    fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify(cfg));
    return spawnSync('bash', [updater, 'owner/project', root], { env: vars, encoding: 'utf8' });
  }
  const pointer = () => JSON.parse(fs.readFileSync(path.join(root, 'active.json'), 'utf8'));
  const requestLog = () => fs.readFileSync(path.join(dir, 'requests.log'), 'utf8');
  const installation = (tag) => path.join(root, 'releases', tag);
  return { cfg, root, dir, rel, run, runPages, pointer, requestLog, installation, stable };
}

test('separate beta release versions select the latest numeric published prerelease and do not affect main', (t) => {
  const f = fixture(t);
  const old = f.rel('beta-v1.9.2');
  const latest = f.rel('beta-v1.10.0');
  const drafts = [
    f.rel('beta-v4.0.0', { draft: true, incomplete: true }),
    f.rel('beta-v5.0.0', { prerelease: false, incomplete: true }),
    f.rel('v99.99.99', { prerelease: false, incomplete: true }),
  ];
  assert.equal(f.run(old, ...drafts).status, 0);
  assert.deepEqual(f.pointer(), { current: 'beta-v1.9.2', previous: null });
  // Highest version is documented on a later API page, not in date order.
  const fillers = Array.from({ length: 99 }, (_, i) => ({ tag_name: `v20.0.${i}`, draft: false, prerelease: false }));
  const upgrade = f.runPages({ 1: [old, ...fillers], 2: [latest, ...drafts] });
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.deepEqual(f.pointer(), { current: 'beta-v1.10.0', previous: 'beta-v1.9.2' });
  assert.deepEqual(fs.readdirSync(f.installation('beta-v1.10.0')).sort(), ['BUILD_INFO.json', 'assets', 'index.html']);
  assert.ok(fs.existsSync(f.installation('beta-v1.9.2')));
  const before = f.requestLog();
  assert.equal(f.run(old).status, 0);
  assert.doesNotMatch(f.requestLog().slice(before.length), /releases\/download|git\/ref/);
  assert.deepEqual(f.pointer(), { current: 'beta-v1.10.0', previous: 'beta-v1.9.2' });
  assert.equal(fs.readFileSync(f.stable, 'utf8'), 'kept stable');
});

test('authenticated download uses verified GitHub numeric asset IDs and does not expose token in argv', (t) => {
  const f = fixture(t, true);
  const result = f.run(f.rel('beta-v2.0.0'));
  assert.equal(result.status, 0, result.stderr);
  assert.match(f.requestLog(), /\/releases\/assets\/\d+/);
  assert.doesNotMatch(f.requestLog(), /github\.com\/owner\/project\/releases\/download|sample_token/);
  assert.deepEqual(f.pointer(), { current: 'beta-v2.0.0', previous: null });
});

test('a stable-only repository leaves the beta channel uninitialized', (t) => {
  const f = fixture(t);
  const result = f.run(f.rel('v3.0.0', { prerelease: false, incomplete: true }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(f.root, 'active.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'releases')), false);
  assert.equal(fs.readFileSync(f.stable, 'utf8'), 'kept stable');
});

for (const [description, options, error] of [
  ['bad checksum', { corrupt: true }, /checksum mismatch/],
  ['different tagged commit', { commit: 'b'.repeat(40) }, /metadata does not match/],
  ['incompatible API', { kind: 'incompatible' }, /API contract/],
  ['missing entry asset', { kind: 'missing_asset' }, /references missing/],
  ['extra runtime file', { kind: 'extra_runtime' }, /unexpected archive path/],
  ['duplicate entry', { kind: 'duplicate' }, /duplicate archive entry/],
  ['non-regular entry', { kind: 'link' }, /non-regular/],
  ['incomplete highest release', { incomplete: true }, /missing a unique beta archive/],
]) {
  test(description + ' leaves both active and previous beta installations intact', (t) => {
    const f = fixture(t);
    const first = f.run(f.rel('beta-v1.0.0'));
    assert.equal(first.status, 0, first.stderr);
    const second = f.run(f.rel('beta-v1.0.1'));
    assert.equal(second.status, 0, second.stderr);
    const current = f.pointer();
    const result = f.run(f.rel('beta-v1.0.7', options));
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.deepEqual(f.pointer(), current);
    assert.ok(fs.existsSync(f.installation(current.current)));
    assert.ok(fs.existsSync(f.installation(current.previous)));
    assert.equal(fs.existsSync(f.installation('beta-v1.0.7')), false);
    assert.equal(fs.readFileSync(f.stable, 'utf8'), 'kept stable');
  });
}

test('recovery after interrupted activation verifies existing release bytes without replacing them', (t) => {
  const f = fixture(t);
  const a = f.rel('beta-v1.0.0');
  const b = f.rel('beta-v1.0.1');
  assert.equal(f.run(a).status, 0);
  const previous = fs.readFileSync(path.join(f.root, 'active.json'));
  assert.equal(f.run(b).status, 0);
  fs.writeFileSync(path.join(f.root, 'active.json'), previous);
  const recovered = f.run(b);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(f.pointer().current, 'beta-v1.0.1');
  fs.writeFileSync(path.join(f.root, 'active.json'), previous);
  const suspect = path.join(f.installation('beta-v1.0.1'), 'assets/app-good.js');
  fs.writeFileSync(suspect, 'locally altered');
  assert.match(f.run(b).stderr, /cannot be overwritten/);
  assert.equal(f.pointer().current, 'beta-v1.0.0');
  assert.equal(fs.readFileSync(suspect, 'utf8'), 'locally altered');
});
