#!/usr/bin/env bash
# Validate the multi-category changes against a local Supabase stack.
# Run from the repo root: bash validate.sh
set -euo pipefail

# Must run from the repo root (where supabase/ and package.json live).
if [[ ! -d supabase/migrations || ! -f package.json ]]; then
  echo "Run this from the WatchInventory repo root: cd ~/Projects/WatchInventory first." >&2
  exit 1
fi

step() { printf '\n=== %s ===\n' "$1"; }

step "container runtime (colima)"
if ! colima status >/dev/null 2>&1; then
  echo "starting colima..."; colima start
fi
export DOCKER_HOST="unix://$HOME/.colima/default/docker.sock"
docker info --format 'docker ok: {{.ServerVersion}}' 2>/dev/null || { echo "docker/colima not reachable" >&2; exit 1; }

# Supabase CLI: use an installed one, else pin to the CI version via npx.
if command -v supabase >/dev/null 2>&1; then SB=(supabase); else SB=(npx --yes supabase@3.5.0); fi
step "supabase CLI"; "${SB[@]}" --version

step "start local stack"
"${SB[@]}" start

step "db reset (applies 20261206000000 then 20261208000000 fresh)"
"${SB[@]}" db reset

step "permission tests (supabase/tests/*.test.sql)"
"${SB[@]}" test db

step "typecheck"; npm run check
step "unit tests"; npm test
step "production build"; npm run build

step "stack URLs (Studio / API for manual clicking)"
"${SB[@]}" status

cat <<'DONE'
