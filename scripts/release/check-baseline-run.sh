#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 2 ] || [[ ! "$1" =~ ^[1-9][0-9]*$ ]]; then
  printf 'Usage: %s <GitHub Actions run ID> <workflow path>\n' "$0" >&2
  exit 2
fi

gh api "repos/$GITHUB_REPOSITORY/actions/runs/$1" | python3 -c '
import json
import sys

repository, workflow = sys.argv[1:]
run = json.load(sys.stdin)
head = run.get("head_repository") or {}
if (run.get("conclusion") != "success"
        or run.get("path", "").split("@", 1)[0] != workflow
        or head.get("full_name", "").casefold() != repository.casefold()):
    sys.exit(f"Choose a successful {workflow} run from {repository}.")
run_id = run["id"]
print(f"Using workflow run {run_id} as the upgrade baseline.")
' "$GITHUB_REPOSITORY" "$2"
