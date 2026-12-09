#!/usr/bin/env bash
# Update the UI-only beta channel independently of the stable runtime.
set -euo pipefail
if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <owner/repo> <beta-ui-releases-root>" >&2
  exit 2
fi
exec python3 "$(dirname -- "${BASH_SOURCE[0]}")/update-beta-ui.py" "$1" "$2"
