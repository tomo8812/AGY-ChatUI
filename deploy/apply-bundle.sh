#!/usr/bin/env bash
# Applies a pre-built Antigravity Chat UI runtime bundle (created by GitHub Actions)
# into APP_DIR and restarts the systemd service. Roll back managed release files if
# activation fails; persistent data and installation config are not replaced.
# Override DEPLOY_HEALTH_URL when the installation uses a non-default HTTP port.
#
# Usage:
#   apply-bundle.sh <bundle.tar.gz> [--sha256 <file>] [--runtime-only] [--no-restart | --require-service]

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/antigravity-chat}"
APP_USER="${APP_USER:-antigravity}"
SERVICE_NAME="${SERVICE_NAME:-antigravity-chat.service}"
DEPLOY_HEALTH_URL="${DEPLOY_HEALTH_URL:-http://127.0.0.1:${PORT:-3000}/api/health}"
DEPLOY_READY_ATTEMPTS="${DEPLOY_READY_ATTEMPTS:-20}"
DEPLOY_READY_DELAY="${DEPLOY_READY_DELAY:-1}"

BUNDLE_PATH=""
SHA_PATH=""
RUNTIME_ONLY=0
NO_RESTART=0
REQUIRE_SERVICE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sha256)
      SHA_PATH="${2:-}"
      shift 2
      ;;
    --runtime-only)
      RUNTIME_ONLY=1
      shift
      ;;
    --no-restart)
      NO_RESTART=1
      shift
      ;;
    --require-service)
      REQUIRE_SERVICE=1
      shift
      ;;
    -*)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
    *)
      if [[ -z "${BUNDLE_PATH}" ]]; then
        BUNDLE_PATH="$1"
      else
        echo "Unexpected argument: $1" >&2
        exit 2
      fi
      shift
      ;;
  esac
done

if [[ -z "${BUNDLE_PATH}" ]] || [[ ! -f "${BUNDLE_PATH}" ]]; then
  echo "[apply-bundle] Bundle file not found: ${BUNDLE_PATH}" >&2
  exit 1
fi

if [[ "${REQUIRE_SERVICE}" -eq 1 ]]; then
  if [[ "${NO_RESTART}" -eq 1 ]]; then
    echo "[apply-bundle] --require-service cannot be combined with --no-restart." >&2
    exit 2
  fi
  if ! command -v systemctl >/dev/null 2>&1 || ! systemctl cat "${SERVICE_NAME}" >/dev/null 2>&1; then
    echo "[apply-bundle] Required service ${SERVICE_NAME} is unavailable." >&2
    exit 1
  fi
fi

if [[ -z "${SHA_PATH}" ]] && [[ -f "${BUNDLE_PATH}.sha256" ]]; then
  SHA_PATH="${BUNDLE_PATH}.sha256"
fi

ACTUAL_SHA="$(sha256sum "${BUNDLE_PATH}" | awk '{print $1}')"
if [[ -n "${SHA_PATH}" ]]; then
  if [[ ! -f "${SHA_PATH}" ]]; then
    echo "[apply-bundle] SHA256 file not found: ${SHA_PATH}" >&2
    exit 1
  fi
  EXPECTED_SHA="$(awk '{print $1}' "${SHA_PATH}" | tr -d '[:space:]')"
  if [[ -z "${EXPECTED_SHA}" ]] || [[ "${EXPECTED_SHA}" != "${ACTUAL_SHA}" ]]; then
    echo "[apply-bundle] Checksum mismatch! expected=${EXPECTED_SHA} actual=${ACTUAL_SHA}" >&2
    exit 1
  fi
fi

mkdir -p "${APP_DIR}"
REPO_OWNER="$(stat -c '%U' "${APP_DIR}")"
if [[ "$(id -u)" -eq 0 ]] && [[ "${REPO_OWNER}" == "root" ]] && id "${APP_USER}" >/dev/null 2>&1; then
  chown "${APP_USER}:${APP_USER}" "${APP_DIR}"
  REPO_OWNER="${APP_USER}"
fi

# Do not allow an updater and a manual deploy to activate/roll back into each other.
exec 9>"${APP_DIR}/.bundle-apply.lock"
if ! flock -w 30 9; then
  echo "[apply-bundle] Another bundle activation is in progress." >&2
  exit 1
fi

READY_IDENTITY_JS='
  const fs = require("node:fs");
  const health = JSON.parse(fs.readFileSync(0, "utf8"));
  if (health.ok !== true) process.exit(1);
  if (!fs.existsSync(process.argv[1])) process.exit(0);
  const expected = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const sha = expected.shortSha || expected.commitSha?.slice(0, 8);
  const version = expected.version?.replace(/^v/, "");
  // A configured display version may differ; use the packaged commit when present.
  if (sha ? health.shortSha !== sha : version && health.version !== version) process.exit(1);
  // Old releases computed their runtime build ID independently. Only releases
  // declaring the health identity contract can promise the packaged ID.
  if (process.argv[2] === "1" && expected.healthBuildIdContract === 1 &&
      health.buildId !== expected.buildId) process.exit(1);
'

check_ready() {
  command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "${SERVICE_NAME}" >/dev/null 2>&1 &&
    curl --noproxy '*' -fsS --max-time 2 "${DEPLOY_HEALTH_URL}" |
      node -e "${READY_IDENTITY_JS}" "${APP_DIR}/BUILD_INFO.json" "${1:-1}" >/dev/null 2>&1
}

wait_ready() {
  local attempts="${DEPLOY_READY_ATTEMPTS}"
  [[ "${attempts}" =~ ^[1-9][0-9]?$ ]] || attempts=20
  local i
  for (( i=1; i<=attempts; i++ )); do
    if check_ready "${1:-1}"; then return 0; fi
    if (( i < attempts )); then sleep "${DEPLOY_READY_DELAY}"; fi
  done
  return 1
}

needs_unit_update() {
  local unit="${SYSTEMD_UNIT_FILE:-/etc/systemd/system/${SERVICE_NAME}}"
  [[ -f "${unit}" ]] || return 1
  if [[ "$(id -u)" -eq 0 || -n "${SYSTEMD_UNIT_FILE:-}" ]] &&
     [[ -x "${CANONICAL_AGY_BIN:-/usr/local/bin/agy}" ]] &&
     grep -qE '^Environment=AGY_BIN=agy$' "${unit}"; then
    return 0
  fi
  [[ "$(id -u)" -eq 0 ]] && command -v bwrap >/dev/null 2>&1 &&
    grep -qE '^NoNewPrivileges=true$' "${unit}"
}

STAGE_DIR="$(mktemp -d "${APP_DIR}/.bundle-staging.XXXXXXXX")"
BACKUP_DIR="${STAGE_DIR}/previous"
mkdir -p "${BACKUP_DIR}"
activated_paths=()
activation_committed=0
restart_attempted=0
previous_runnable=0
if [[ -s "${APP_DIR}/server/dist/index.js" && -s "${APP_DIR}/web/dist/index.html" ]]; then
  previous_runnable=1
fi

cleanup() {
  local status=$? i rel failed=0
  if [[ "${activation_committed}" -eq 0 && "${#activated_paths[@]}" -gt 0 ]]; then
    echo "[apply-bundle] Restoring previous deployment files." >&2
    if [[ "${restart_attempted}" -eq 1 ]]; then
      systemctl stop "${SERVICE_NAME}" >/dev/null 2>&1 || true
    fi
    for (( i=${#activated_paths[@]}-1; i>=0; i-- )); do
      rel="${activated_paths[i]}"
      if ! rm -rf -- "${APP_DIR}/${rel}"; then
        failed=1
        continue
      fi
      if [[ -e "${BACKUP_DIR}/${rel}" || -L "${BACKUP_DIR}/${rel}" ]]; then
        mv -T -- "${BACKUP_DIR}/${rel}" "${APP_DIR}/${rel}" || failed=1
      fi
    done
    if [[ "${failed}" -eq 1 ]]; then
      echo "[apply-bundle] Rollback was incomplete; backups retained in ${BACKUP_DIR}." >&2
      exit 1
    fi
    if [[ "${restart_attempted}" -eq 1 && "${previous_runnable}" -eq 1 ]]; then
      if ! systemctl restart "${SERVICE_NAME}" || ! wait_ready 0; then
        echo "[apply-bundle] Previous deployment files restored, but service readiness failed." >&2
      fi
    fi
  fi
  # A successfully replaced catalog can contain owner-read-only directories.
  # Re-enable cleanup only in the discarded private backup, never the live catalog.
  if [[ "${activation_committed}" -eq 1 && -d "${BACKUP_DIR}/builtin-skills" ]]; then
    find -P "${BACKUP_DIR}/builtin-skills" -type d -exec chmod u+w -- {} + 2>/dev/null || true
  fi
  rm -rf -- "${STAGE_DIR}" 2>/dev/null || true
  return "${status}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "${STAGE_DIR}/bundle"
tar -xzf "${BUNDLE_PATH}" -C "${STAGE_DIR}/bundle"
PAYLOAD_DIR="${STAGE_DIR}/bundle"
for required in server/dist/index.js server/dist/app.js web/dist/index.html BUILD_INFO.json; do
  if [[ ! -s "${PAYLOAD_DIR}/${required}" ]]; then
    echo "[apply-bundle] Bundle is missing ${required}." >&2
    exit 1
  fi
done
if ! node -e '
  const info = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (!info || typeof info.version !== "string" || !info.version.trim()) process.exit(1);
  if (Object.hasOwn(info, "healthBuildIdContract") &&
      (info.healthBuildIdContract !== 1 || typeof info.buildId !== "string" || !info.buildId.trim())) {
    process.exit(1);
  }
' "${PAYLOAD_DIR}/BUILD_INFO.json"; then
  echo "[apply-bundle] Invalid BUILD_INFO.json." >&2
  exit 1
fi

mode="${RUNTIME_ONLY}:${NO_RESTART}"
if ! needs_unit_update && [[ -f "${APP_DIR}/.bundle-applied" ]] &&
   [[ "$(cat "${APP_DIR}/.bundle-applied")" == "${ACTUAL_SHA} ${mode}" ]] &&
   [[ -s "${APP_DIR}/server/dist/index.js" && -s "${APP_DIR}/server/dist/app.js" &&
      -s "${APP_DIR}/web/dist/index.html" ]] &&
   cmp -s "${APP_DIR}/BUILD_INFO.json" "${PAYLOAD_DIR}/BUILD_INFO.json"; then
  if [[ "${NO_RESTART}" -eq 1 ]] || check_ready ||
     { [[ "${REQUIRE_SERVICE}" -eq 0 ]] &&
       { ! command -v systemctl >/dev/null 2>&1 || ! systemctl cat "${SERVICE_NAME}" >/dev/null 2>&1; }; }; then
    echo "[apply-bundle] Bundle already applied; skipping."
    exit 0
  fi
fi

if [[ "$(id -u)" -eq 0 ]] && [[ -n "${REPO_OWNER}" ]] && id "${REPO_OWNER}" >/dev/null 2>&1; then
  chown -R "${REPO_OWNER}:${REPO_OWNER}" "${PAYLOAD_DIR}"
fi

activate_path() {
  local rel="$1"
  local src="${PAYLOAD_DIR}/${rel}"
  local dst="${APP_DIR}/${rel}"
  [[ -e "${src}" || -L "${src}" ]] || return 0
  mkdir -p "$(dirname "${dst}")" "$(dirname "${BACKUP_DIR}/${rel}")"
  if [[ -e "${dst}" || -L "${dst}" ]]; then
    mv -T -- "${dst}" "${BACKUP_DIR}/${rel}"
  fi
  activated_paths+=("${rel}")
  mv -T -- "${src}" "${dst}"
}

NEW_LOCK_SHA=""
if [[ -f "${PAYLOAD_DIR}/package-lock.json" ]]; then
  NEW_LOCK_SHA="$(sha256sum "${PAYLOAD_DIR}/package-lock.json" | awk '{print $1}')"
fi
OLD_LOCK_SHA=""
if [[ -f "${APP_DIR}/.bundle-lock-sha256" ]]; then
  OLD_LOCK_SHA="$(cat "${APP_DIR}/.bundle-lock-sha256" | tr -d '[:space:]')"
fi

if [[ "${RUNTIME_ONLY}" -eq 0 ]]; then
  for rel in package.json package-lock.json server/package.json web/package.json web/vendor/apps-sdk-ui/package.json web/vendor/apps-sdk-ui/LICENSE web/vendor/openui-intelligent-ui/package.json web/vendor/openui-intelligent-ui/LICENSE web/vendor/openui-react-lang/package.json web/vendor/openui-react-lang/LICENSE server/scripts scripts deploy; do
    activate_path "${rel}"
  done
fi

if [[ -d "${PAYLOAD_DIR}/node_modules" ]]; then
  if [[ -d "${APP_DIR}/node_modules" ]] && [[ -n "${NEW_LOCK_SHA}" ]] && [[ "${NEW_LOCK_SHA}" == "${OLD_LOCK_SHA}" ]]; then
    echo "[apply-bundle] Runtime dependencies unchanged; keeping existing node_modules."
  else
    echo "[apply-bundle] Updating server runtime node_modules..."
    activate_path node_modules
    # An archive without a lock must not leave a misleading existing marker.
    printf '%s\n' "${NEW_LOCK_SHA}" > "${PAYLOAD_DIR}/.bundle-lock-sha256"
    activate_path .bundle-lock-sha256
  fi
fi

for rel in server/dist web/dist builtin-skills BUILD_INFO.json; do
  activate_path "${rel}"
done

if [[ -d "${APP_DIR}/deploy" ]]; then
  chmod +x "${APP_DIR}/deploy/"*.sh 2>/dev/null || true
fi

if [[ "$(id -u)" -eq 0 ]] && [[ -n "${REPO_OWNER}" ]] && id "${REPO_OWNER}" >/dev/null 2>&1; then
  chown -R "${REPO_OWNER}:${REPO_OWNER}" "${APP_DIR}/web" "${APP_DIR}/server" "${APP_DIR}/scripts" 2>/dev/null || true
  chown "${REPO_OWNER}:${REPO_OWNER}" "${APP_DIR}/BUILD_INFO.json" "${APP_DIR}/.bundle-lock-sha256" 2>/dev/null || true
fi

if [[ -d "${APP_DIR}/builtin-skills" ]]; then
  if [[ "$(id -u)" -eq 0 ]]; then
    chown -R root:root "${APP_DIR}/builtin-skills" 2>/dev/null || true
  fi
  chmod -R u+rwX,go+rX,go-w "${APP_DIR}/builtin-skills" 2>/dev/null || true
fi

if [[ "$(id -u)" -eq 0 ]]; then
  UNIT_FILE="${SYSTEMD_UNIT_FILE:-/etc/systemd/system/${SERVICE_NAME}}"
  NEED_DAEMON_RELOAD=0

  if [[ -f "${APP_DIR}/deploy/setup-doc-runtime.sh" ]]; then
    if ! bash "${APP_DIR}/deploy/setup-doc-runtime.sh"; then
      echo "[apply-bundle] WARNING: isolated doc-runtime provisioning failed; continuing app deploy." >&2
    fi
  fi

  if command -v bwrap >/dev/null 2>&1; then
    if [[ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]] \
      && [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" == "1" ]] \
      && [[ -f /etc/apparmor.d/abi/4.0 ]] \
      && ! grep -RqsE '/usr/bin/bwrap' /etc/apparmor.d/ 2>/dev/null; then
      echo "[apply-bundle] Installing Ubuntu 24.04+ AppArmor userns profile for /usr/bin/bwrap..."
      cat <<'EOF' > /etc/apparmor.d/bwrap
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/bwrap>
}
EOF
      if command -v apparmor_parser >/dev/null 2>&1; then
        apparmor_parser -r -W /etc/apparmor.d/bwrap 2>/dev/null || true
      fi
    fi

    if [[ -f "${UNIT_FILE}" ]] && grep -qE '^NoNewPrivileges=true$' "${UNIT_FILE}"; then
      echo "[apply-bundle] Updating ${UNIT_FILE} (NoNewPrivileges=false) for bubblewrap userns transition..."
      sed -i 's/^NoNewPrivileges=true$/NoNewPrivileges=false/' "${UNIT_FILE}"
      NEED_DAEMON_RELOAD=1
    fi
  else
    echo "[apply-bundle] INFO: 'bwrap' (bubblewrap) is not installed; SANDBOX_MODE=auto will fall back cleanly until installed."
  fi

  if [[ "${NEED_DAEMON_RELOAD}" -eq 1 ]] && command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload || true
  fi
fi

if [[ "$(id -u)" -eq 0 ]] || [[ -n "${SYSTEMD_UNIT_FILE:-}" ]]; then
  UNIT_FILE="${SYSTEMD_UNIT_FILE:-/etc/systemd/system/${SERVICE_NAME}}"
  CANONICAL_AGY_BIN="${CANONICAL_AGY_BIN:-/usr/local/bin/agy}"

  if [[ -f "${UNIT_FILE}" ]] && grep -qE '^Environment=AGY_BIN=agy$' "${UNIT_FILE}"; then
    if [[ ! -x "${CANONICAL_AGY_BIN}" ]] && [[ "$(id -u)" -eq 0 ]]; then
      for cand in /usr/bin/agy /bin/agy /root/.local/bin/agy /root/.antigravity/bin/agy; do
        [[ -x "${cand}" ]] || continue
        is_trusted="$(python3 - "${cand}" <<'PY' 2>/dev/null || echo 0
import os, stat, sys
p = os.path.abspath(sys.argv[1])
def safe(path):
    cur = path
    while True:
        lst = os.lstat(cur)
        st = os.stat(cur)
        if lst.st_uid != 0 or st.st_uid != 0:
            return False
        if (st.st_mode & 0o022) != 0 and not (st.st_mode & stat.S_ISVTX):
            return False
        parent = os.path.dirname(cur)
        if parent == cur:
            return True
        cur = parent
real = os.path.realpath(p)
if safe(os.path.dirname(p)) and safe(real) and stat.S_ISREG(os.stat(real).st_mode) and os.access(real, os.X_OK):
    print(1)
else:
    print(0)
PY
)"
        [[ "${is_trusted}" == "1" ]] || continue
        cand_real="$(readlink -f "${cand}" 2>/dev/null || echo "${cand}")"
        mkdir -p "$(dirname "${CANONICAL_AGY_BIN}")" 2>/dev/null || true
        tmp_agy="${CANONICAL_AGY_BIN}.tmp.$$"
        if install -m 755 "${cand_real}" "${tmp_agy}" 2>/dev/null \
          && timeout 10 env -u AGY_CLI_DISABLE_AUTO_UPDATE "${tmp_agy}" --version </dev/null >/dev/null 2>&1 \
          && mv -f "${tmp_agy}" "${CANONICAL_AGY_BIN}" 2>/dev/null; then
          echo "[apply-bundle] Promoted trusted agy binary to ${CANONICAL_AGY_BIN} (from ${cand})."
          break
        fi
        rm -f "${tmp_agy}" 2>/dev/null || true
      done
    fi

    if [[ -x "${CANONICAL_AGY_BIN}" ]]; then
      echo "[apply-bundle] Updating ${UNIT_FILE} (AGY_BIN=${CANONICAL_AGY_BIN}) for single-binary consistency..."
      sed -i "s|^Environment=AGY_BIN=agy\$|Environment=AGY_BIN=${CANONICAL_AGY_BIN}|" "${UNIT_FILE}"
      if command -v systemctl >/dev/null 2>&1; then
        systemctl daemon-reload || true
      fi
    else
      echo "[apply-bundle] WARNING: ${CANONICAL_AGY_BIN} not found; keeping existing Environment=AGY_BIN=agy in ${UNIT_FILE}."
    fi
  fi
fi

if [[ "${NO_RESTART}" -eq 0 ]]; then
  if command -v systemctl >/dev/null 2>&1 && systemctl cat "${SERVICE_NAME}" >/dev/null 2>&1; then
    echo "[apply-bundle] Restarting ${SERVICE_NAME}..."
    restart_attempted=1
    if ! systemctl restart "${SERVICE_NAME}" || ! wait_ready; then
      echo "[apply-bundle] Updated service failed readiness checks; rolling back." >&2
      exit 1
    fi
  elif [[ "${REQUIRE_SERVICE}" -eq 1 ]]; then
    echo "[apply-bundle] Required service ${SERVICE_NAME} disappeared before restart; rolling back." >&2
    exit 1
  else
    echo "[apply-bundle] NOTE: ${SERVICE_NAME} is not installed yet; skipping restart."
  fi
fi

printf '%s %s\n' "${ACTUAL_SHA}" "${mode}" > "${PAYLOAD_DIR}/.bundle-applied"
activate_path .bundle-applied
activation_committed=1
echo "[apply-bundle] Bundle deployed cleanly to ${APP_DIR}."
