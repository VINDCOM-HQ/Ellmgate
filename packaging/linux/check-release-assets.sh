#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf 'usage: check-release-assets.sh ASSETS_DIR\n' >&2
  exit 2
fi
DIR=$1
STATUS=0

count() {
  found=0
  for file in "$DIR"/$1; do
    if [ -f "$file" ]; then found=$((found + 1)); fi
  done
  printf '%s' "$found"
}

problem() {
  printf 'check-release-assets: %s\n' "$1" >&2
  STATUS=1
}

for pattern in \
  'ellmgate_*_amd64.deb' \
  'ellmgate-desktop_*_amd64.deb' \
  'ellmgate-[0-9]*.x86_64.rpm'; do
  found=$(count "$pattern")
  [ "$found" = 1 ] || problem "expected exactly one $pattern, found $found"
done

desktop_rpms=$(count 'ellmgate-desktop-*.rpm')
[ "$desktop_rpms" = 0 ] || problem "the Desktop ships as a deb for Debian and Ubuntu only, but $desktop_rpms ellmgate-desktop rpm files are present"

source_rpms=$(count '*.src.rpm')
[ "$source_rpms" = 0 ] || problem "no source rpm is released, but $source_rpms are present"

webview=$(count 'ellmgate-webview-runtime*')
[ "$webview" = 0 ] || problem "the WebView runtime is no longer released, but $webview of its files are present"

if [ "$STATUS" -ne 0 ]; then
  exit 1
fi
printf 'check-release-assets: the ellmgate deb and rpm and the ellmgate-desktop deb are present, and no Desktop rpm\n'
