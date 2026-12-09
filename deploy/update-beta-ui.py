"""Install a verified, UI-only GitHub beta release; never modify the stable app."""
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile


API_VERSION = 1
REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", re.ASCII)
TAG = re.compile(r"beta-v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})", re.ASCII)
SHA = re.compile(r"[0-9a-f]{40}", re.ASCII)
ASSET = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}", re.ASCII)
ARCHIVE = "beta-ui.tar.gz"
CHECKSUM = ARCHIVE + ".sha256"
JSON_LIMIT = 8 * 1024 * 1024
ARCHIVE_LIMIT = 64 * 1024 * 1024
EXPANDED_LIMIT = 144 * 1024 * 1024
ASSET_LIMIT = 32 * 1024 * 1024
MAX_ASSETS = 2048
MAX_FILES = MAX_ASSETS + 3


class UpdateError(Exception):
    pass


def unique_json_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise UpdateError("duplicate JSON field")
        result[key] = value
    return result


def read_json(file, limit=JSON_LIMIT):
    if file.stat().st_size > limit:
        raise UpdateError("oversized JSON")
    return json.loads(file.read_text(encoding="utf-8"), object_pairs_hook=unique_json_keys)


def curl(url, out, size_limit, accept="application/vnd.github+json", token=""):
    # Auth headers are sent via stdin, not exposed in the process command line.
    # Do not forward credentials to a different origin on a GitHub redirect.
    headers = (
        f"Accept: {accept}\n"
        f"X-GitHub-Api-Version: 2022-11-28\n"
        f"{'Authorization: Bearer ' + token + chr(10) if token else ''}"
    )
    args = [
        os.environ.get("CURL_BIN") or "curl", "-q", "--fail", "--silent",
        "--proto", "=https", "--proto-redir", "=https", "--location", "--max-redirs", "3",
        "--connect-timeout", "8", "--max-time", "60", "--max-filesize", str(size_limit),
        "--header", "@-", "--output", str(out), "--url", url,
    ]
    subprocess.run(args, input=headers, text=True, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, check=True, timeout=65)
    if not out.is_file() or out.stat().st_size > size_limit:
        raise UpdateError("invalid download size")


def version(tag):
    match = TAG.fullmatch(tag) if isinstance(tag, str) else None
    if not match:
        raise UpdateError("invalid beta tag")
    return tuple(int(part) for part in match.groups())


def discover(api, tmp, token):
    """Use all bounded release pages; published order is not SemVer order."""
    candidates = {}
    listing = tmp / "releases.json"
    for page in range(1, 21):
        curl(f"{api}/releases?per_page=100&page={page}", listing, JSON_LIMIT, token=token)
        data = read_json(listing)
        if not isinstance(data, list) or len(data) > 100:
            raise UpdateError("invalid release listing")
        for entry in data:
            if not isinstance(entry, dict):
                raise UpdateError("invalid release record")
            tag = entry.get("tag_name")
            if (not isinstance(tag, str) or not TAG.fullmatch(tag)
                    or entry.get("prerelease") is not True or entry.get("draft") is not False
                    or not isinstance(entry.get("published_at"), str) or not entry["published_at"]):
                continue
            if tag in candidates:
                raise UpdateError("duplicate beta release tag")
            candidates[tag] = entry
        if len(data) < 100:
            break
    else:
        raise UpdateError("release listing reached pagination limit")
    return max(candidates.values(), key=lambda r: version(r["tag_name"]), default=None)


def tag_sha(api, tag, tmp, token):
    response = tmp / "tag.json"
    endpoint = f"{api}/git/ref/tags/{tag}"
    for depth in range(5):
        curl(endpoint, response, 256 * 1024, token=token)
        record = read_json(response, 256 * 1024)
        if not isinstance(record, dict):
            raise UpdateError("invalid tag metadata")
        if depth == 0 and record.get("ref") != f"refs/tags/{tag}":
            raise UpdateError("release tag did not resolve to the expected ref")
        if depth > 0 and record.get("sha") != lookup:
            raise UpdateError("annotated tag identity changed")
        obj = record.get("object")
        if not isinstance(obj, dict) or not isinstance(obj.get("sha"), str) or not SHA.fullmatch(obj["sha"]):
            raise UpdateError("invalid tag target")
        if obj.get("type") == "commit":
            return obj["sha"]
        if obj.get("type") != "tag":
            raise UpdateError("release tag does not reference a commit")
        lookup = obj["sha"]
        endpoint = f"{api}/git/tags/{lookup}"
    raise UpdateError("annotated tag limit exceeded")


def download(repo, api, release, tmp, token):
    assets = release.get("assets")
    if not isinstance(assets, list):
        raise UpdateError("release is missing its asset list")
    for filename, limit in ((CHECKSUM, 512), (ARCHIVE, ARCHIVE_LIMIT)):
        selected = [a for a in assets if isinstance(a, dict) and a.get("name") == filename]
        if len(selected) != 1:
            raise UpdateError("release is missing a unique beta archive or checksum")
        asset = selected[0]
        size = asset.get("size")
        asset_id = asset.get("id")
        if (asset.get("state") != "uploaded" or type(asset_id) is not int or asset_id < 1
                or type(size) is not int or not 0 < size <= limit):
            raise UpdateError("invalid release asset metadata")
        if token:
            url = f"{api}/releases/assets/{asset_id}"
        else:
            url = f"https://github.com/{repo}/releases/download/{release['tag_name']}/{filename}"
        path = tmp / filename
        curl(url, path, limit, accept="application/octet-stream", token=token)
        if path.stat().st_size != size:
            raise UpdateError("release asset size mismatch")
    checksum = (tmp / CHECKSUM).read_text(encoding="ascii")
    pattern = rf"([0-9a-f]{{64}})(?:[ \t]+\*?{re.escape(ARCHIVE)})?\n?"
    match = re.fullmatch(pattern, checksum)
    if not match or digest(tmp / ARCHIVE) != match[1]:
        raise UpdateError("beta archive checksum mismatch")


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(256 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def ensure_dir(path):
    """Check plain directories; do not silently follow a writable symlink."""
    try:
        path.mkdir(mode=0o755)
    except FileExistsError:
        pass
    if not stat.S_ISDIR(path.lstat().st_mode):
        raise UpdateError("beta update directory is not a plain directory")


def plain_file(path):
    return stat.S_ISREG(path.lstat().st_mode)


def read_pointer(root):
    path = root / "active.json"
    try:
        if not plain_file(path):
            raise UpdateError("invalid beta active pointer")
    except FileNotFoundError:
        return None
    pointer = read_json(path, 2048)
    if not isinstance(pointer, dict) or set(pointer) != {"current", "previous"}:
        raise UpdateError("invalid beta active pointer")
    current = version(pointer["current"])
    if pointer["previous"] is not None and version(pointer["previous"]) >= current:
        raise UpdateError("invalid beta version order in active pointer")
    return pointer


def validate_and_extract(tmp, tag, commit):
    # Decompress into bounded scratch before parsing tar headers. The archive
    # reader does not perform extraction, preserve modes, or follow links.
    expanded = tmp / "bundle.tar"
    with gzip.open(tmp / ARCHIVE, "rb") as source, expanded.open("wb") as target:
        total = 0
        while block := source.read(256 * 1024):
            total += len(block)
            if total > EXPANDED_LIMIT:
                raise UpdateError("beta archive exceeds expanded size limit")
            target.write(block)
    result = tmp / "candidate"
    result.mkdir(mode=0o755)
    (result / "assets").mkdir(mode=0o755)
    top = {"BUILD_INFO.json": 4096, "index.html": 512 * 1024}
    required = set(top)
    assets = set()
    seen = set()
    with tarfile.open(expanded, mode="r:") as bundle:
        for member in bundle:
            name = member.name
            if len(seen) >= MAX_FILES or name in seen or member.pax_headers or member.sparse:
                raise UpdateError("invalid, oversized, or duplicate archive entry")
            seen.add(name)
            if member.isdir() and name == "assets" and member.size == 0:
                continue
            if member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE):
                raise UpdateError("non-regular archive file")
            if name in top:
                maximum = top[name]
                required.remove(name)
            elif name.startswith("assets/") and ASSET.fullmatch(name[7:]):
                maximum = ASSET_LIMIT
                assets.add(name)
            else:
                raise UpdateError("unexpected archive path")
            if not 0 < member.size <= maximum or len(assets) > MAX_ASSETS:
                raise UpdateError("archive file exceeds bounds")
            with bundle.extractfile(member) as source, (result / name).open("xb") as target:
                shutil.copyfileobj(source, target, length=256 * 1024)
                target.flush()
                os.fchmod(target.fileno(), 0o644)
                os.fsync(target.fileno())
    if required or not assets:
        raise UpdateError("incomplete beta archive")
    info = read_json(result / "BUILD_INFO.json", 4096)
    expected = {"channel": "beta", "apiVersion": API_VERSION, "version": tag[6:],
                "tag": tag, "commitSha": commit}
    if info != expected or type(info.get("apiVersion")) is not int:
        raise UpdateError("beta release metadata does not match the tag and API contract")
    html = (result / "index.html").read_text(encoding="utf-8")
    references = set(re.findall(r"""(?:src|href)=["']\/beta\/(assets\/[^"']+)["']""", html))
    if not references or not references.issubset(assets):
        raise UpdateError("beta HTML references missing or non-beta assets")
    sync_dir(result / "assets")
    sync_dir(result)
    return result


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def file_manifest(path):
    """Allow recovery of a verified install interrupted before pointer swap."""
    if not stat.S_ISDIR(path.lstat().st_mode) or set(p.name for p in path.iterdir()) != {
        "BUILD_INFO.json", "index.html", "assets",
    }:
        raise UpdateError("existing beta release layout differs")
    assets = path / "assets"
    if not stat.S_ISDIR(assets.lstat().st_mode):
        raise UpdateError("existing beta assets are not a plain directory")
    files = [path / "BUILD_INFO.json", path / "index.html"]
    files.extend(assets.iterdir())
    if len(files) > MAX_FILES:
        raise UpdateError("existing beta release has too many assets")
    output = {}
    for file in files:
        if not plain_file(file) or file.stat().st_size > ASSET_LIMIT:
            raise UpdateError("existing beta release contains an invalid file")
        output[file.relative_to(path)] = digest(file)
    return output


def activate(root, installed, result, tag, pointer, tmp):
    target = installed / tag
    # Directory rename comes first. The existing UI is untouched until a
    # complete, persistent new release is ready on the same filesystem.
    try:
        target.lstat()
    except FileNotFoundError:
        os.rename(result, target)
        sync_dir(installed)
    else:
        if file_manifest(target) != file_manifest(result):
            raise UpdateError("existing beta release cannot be overwritten")
    new_pointer = tmp / "active.json"
    with new_pointer.open("x", encoding="utf-8") as file:
        json.dump({"current": tag, "previous": pointer["current"] if pointer else None}, file)
        file.write("\n")
        file.flush()
        os.fchmod(file.fileno(), 0o644)
        os.fsync(file.fileno())
    os.replace(new_pointer, root / "active.json")
    sync_dir(root)


def main():
    repo, root_arg = sys.argv[1:]
    if not REPO.fullmatch(repo) or any(part in {".", ".."} for part in repo.split("/")):
        raise UpdateError("invalid GitHub repository")
    token = next((os.environ.get(key) for key in ("GITHUB_READ_TOKEN", "GH_TOKEN", "GITHUB_TOKEN")
                  if os.environ.get(key)), "")
    if token and not re.fullmatch(r"[A-Za-z0-9_-]{1,512}", token, re.ASCII):
        raise UpdateError("invalid GitHub read token format")
    root = Path(root_arg).absolute()
    ensure_dir(root)
    lock = os.open(root / ".lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(lock, "rb+") as lock_file:
        if not stat.S_ISREG(os.fstat(lock_file.fileno()).st_mode):
            raise UpdateError("invalid beta updater lock")
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("[beta-update] Another beta update is running; skipping.")
            return
        pointer = read_pointer(root)
        api = f"https://api.github.com/repos/{repo}"
        with tempfile.TemporaryDirectory(prefix=".stage-", dir=root) as staging:
            tmp = Path(staging)
            release = discover(api, tmp, token)
            if release is None:
                print("[beta-update] No published beta release.")
                return
            tag = release["tag_name"]
            if pointer and version(tag) <= version(pointer["current"]):
                print("[beta-update] Beta is current; skipping older or unchanged release.")
                return
            commit = tag_sha(api, tag, tmp, token)
            download(repo, api, release, tmp, token)
            result = validate_and_extract(tmp, tag, commit)
            if tag_sha(api, tag, tmp, token) != commit:
                raise UpdateError("release tag changed during download")
            installed = root / "releases"
            ensure_dir(installed)
            activate(root, installed, result, tag, pointer, tmp)
            print(f"[beta-update] Activated {tag}; stable runtime unchanged.")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as err:
        print(f"[beta-update] GitHub download failed (curl exit {err.returncode}).", file=sys.stderr)
        sys.exit(1)
    except (UpdateError, OSError, ValueError, tarfile.TarError, EOFError, subprocess.TimeoutExpired) as err:
        print(f"[beta-update] {err}", file=sys.stderr)
        sys.exit(1)
