#!/usr/bin/env bash
set -euo pipefail

# Helper for incremental APT .deb archive caching on ephemeral GitHub Actions runners.
# - `prepare <cache_dir>`: configures apt/dpkg to retain downloaded .deb files and use
#   --force-unsafe-io (safe on ephemeral CI runners), then seeds /var/cache/apt/archives
#   from any restored cache directory.
# - `sync <cache_dir>`: copies newly downloaded .deb files back into the user-owned
#   <cache_dir> and prunes superseded duplicate package versions so the cache stays compact.

cmd="${1:-}"
cache_dir="${2:-}"

if [ -z "$cmd" ] || [ -z "$cache_dir" ]; then
  echo "Usage: $0 <prepare|sync> <cache_dir>" >&2
  exit 1
fi

case "$cmd" in
  prepare)
    mkdir -p "$cache_dir"
    sudo rm -f /etc/apt/apt.conf.d/docker-clean
    sudo tee /etc/apt/apt.conf.d/99-ci-fast-cache >/dev/null <<'EOF'
APT::Keep-Downloaded-Packages "true";
Binary::apt::APT::Keep-Downloaded-Packages "true";
Dpkg::Options {
  "--force-unsafe-io";
  "--force-confdef";
  "--force-confold";
};
EOF
    if compgen -G "${cache_dir}/*.deb" >/dev/null; then
      sudo mkdir -p /var/cache/apt/archives
      sudo cp -an "${cache_dir}"/*.deb /var/cache/apt/archives/
      echo "Seeded $(find "${cache_dir}" -maxdepth 1 -name '*.deb' | wc -l) cached .deb archives into /var/cache/apt/archives"
    else
      echo "No cached .deb archives found in ${cache_dir} (cold cache)"
    fi
    ;;

  sync)
    mkdir -p "$cache_dir"
    if compgen -G "/var/cache/apt/archives/*.deb" >/dev/null; then
      cp -an /var/cache/apt/archives/*.deb "$cache_dir/" 2>/dev/null || true
    fi
    # Prune older duplicate .deb versions for the same package name (keep newest mtime).
    python3 - "$cache_dir" <<'PY'
import os, sys
from pathlib import Path

cache_dir = Path(sys.argv[1])
by_pkg: dict[str, list[Path]] = {}
for p in cache_dir.glob("*.deb"):
    pkg = p.name.split("_", 1)[0]
    by_pkg.setdefault(pkg, []).append(p)

removed = 0
for pkg, files in by_pkg.items():
    if len(files) <= 1:
        continue
    files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
    for stale in files[1:]:
        stale.unlink(missing_ok=True)
        removed += 1

total = sum(1 for _ in cache_dir.glob("*.deb"))
print(f"APT cache synced: {total} .deb archives retained ({removed} superseded pruned)")
PY
    ;;

  *)
    echo "Unknown command: $cmd (expected prepare or sync)" >&2
    exit 1
    ;;
esac
