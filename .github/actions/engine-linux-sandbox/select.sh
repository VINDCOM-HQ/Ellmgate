#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  pull_request) base=HEAD^1 ;;
  push)
    base="${2:-}"
    if [[ ! "$base" =~ ^[0-9a-f]{40}$ || "$base" == 0000000000000000000000000000000000000000 ]]; then
      printf 'true\n'
      exit 0
    fi
    ;;
  *)
    printf 'true\n'
    exit 0
    ;;
esac

if git cat-file -e "${base}^{commit}" 2>/dev/null &&
  git diff --quiet "$base" HEAD -- \
    packages/ellmgate-engine/crates/ellmgate-engine/src/sandbox \
    packages/ellmgate-engine/Cargo.toml \
    packages/ellmgate-engine/Cargo.lock \
    packages/sandbox-netproxy \
    packages/safe-remove-rs \
    packages/office-rs \
    packages/process-self-rs \
    .github/actions/engine-linux-sandbox \
    .github/actions/rust-toolchain \
    .github/workflows/engine-linux-sandbox.yml \
    .github/workflows/engine-rust-mcp-seam.yml; then
  printf 'false\n'
else
  printf 'true\n'
fi
