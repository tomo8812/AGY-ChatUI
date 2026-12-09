#!/usr/bin/env bash
# Auto-updater for Antigravity Chat UI on Ubuntu (invoked by antigravity-chat-updater.timer).
# Updates strictly from SemVer versioned GitHub Releases (vX.Y.Z tags):
#   - RELEASE_TAG=auto (default): resolves the highest SemVer tag (vX.Y.Z) release
#   - RELEASE_TAG=vX.Y.Z: pins/rolls back to that exact release tag
# Falls back to git pull + local build only when RELEASE_TAG=auto and prebuilt bundles are unavailable.

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/antigravity-chat}"
APP_USER="${APP_USER:-antigravity}"
REMOTE_NAME="${REMOTE_NAME:-origin}"
BRANCH="${BRANCH:-main}"
RELEASE_TAG="${RELEASE_TAG:-auto}"
SERVICE_NAME="${SERVICE_NAME:-antigravity-chat.service}"
ENV_FILE="${ENV_FILE:-/etc/antigravity-chat/env}"
LOCK_FILE="${LOCK_FILE:-/run/antigravity-chat-updater.lock}"
CURL_BIN="${CURL_BIN:-curl}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"
DATA_ROOT="${DATA_ROOT:-/var/lib/antigravity-chat}"
AGY_CANONICAL_BIN="${AGY_CANONICAL_BIN:-/usr/local/bin/agy}"
AGY_BIN="${AGY_BIN:-${AGY_CANONICAL_BIN}}"
AGY_CANDIDATE_PATHS="${AGY_CANDIDATE_PATHS:-}"
AGY_MODE="${AGY_MODE:-}"
AGY_AUTO_UPDATE="${AGY_AUTO_UPDATE:-true}"
AGY_UPDATE_INTERVAL_SEC="${AGY_UPDATE_INTERVAL_SEC:-900}"
AGY_UPDATE_STAMP_FILE="${AGY_UPDATE_STAMP_FILE:-}"

export PATH="/usr/local/bin:/usr/bin:/bin:${PATH}"

if [[ -r "${ENV_FILE}" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  set +a
fi

DATA_ROOT="${DATA_ROOT:-/var/lib/antigravity-chat}"
AGY_CANONICAL_BIN="${AGY_CANONICAL_BIN:-/usr/local/bin/agy}"
AGY_BIN="${AGY_BIN:-${AGY_CANONICAL_BIN}}"
AGY_CANDIDATE_PATHS="${AGY_CANDIDATE_PATHS:-}"
AGY_MODE="${AGY_MODE:-}"
AGY_AUTO_UPDATE="${AGY_AUTO_UPDATE:-true}"
AGY_UPDATE_INTERVAL_SEC="${AGY_UPDATE_INTERVAL_SEC:-900}"
AGY_UPDATE_STAMP_FILE="${AGY_UPDATE_STAMP_FILE:-}"

RELEASE_TAG="${RELEASE_TAG:-auto}"
if [[ "${RELEASE_TAG}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  RELEASE_TAG="v${RELEASE_TAG}"
fi

if [[ ! -d "${APP_DIR}" ]]; then
  echo "[auto-update] Skip: ${APP_DIR} does not exist."
  exit 0
fi

# Prevent overlapping timer runs
if command -v flock >/dev/null 2>&1; then
  if ! mkdir -p "$(dirname "${LOCK_FILE}")" 2>/dev/null; then
    LOCK_FILE="/tmp/antigravity-chat-updater.lock"
  fi
  exec 9>"${LOCK_FILE}"
  if ! flock -n 9; then
    echo "[auto-update] Another update is already running; skipping."
    exit 0
  fi
fi

REPO_OWNER="$(stat -c '%U' "${APP_DIR}")"

run_as_owner() {
  if [[ "$(id -u)" -eq 0 ]] && [[ -n "${REPO_OWNER}" ]] && [[ "${REPO_OWNER}" != "root" ]] && id "${REPO_OWNER}" >/dev/null 2>&1; then
    runuser -u "${REPO_OWNER}" -- env "PATH=${PATH}" "$@"
  else
    "$@"
  fi
}

git_repo() {
  run_as_owner git -c "safe.directory=${APP_DIR}" -C "${APP_DIR}" "$@"
}

infer_github_repo() {
  if [[ -n "${GITHUB_REPO:-}" ]]; then
    echo "${GITHUB_REPO}"
    return 0
  fi
  if [[ -d "${APP_DIR}/.git" ]]; then
    local url
    url="$(git_repo remote get-url "${REMOTE_NAME}" 2>/dev/null || true)"
    if [[ "${url}" =~ github\.com[:/]([^/]+/[^/.]+)(\.git)?$ ]]; then
      echo "${BASH_REMATCH[1]}"
      return 0
    fi
  fi
  return 1
}

list_remote_semver_tags() {
  local gh_repo="$1"
  local raw_tags=""
  if [[ -d "${APP_DIR}/.git" ]]; then
    raw_tags="$(git_repo ls-remote --tags --refs "${REMOTE_NAME}" 'refs/tags/v[0-9]*.[0-9]*.[0-9]*' 2>/dev/null || true)"
  fi
  if [[ -z "${raw_tags}" ]]; then
    raw_tags="$(git ls-remote --tags --refs "https://github.com/${gh_repo}.git" 'refs/tags/v[0-9]*.[0-9]*.[0-9]*' 2>/dev/null || true)"
  fi
  python3 -c '
import re, sys
tags = []
for line in sys.stdin:
    parts = line.strip().split()
    if len(parts) < 2:
        continue
    m = re.match(r"^refs/tags/(v(\d+)\.(\d+)\.(\d+))$", parts[1])
    if m:
        tags.append(((int(m.group(2)), int(m.group(3)), int(m.group(4))), m.group(1)))
for _, name in sorted(tags, key=lambda x: x[0], reverse=True):
    print(name)
' <<< "${raw_tags}"
}

# Connectivity, authorization, and throttling errors are not release absence.
lookup_release_file() {
  local http_status curl_status
  if http_status="$("${CURL_BIN}" -fsSL -w '%{http_code}' "$@" 2>/dev/null)"; then
    return 0
  else
    curl_status=$?
  fi
  if [[ "${curl_status}" -eq 22 && "${http_status}" == "404" ]]; then return 1; fi
  return 2
}

# 0: handled (including current/dirty checkout); 1: no complete release was found;
# 2: lookup or activation failed. Only absence permits the Git fallback.
try_prebuilt_release_update() {
  local gh_repo token tmp_dir
  gh_repo="$(infer_github_repo || true)"
  token="${GITHUB_READ_TOKEN:-${GH_TOKEN:-${GITHUB_TOKEN:-}}}"

  if [[ -z "${gh_repo}" ]]; then
    return 1
  fi

  tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/acy-release-XXXXXX")" || return 2
  trap 'rm -rf "${tmp_dir:-}"; trap - RETURN' RETURN

  local selected_tag="" info_url="" bundle_url="" sha_url="" lookup_status
  local -a release_fields=()
  if [[ -n "${token}" ]]; then
    local release_json="${tmp_dir}/release.json"
    local parsed_release="" api_url="https://api.github.com/repos/${gh_repo}/releases"
    local -a pages=()
    if [[ "${RELEASE_TAG}" == "auto" ]]; then
      # A burst of dev prereleases can hide stable releases on later pages.
      # Keep selecting by SemVer across all pages, not by publication order.
      local page count url exhausted=0
      for ((page=1; page<=20; page++)); do
        release_json="${tmp_dir}/releases-${page}.json"
        url="${api_url}?per_page=30"
        if [[ "${page}" -gt 1 ]]; then url+="&page=${page}"; fi
        if ! lookup_release_file -H "Authorization: Bearer ${token}" \
          -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
          "${url}" -o "${release_json}"; then
          echo "[auto-update] ERROR: Authenticated release lookup failed." >&2
          return 2
        fi
        count="$(python3 -c 'import json,sys; data=json.load(open(sys.argv[1])); assert isinstance(data,list) and len(data)<=30; print(len(data))' "${release_json}")" || return 2
        pages+=("${release_json}")
        if [[ "${count}" -lt 30 ]]; then exhausted=1; break; fi
      done
      if [[ "${exhausted}" -ne 1 ]]; then
        # GitHub's official Latest endpoint excludes draft and prerelease
        # entries. It remains available even after many years of dev releases.
        release_json="${tmp_dir}/stable-latest.json"
        if ! lookup_release_file -H "Authorization: Bearer ${token}" \
          -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
          "${api_url}/latest" -o "${release_json}"; then
          echo "[auto-update] ERROR: Stable lookup after the release page limit failed." >&2
          return 2
        fi
        # Normalize to the same page shape and reject non-stable data.
        python3 -c 'import json,re,sys; d=json.load(open(sys.argv[1])); assert isinstance(d,dict) and d.get("draft") is False and d.get("prerelease") is False and re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+",d.get("tag_name","")); print(json.dumps([d]))' \
          "${release_json}" >"${release_json}.page" || return 2
        pages+=("${release_json}.page")
      fi
    else
      if lookup_release_file -H "Authorization: Bearer ${token}" \
        -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
        "${api_url}/tags/${RELEASE_TAG}" -o "${release_json}"; then
        pages+=("${release_json}")
      else
        lookup_status=$?
        if [[ "${lookup_status}" -eq 1 ]]; then return 1; fi
        echo "[auto-update] ERROR: Authenticated release lookup failed." >&2
        return 2
      fi
    fi

    parsed_release="$(python3 -c '
import json, re, sys
pinned = sys.argv[1] != "auto"
documents = [json.load(open(f)) for f in sys.argv[2:]]
if pinned:
    if len(documents) != 1 or not isinstance(documents[0], dict):
        raise ValueError("Unexpected pinned release metadata")
    data = documents
else:
    if any(not isinstance(page, list) for page in documents):
        raise ValueError("Unexpected release listing metadata")
    data = [item for page in documents for item in page]
req = ("BUILD_INFO.json", "antigravity-chat-bundle.tar.gz", "antigravity-chat-bundle.tar.gz.sha256")
candidates = []
for rel in data:
    if rel.get("draft") or rel.get("prerelease"):
        continue
    tag = str(rel.get("tag_name") or "")
    m = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", tag)
    if not m:
        continue
    assets = {a["name"]: a["url"] for a in rel.get("assets", [])}
    if all(assets.get(k) for k in req):
        candidates.append((tuple(map(int, m.groups())), tag, *(assets[k] for k in req)))
if candidates:
    _, tag, u0, u1, u2 = max(candidates)
    print(tag, u0, u1, u2, sep="\n")
' "${RELEASE_TAG}" "${pages[@]}")" || return 2
    mapfile -t release_fields <<< "${parsed_release}"
    selected_tag="${release_fields[0]:-}"
    info_url="${release_fields[1]:-}"
    bundle_url="${release_fields[2]:-}"
    sha_url="${release_fields[3]:-}"
    if [[ -z "${selected_tag}" ]]; then
      echo "[auto-update] No complete SemVer release bundle found."
      return 1
    fi
    if [[ "${RELEASE_TAG}" != "auto" && "${selected_tag}" != "${RELEASE_TAG}" ]]; then
      echo "[auto-update] ERROR: Pin lookup returned a different release tag." >&2
      return 2
    fi

    "${CURL_BIN}" -fsSL -H "Authorization: Bearer ${token}" -H "Accept: application/octet-stream" \
      "${info_url}" -o "${tmp_dir}/BUILD_INFO.json" || {
        echo "[auto-update] ERROR: Could not download metadata for ${selected_tag}." >&2
        return 2
      }
  else
    local base="https://github.com/${gh_repo}/releases"
    local candidate_tag
    local -a tags=()
    if [[ "${RELEASE_TAG}" == "auto" ]]; then
      mapfile -t tags < <(list_remote_semver_tags "${gh_repo}")
      tags=("${tags[@]:0:3}")
    else
      tags=("${RELEASE_TAG}")
    fi
    for candidate_tag in "${tags[@]}"; do
      [[ -n "${candidate_tag}" ]] || continue
      if lookup_release_file "${base}/download/${candidate_tag}/BUILD_INFO.json" -o "${tmp_dir}/BUILD_INFO.json"; then
        selected_tag="${candidate_tag}"
        break
      else
        lookup_status=$?
        if [[ "${lookup_status}" -ne 1 ]]; then
          echo "[auto-update] ERROR: Metadata lookup for ${candidate_tag} failed." >&2
          return 2
        fi
      fi
    done
    if [[ -z "${selected_tag}" && "${RELEASE_TAG}" == "auto" ]]; then
      if lookup_release_file "${base}/latest/download/BUILD_INFO.json" -o "${tmp_dir}/BUILD_INFO.json"; then
        selected_tag="$(python3 -c 'import json,re,sys; t=json.load(open(sys.argv[1]))["tag"]; print(t if re.fullmatch(r"v\d+\.\d+\.\d+", t) else "")' "${tmp_dir}/BUILD_INFO.json")" || return 2
      else
        lookup_status=$?
        if [[ "${lookup_status}" -ne 1 ]]; then
          echo "[auto-update] ERROR: Latest release metadata lookup failed." >&2
          return 2
        fi
      fi
    fi
    [[ -n "${selected_tag}" ]] || return 1
    bundle_url="${base}/download/${selected_tag}/antigravity-chat-bundle.tar.gz"
    sha_url="${bundle_url}.sha256"
  fi

  local remote_meta remote_sha remote_version remote_tag local_sha="" local_version=""
  remote_meta="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("commitSha","")); print(d.get("version","")); print(d.get("tag",""))' "${tmp_dir}/BUILD_INFO.json" 2>/dev/null || true)"
  remote_sha="$(printf '%s\n' "${remote_meta}" | sed -n '1p')"
  remote_version="$(printf '%s\n' "${remote_meta}" | sed -n '2p')"
  remote_tag="$(printf '%s\n' "${remote_meta}" | sed -n '3p')"
  remote_tag="${remote_tag:-${selected_tag}}"

  if [[ "${RELEASE_TAG}" == "auto" ]] && [[ ! "${remote_tag}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "[auto-update] ERROR: Selected release has a non-SemVer tag '${remote_tag}'." >&2
    return 2
  fi

  if [[ -f "${APP_DIR}/BUILD_INFO.json" ]]; then
    local local_meta
    local_meta="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("commitSha","")); print(d.get("version",""))' "${APP_DIR}/BUILD_INFO.json" 2>/dev/null || true)"
    local_sha="$(printf '%s\n' "${local_meta}" | sed -n '1p')"
    local_version="$(printf '%s\n' "${local_meta}" | sed -n '2p')"
  elif [[ -d "${APP_DIR}/.git" ]]; then
    local_sha="$(git_repo rev-parse HEAD 2>/dev/null || true)"
  fi

  if [[ ! "${remote_sha}" =~ ^[0-9a-fA-F]{40}$ || -z "${remote_version}" || "${remote_tag}" != "${selected_tag}" ]] ||
     ! node -e '
       const d = require(process.argv[1]);
       if (Object.hasOwn(d, "healthBuildIdContract") &&
           (d.healthBuildIdContract !== 1 || typeof d.buildId !== "string" || !d.buildId.trim())) process.exit(1);
     ' "${tmp_dir}/BUILD_INFO.json"; then
    echo "[auto-update] ERROR: Invalid metadata for selected release ${selected_tag}." >&2
    return 2
  fi
  require_update_service || return 2

  # A matching disk manifest is not proof that this release is serving traffic.
  if [[ "${remote_sha}" == "${local_sha}" && "${remote_version}" == "${local_version}" ]] &&
     installed_release_ready "${tmp_dir}/BUILD_INFO.json" "${remote_sha}"; then
    return 0
  fi

  local local_desc remote_desc
  local_desc="${local_version:+v${local_version} }(${local_sha:0:8})"
  remote_desc="${remote_tag:-${remote_version:+v${remote_version}}} (${remote_sha:0:8})"
  echo "[auto-update] Release update detected [${selected_tag}]: ${local_desc} -> ${remote_desc}"

  local -a asset_headers=()
  if [[ -n "${token}" ]]; then
    asset_headers=(-H "Authorization: Bearer ${token}" -H "Accept: application/octet-stream")
  fi
  if ! "${CURL_BIN}" -fsSL "${asset_headers[@]}" "${sha_url}" -o "${tmp_dir}/antigravity-chat-bundle.tar.gz.sha256"; then
    echo "[auto-update] ERROR: Could not download checksum for ${selected_tag}." >&2
    return 2
  fi
  if ! "${CURL_BIN}" -fsSL "${asset_headers[@]}" "${bundle_url}" -o "${tmp_dir}/antigravity-chat-bundle.tar.gz"; then
    echo "[auto-update] ERROR: Could not download bundle for ${selected_tag}." >&2
    return 2
  fi

  # Bind the metadata used for Git checkout and logging to the actual payload
  # before the installer can touch live files. It independently rechecks SHA.
  local expected_sha actual_sha archive="${tmp_dir}/antigravity-chat-bundle.tar.gz"
  expected_sha="$(awk 'NR == 1 {print $1}' "${archive}.sha256")"
  actual_sha="$(sha256sum "${archive}" | awk '{print $1}')"
  if [[ ! "${expected_sha}" =~ ^[0-9a-f]{64}$ || "${expected_sha}" != "${actual_sha}" ]]; then
    echo "[auto-update] ERROR: Checksum mismatch for ${selected_tag}." >&2
    return 2
  fi
  if ! tar -xOzf "${archive}" BUILD_INFO.json >"${tmp_dir}/embedded-build-info.json" 2>/dev/null &&
     ! tar -xOzf "${archive}" ./BUILD_INFO.json >"${tmp_dir}/embedded-build-info.json" 2>/dev/null; then
    echo "[auto-update] ERROR: Bundle metadata is missing for ${selected_tag}." >&2
    return 2
  fi
  if ! node -e '
    const fs = require("node:fs");
    function identity(file) {
      const d = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!d || typeof d.version !== "string" || !d.version.trim() || !/^[0-9a-fA-F]{40}$/.test(d.commitSha)) {
        throw new Error("Invalid bundle identity");
      }
      const sha = d.commitSha.slice(0, 8);
      if ((d.shortSha != null && d.shortSha !== sha) ||
          (d.buildId != null && (typeof d.buildId !== "string" || !d.buildId.trim())) ||
          (Object.hasOwn(d, "healthBuildIdContract") && (d.healthBuildIdContract !== 1 || !d.buildId))) {
        throw new Error("Invalid bundle identity");
      }
      return JSON.stringify([d.commitSha, sha, d.version, d.tag ?? ("v" + d.version.replace(/^v/, "")),
        d.buildId ?? null, d.healthBuildIdContract ?? null]);
    }
    if (identity(process.argv[1]) !== identity(process.argv[2])) process.exit(1);
  ' "${tmp_dir}/BUILD_INFO.json" "${tmp_dir}/embedded-build-info.json" 2>/dev/null; then
    echo "[auto-update] ERROR: Downloaded and embedded bundle metadata do not match for ${selected_tag}." >&2
    return 2
  fi

  local -a apply_flags=(--require-service)
  local status="" advance_checkout=0
  if [[ -d "${APP_DIR}/.git" ]]; then
    if ! status="$(git_repo status --porcelain)"; then
      echo "[auto-update] ERROR: Could not check the worktree before applying ${selected_tag}." >&2
      return 2
    fi
    if [[ -n "${status}" ]]; then
      echo "[auto-update] Working tree in ${APP_DIR} has uncommitted changes; skipping."
      return 0
    fi
    if git_repo fetch --quiet --force --tags "${REMOTE_NAME}" "${BRANCH}"; then
      if git_repo merge-base --is-ancestor "${remote_sha}" HEAD; then
        # Includes an explicit pin to an already-known older ancestor.
        apply_flags+=(--runtime-only)
      elif git_repo merge-base --is-ancestor HEAD "${remote_sha}"; then
        apply_flags+=(--runtime-only)
        advance_checkout=1
      fi
    fi
  fi

  if ! bash "${APP_DIR}/deploy/apply-bundle.sh" \
    "${tmp_dir}/antigravity-chat-bundle.tar.gz" \
    --sha256 "${tmp_dir}/antigravity-chat-bundle.tar.gz.sha256" \
    "${apply_flags[@]}"; then
    echo "[auto-update] ERROR: Bundle verification or activation failed for ${selected_tag}." >&2
    return 2
  fi

  APP_RESTARTED=1
  # Do not change the checked-out release before its runtime has been accepted.
  if [[ "${advance_checkout}" -eq 1 ]] && ! git_repo merge --ff-only "${remote_sha}"; then
    echo "[auto-update] ERROR: The bundle is active, but the Git checkout could not be advanced." >&2
    return 2
  fi

  echo "[auto-update] Applied release bundle ${remote_desc}."
  return 0
}

AGY_CLI_UPDATED=0
APP_RESTARTED=0

is_truthy() {
  case "${1,,}" in
    1|true|yes|on) return 0 ;;
    *) return 1 ;;
  esac
}

resolve_agy_stamp_file() {
  if [[ -n "${AGY_UPDATE_STAMP_FILE}" ]]; then
    echo "${AGY_UPDATE_STAMP_FILE}"
    return 0
  fi
  if [[ -d "${DATA_ROOT}" ]] && [[ -w "${DATA_ROOT}" ]]; then
    echo "${DATA_ROOT}/.agy-update-check"
    return 0
  fi
  echo "/tmp/antigravity-chat-agy-update-check"
}

is_default_agy_bin_mode() {
  [[ "${AGY_BIN}" == "agy" ]] || [[ "${AGY_BIN}" == "${AGY_CANONICAL_BIN}" ]]
}

read_agy_version() {
  local bin_path="$1"
  timeout 10 env -u AGY_CLI_DISABLE_AUTO_UPDATE "${bin_path}" --version </dev/null 2>/dev/null | tr -d '\r' | head -n 1 || true
}

is_semver_newer() {
  local cand_ver="$1"
  local base_ver="$2"
  python3 - "$cand_ver" "$base_ver" <<'PY' >/dev/null 2>&1
import re, sys
def parse(s):
    m = re.search(r'(\d+)\.(\d+)\.(\d+)', s or '')
    return tuple(int(x) for x in m.groups()) if m else None
a = parse(sys.argv[1])
b = parse(sys.argv[2])
sys.exit(0 if (a is not None and b is not None and a > b) else 1)
PY
}

promote_to_canonical_agy() {
  local src_bin="$1"
  local target_bin="$2"
  local src_real target_real tmp_target ver_check

  src_real="$(readlink -f "${src_bin}" 2>/dev/null || echo "${src_bin}")"
  target_real="$(readlink -f "${target_bin}" 2>/dev/null || true)"
  [[ -f "${src_real}" && -x "${src_real}" ]] || return 1
  if [[ -n "${target_real}" ]] && [[ "${src_real}" == "${target_real}" ]]; then
    return 0
  fi

  mkdir -p "$(dirname "${target_bin}")" 2>/dev/null || return 1
  tmp_target="${target_bin}.tmp.$$"
  if ! install -m 755 "${src_real}" "${tmp_target}" 2>/dev/null; then
    rm -f "${tmp_target}" 2>/dev/null || true
    return 1
  fi

  ver_check="$(read_agy_version "${tmp_target}")"
  if [[ -z "${ver_check}" ]]; then
    rm -f "${tmp_target}" 2>/dev/null || true
    return 1
  fi

  if ! mv -f "${tmp_target}" "${target_bin}" 2>/dev/null; then
    rm -f "${tmp_target}" 2>/dev/null || true
    return 1
  fi

  echo "[auto-update] Unified Antigravity CLI binary -> ${target_bin} (${ver_check} from ${src_bin})."
  AGY_CLI_UPDATED=1
  return 0
}

is_trusted_agy_candidate() {
  local cand="$1"
  python3 - "$cand" <<'PY' >/dev/null 2>&1
import os, stat, sys

cand = sys.argv[1]
if not cand or not os.path.lexists(cand):
    sys.exit(1)

euid = os.geteuid()
allowed_uids = {0} if euid == 0 else {0, euid}
bad_mode_mask = 0o022 if euid == 0 else 0o002

def check_ancestors(target: str) -> bool:
    cur = os.path.abspath(target)
    while True:
        try:
            lst = os.lstat(cur)
            st = os.stat(cur)
        except OSError:
            return False
        if lst.st_uid not in allowed_uids or st.st_uid not in allowed_uids:
            return False
        if (st.st_mode & bad_mode_mask) != 0 and not (st.st_mode & stat.S_ISVTX):
            return False
        parent = os.path.dirname(cur)
        if parent == cur:
            break
        cur = parent
    return True

# Verify candidate's parent directory is not user/world writable
cand_abs = os.path.abspath(cand)
cand_parent = os.path.dirname(cand_abs)
if not check_ancestors(cand_parent):
    sys.exit(1)

# If candidate itself is a symlink, verify symlink owner too
try:
    lst = os.lstat(cand_abs)
except OSError:
    sys.exit(1)
if stat.S_ISLNK(lst.st_mode) and lst.st_uid not in allowed_uids:
    sys.exit(1)

# Verify resolved real binary and its ancestors are trusted, regular, executable
real = os.path.realpath(cand_abs)
if not check_ancestors(real):
    sys.exit(1)
try:
    rst = os.stat(real)
except OSError:
    sys.exit(1)
if not stat.S_ISREG(rst.st_mode):
    sys.exit(1)
if rst.st_uid not in allowed_uids or (rst.st_mode & bad_mode_mask) != 0:
    sys.exit(1)
if not os.access(real, os.X_OK):
    sys.exit(1)
sys.exit(0)
PY
}

unify_agy_binaries() {
  local target_bin="$1"
  local -a candidates=()

  if [[ -n "${AGY_CANDIDATE_PATHS}" ]]; then
    IFS=':' read -r -a candidates <<< "${AGY_CANDIDATE_PATHS}"
  else
    candidates=(
      "${target_bin}"
      /usr/bin/agy
      /bin/agy
      /root/.local/bin/agy
      /root/.antigravity/bin/agy
    )
  fi

  local target_real="" target_ver=""
  if is_trusted_agy_candidate "${target_bin}"; then
    target_real="$(readlink -f "${target_bin}" 2>/dev/null || echo "${target_bin}")"
    target_ver="$(read_agy_version "${target_bin}")"
  fi

  # 1. If canonical target is missing/broken or another trusted path holds a newer version, promote it
  local best_cand="" best_ver=""
  local cand cand_real cand_ver
  for cand in "${candidates[@]}"; do
    [[ "${cand}" != "${target_bin}" ]] || continue
    if ! is_trusted_agy_candidate "${cand}"; then
      if [[ -e "${cand}" || -L "${cand}" ]]; then
        echo "[auto-update] WARNING: Skipping untrusted or writable agy candidate at ${cand}." >&2
      fi
      continue
    fi
    cand_real="$(readlink -f "${cand}" 2>/dev/null || echo "${cand}")"
    if [[ -n "${target_real}" ]] && [[ -n "${target_ver}" ]] && [[ "${cand_real}" == "${target_real}" ]]; then
      continue
    fi
    cand_ver="$(read_agy_version "${cand}")"
    [[ -n "${cand_ver}" ]] || continue

    if [[ -z "${target_ver}" ]]; then
      if [[ -z "${best_cand}" ]] || is_semver_newer "${cand_ver}" "${best_ver}"; then
        best_cand="${cand}"
        best_ver="${cand_ver}"
      fi
    elif is_semver_newer "${cand_ver}" "${target_ver}"; then
      if [[ -z "${best_cand}" ]] || is_semver_newer "${cand_ver}" "${best_ver}"; then
        best_cand="${cand}"
        best_ver="${cand_ver}"
      fi
    fi
  done

  if [[ -n "${best_cand}" ]]; then
    promote_to_canonical_agy "${best_cand}" "${target_bin}" || true
    if is_trusted_agy_candidate "${target_bin}"; then
      target_real="$(readlink -f "${target_bin}" 2>/dev/null || echo "${target_bin}")"
      target_ver="$(read_agy_version "${target_bin}")"
    fi
  fi

  # 2. If canonical target is healthy, replace trusted non-package duplicates with symlinks to target
  [[ -n "${target_ver}" && -n "${target_real}" && -f "${target_real}" ]] || return 0

  for cand in "${candidates[@]}"; do
    [[ -f "${cand}" || -L "${cand}" ]] || continue
    [[ "${cand}" != "${target_bin}" ]] || continue
    is_trusted_agy_candidate "${cand}" || continue
    cand_real="$(readlink -f "${cand}" 2>/dev/null || true)"
    if [[ -n "${cand_real}" ]] && [[ "${cand_real}" == "${target_real}" ]]; then
      continue
    fi
    if command -v dpkg >/dev/null 2>&1 && dpkg -S "${cand}" >/dev/null 2>&1; then
      echo "[auto-update] WARNING: Package-managed duplicate agy at ${cand} differs from ${target_bin}."
      continue
    fi
    if ln -sfn "${target_bin}" "${cand}" 2>/dev/null; then
      echo "[auto-update] Linked duplicate agy ${cand} -> ${target_bin}."
    fi
  done
}

update_agy_cli() {
  if ! is_truthy "${AGY_AUTO_UPDATE:-true}"; then
    return 0
  fi
  if [[ "${AGY_MODE:-}" == "mock" ]]; then
    return 0
  fi

  local agy_path=""
  if is_default_agy_bin_mode; then
    unify_agy_binaries "${AGY_CANONICAL_BIN}"
    agy_path="${AGY_CANONICAL_BIN}"
  else
    agy_path="$(command -v "${AGY_BIN}" 2>/dev/null || true)"
  fi

  if [[ -z "${agy_path}" ]] || [[ ! -x "${agy_path}" ]]; then
    return 0
  fi

  local stamp_file interval_sec now last_check=0
  stamp_file="$(resolve_agy_stamp_file)"
  interval_sec="${AGY_UPDATE_INTERVAL_SEC:-900}"
  if [[ ! "${interval_sec}" =~ ^[0-9]+$ ]]; then
    interval_sec=900
  fi
  now="$(date +%s)"

  if [[ "${interval_sec}" -gt 0 ]] && [[ -r "${stamp_file}" ]]; then
    last_check="$(cat "${stamp_file}" 2>/dev/null | tr -dc '0-9' || true)"
    last_check="${last_check:-0}"
    if [[ "${last_check}" -gt 0 ]] && (( now - last_check < interval_sec )); then
      return 0
    fi
  fi

  mkdir -p "$(dirname "${stamp_file}")" 2>/dev/null || true
  printf '%s\n' "${now}" > "${stamp_file}" 2>/dev/null || true

  local agy_real before_sha="" before_ver="" after_sha="" after_ver=""
  agy_real="$(readlink -f "${agy_path}" 2>/dev/null || echo "${agy_path}")"
  if [[ -f "${agy_real}" ]]; then
    before_sha="$(sha256sum "${agy_real}" 2>/dev/null | awk '{print $1}' || true)"
  fi
  before_ver="$(read_agy_version "${agy_path}")"

  local update_out="" update_rc=0
  update_out="$(timeout 120 env -u AGY_CLI_DISABLE_AUTO_UPDATE "${agy_path}" update </dev/null 2>&1)" || update_rc=$?
  if [[ "${update_rc}" -ne 0 ]]; then
    echo "[auto-update] WARNING: agy update failed (exit ${update_rc}): ${update_out}"
    return 0
  fi

  # Re-unify after update in case `agy update` wrote a new binary into $HOME/.local/bin or $HOME/.antigravity/bin
  if is_default_agy_bin_mode; then
    unify_agy_binaries "${AGY_CANONICAL_BIN}"
  fi

  local agy_real_after
  agy_real_after="$(readlink -f "${agy_path}" 2>/dev/null || echo "${agy_path}")"
  if [[ -f "${agy_real_after}" ]]; then
    after_sha="$(sha256sum "${agy_real_after}" 2>/dev/null | awk '{print $1}' || true)"
  fi
  after_ver="$(read_agy_version "${agy_path}")"

  if { [[ -n "${after_sha}" ]] && [[ "${after_sha}" != "${before_sha}" ]]; } || { [[ -n "${after_ver}" ]] && [[ "${after_ver}" != "${before_ver}" ]]; }; then
    if [[ "$(id -u)" -eq 0 ]] && [[ -f "${agy_real_after}" ]]; then
      chmod 755 "${agy_real_after}" 2>/dev/null || true
    fi
    echo "[auto-update] Antigravity CLI (agy) updated: ${before_ver:-unknown} -> ${after_ver:-unknown}"
    AGY_CLI_UPDATED=1
  fi
  return 0
}

require_update_service() {
  if ! command -v "${SYSTEMCTL_BIN}" >/dev/null 2>&1 ||
     ! "${SYSTEMCTL_BIN}" cat "${SERVICE_NAME}" >/dev/null 2>&1; then
    echo "[auto-update] ERROR: Required service ${SERVICE_NAME} is unavailable." >&2
    return 1
  fi
}

installed_release_ready() {
  [[ -s "${APP_DIR}/server/dist/index.js" && -s "${APP_DIR}/server/dist/app.js" &&
     -s "${APP_DIR}/web/dist/index.html" ]] &&
     "${SYSTEMCTL_BIN}" is-active --quiet "${SERVICE_NAME}" >/dev/null 2>&1 &&
     "${CURL_BIN}" --noproxy '*' -fsS --max-time 2 "${DEPLOY_HEALTH_URL:-http://127.0.0.1:${PORT:-3000}/api/health}" |
       node -e '
         const fs = require("node:fs");
         const remote = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
         const local = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
         const health = JSON.parse(fs.readFileSync(0, "utf8"));
         if (remote.commitSha !== process.argv[3] || local.commitSha !== remote.commitSha ||
             typeof local.version !== "string" || !local.version.trim() || local.version !== remote.version ||
             (Object.hasOwn(local, "healthBuildIdContract") &&
             (local.healthBuildIdContract !== 1 || typeof local.buildId !== "string" || !local.buildId.trim())) ||
             health.ok !== true || health.shortSha !== remote.commitSha.slice(0, 8) ||
             local.healthBuildIdContract !== remote.healthBuildIdContract ||
             (remote.healthBuildIdContract === 1 &&
              (local.buildId !== remote.buildId || health.buildId !== remote.buildId))) process.exit(1);
       ' "$1" "${APP_DIR}/BUILD_INFO.json" "$2" >/dev/null 2>&1
}

run_app_update() {
  # 1. Try fast prebuilt Actions Release bundle first
  if [[ "${DEPLOY_MODE:-auto}" != "git" ]]; then
    local release_result
    if try_prebuilt_release_update; then
      return 0
    else
      release_result=$?
    fi
    if [[ "${release_result}" -ne 1 ]]; then
      echo "[auto-update] ERROR: Prebuilt release lookup or activation failed; not falling back to a Git build." >&2
      return 1
    fi
  fi

  # Do not bypass a pinned RELEASE_TAG by falling back to main branch HEAD
  if [[ "${RELEASE_TAG}" != "auto" ]]; then
    echo "[auto-update] Skip: pinned release tag ${RELEASE_TAG} bundle is not available."
    return 0
  fi

  # Build only in an owner-controlled temporary checkout, not on the live tree.
  if [[ ! -d "${APP_DIR}/.git" ]]; then
    echo "[auto-update] Skip: neither prebuilt SemVer release nor .git checkout is available in ${APP_DIR}."
    return 0
  fi
  local worktree_status LOCAL_SHA REMOTE_SHA INSTALLED_SHA=""
  worktree_status="$(git_repo status --porcelain)"
  if [[ -n "${worktree_status}" ]]; then
    echo "[auto-update] Working tree in ${APP_DIR} has uncommitted changes; skipping."
    return 0
  fi
  git_repo fetch --quiet --force --tags "${REMOTE_NAME}" "${BRANCH}"
  LOCAL_SHA="$(git_repo rev-parse HEAD)"
  REMOTE_SHA="$(git_repo rev-parse "refs/remotes/${REMOTE_NAME}/${BRANCH}^{commit}")"
  if [[ -f "${APP_DIR}/BUILD_INFO.json" ]]; then
    INSTALLED_SHA="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("commitSha",""))' "${APP_DIR}/BUILD_INFO.json" 2>/dev/null || true)"
  fi
  require_update_service || return 1
  if [[ "${LOCAL_SHA}" == "${REMOTE_SHA}" && "${INSTALLED_SHA}" == "${REMOTE_SHA}" ]] &&
     installed_release_ready "${APP_DIR}/BUILD_INFO.json" "${REMOTE_SHA}"; then
    return 0
  fi
  if ! git_repo merge-base --is-ancestor "${LOCAL_SHA}" "${REMOTE_SHA}"; then
    echo "[auto-update] ERROR: ${LOCAL_SHA:0:8} is not an ancestor of ${REMOTE_NAME}/${BRANCH} (${REMOTE_SHA:0:8})." >&2
    return 1
  fi

  echo "[auto-update] Git fallback candidate: ${LOCAL_SHA:0:8} -> ${REMOTE_SHA:0:8}"
  build_and_activate_git_candidate "${REMOTE_SHA}"
  APP_RESTARTED=1
  if ! git_repo merge --ff-only "${REMOTE_SHA}"; then
    echo "[auto-update] ERROR: The staged runtime is active, but the Git checkout could not be advanced." >&2
    return 1
  fi
  echo "[auto-update] Applied and activated Git fallback ${REMOTE_SHA:0:8}."
}

build_and_activate_git_candidate() (
  set -euo pipefail
  # A staged Git candidate owns its beta pin and build, never the caller's.
  # In CI this script can update an older fixture that has no paired beta.
  unset BETA_BUILD_ROOT
  local sha="$1" stage checkout skills assets ver_json version tag
  stage="$(run_as_owner mktemp -d "${TMPDIR:-/tmp}/acy-git-update.XXXXXXXX")"
  trap 'rm -rf -- "${stage}"' EXIT
  checkout="${stage}/checkout"
  skills="${stage}/skills"
  assets="${stage}/assets"

  # Clone the already-fetched local repository. Build/install hooks have no
  # access through their working directory to live package and runtime files.
  run_as_owner git -c "safe.directory=${APP_DIR}" clone --quiet --local --no-hardlinks --no-checkout "${APP_DIR}" "${checkout}"
  run_as_owner git -C "${checkout}" fetch --quiet "${APP_DIR}" "refs/remotes/${REMOTE_NAME}/${BRANCH}"
  run_as_owner git -C "${checkout}" -c advice.detachedHead=false checkout --quiet --detach "${sha}"
  run_as_owner npm --prefix "${checkout}" ci --include=dev --no-audit --no-fund
  ver_json="$(run_as_owner node "${checkout}/scripts/version.mjs" resolve --cwd "${checkout}" --sha "${sha}")"
  version="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])' <<< "${ver_json}")"
  tag="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["releaseTag"])' <<< "${ver_json}")"
  run_as_owner env VITE_APP_VERSION="${version}" VITE_APP_COMMIT_SHA="${sha:0:8}" npm --prefix "${checkout}" run build

  local -a fetch_env_args=()
  local name
  for name in ANTHROPIC_SKILLS_REPO ANTHROPIC_SKILLS_REF ANTHROPIC_SKILLS_TARBALL_URL; do
    if [[ -n "${!name:-}" ]]; then fetch_env_args+=("${name}=${!name}"); fi
  done
  run_as_owner env "${fetch_env_args[@]}" node "${checkout}/scripts/fetch-anthropic-skills.mjs" --out "${skills}"
  if [[ ! -s "${skills}/.builtin-skills-manifest.json" ]]; then
    echo "[auto-update] ERROR: Staged built-in skills are missing their manifest." >&2
    exit 1
  fi
  local -a beta_env_args=()
  if [[ -f "${checkout}/beta-source" ]]; then
    local beta_remote
    beta_remote="$(git_repo remote get-url "${REMOTE_NAME}")"
    run_as_owner bash "${checkout}/scripts/build-paired-beta.sh" "${beta_remote}" "${stage}/beta-checkout" "${version}"
    beta_env_args+=("BETA_BUILD_ROOT=${stage}/beta-checkout")
  fi
  run_as_owner env "${beta_env_args[@]}" bash "${checkout}/scripts/package-runtime-bundle.sh" "${assets}" "${skills}" "${version}" "${tag}" "${sha}"
  bash "${APP_DIR}/deploy/apply-bundle.sh" "${assets}/antigravity-chat-bundle.tar.gz" \
    --sha256 "${assets}/antigravity-chat-bundle.tar.gz.sha256" --require-service --runtime-only
)

restart_service_if_cli_updated() {
  local exit_code=$?
  if [[ "${AGY_CLI_UPDATED:-0}" -eq 1 ]] && [[ "${APP_RESTARTED:-0}" -eq 0 ]]; then
    if command -v "${SYSTEMCTL_BIN}" >/dev/null 2>&1; then
      if "${SYSTEMCTL_BIN}" cat "${SERVICE_NAME}" >/dev/null 2>&1; then
        echo "[auto-update] Restarting ${SERVICE_NAME} to pick up updated Antigravity CLI..."
        if "${SYSTEMCTL_BIN}" restart "${SERVICE_NAME}"; then
          APP_RESTARTED=1
        elif [[ "${exit_code}" -eq 0 ]]; then
          exit_code=1
        fi
      fi
    fi
  fi
  exit "${exit_code}"
}

# Beta packages have a separate version line and never replace the stable runtime.
# The helper may appear after a successful stable update in the same timer run.
run_beta_ui_update() (
  local helper="${APP_DIR}/deploy/update-beta-ui.sh" repo owner
  [[ -f "${helper}" ]] || return 0
  is_truthy "${BETA_UI_AUTO_UPDATE:-true}" || return 0
  repo="$(infer_github_repo)" || return 0
  [[ -d "${DATA_ROOT}" ]] || return 0
  export GITHUB_READ_TOKEN CURL_BIN
  if [[ "$(id -u)" -eq 0 ]]; then
    # Persistent data belongs to the service user; do not write there as root.
    owner="$(stat -c '%U' "${DATA_ROOT}")"
    if [[ "${owner}" != "${APP_USER}" || "${owner}" == root ]]; then
      echo "[beta-update] Skipping: DATA_ROOT is not owned by the service user." >&2
      return 0
    fi
    runuser -u "${owner}" -- bash "${helper}" "${repo}" "${DATA_ROOT}/beta-ui-releases"
  else
    bash "${helper}" "${repo}" "${DATA_ROOT}/beta-ui-releases"
  fi
)

trap restart_service_if_cli_updated EXIT

update_beta_without_affecting_stable() {
  if ! run_beta_ui_update; then
    echo "[beta-update] Retained current beta UI; stable update result unchanged." >&2
  fi
}

update_agy_cli
# If the beta helper is already installed, a failed stable update must not
# prevent checking the independent beta lane. Otherwise try after bootstrap.
if [[ -f "${APP_DIR}/deploy/update-beta-ui.sh" ]]; then
  update_beta_without_affecting_stable
  run_app_update
else
  run_app_update
  update_beta_without_affecting_stable
fi
