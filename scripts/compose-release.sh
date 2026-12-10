#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  compose=(docker compose)
elif command -v podman >/dev/null 2>&1 && podman compose version >/dev/null 2>&1; then
  compose=(podman compose)
elif command -v podman-compose >/dev/null 2>&1; then
  compose=(podman-compose)
else
  echo "docker compose or podman compose is required" >&2
  exit 1
fi
args=("$@")
no_build=()
for arg in "${args[@]}"; do
  if [[ "$arg" == "up" || "$arg" == "create" || "$arg" == "run" ]]; then
    no_build=(--no-build)
    break
  fi
done
files=(-f "${root}/docker-compose.yml" -f "${root}/docker-compose.release.yml")
add_overlay() {
  local overlay="$1"
  files+=(-f "$overlay")
  local release="${overlay%.yml}.release.yml"
  if [[ -f "$release" ]]; then
    files+=(-f "$release")
  fi
}
enterprise_overlay="${root}/ee/deploy/compose.enterprise.yml"
if [[ -f "$enterprise_overlay" ]]; then
  add_overlay "$enterprise_overlay"
fi
for overlay in "${enterprise_overlay%/*}"/compose.*.yml; do
  [[ -f "$overlay" ]] || continue
  case "${overlay##*/}" in
    compose.enterprise.yml | *.release.yml) continue ;;
  esac
  add_overlay "$overlay"
done
exec "${compose[@]}" "${files[@]}" "${args[@]}" "${no_build[@]}"
