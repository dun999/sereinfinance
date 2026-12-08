#!/usr/bin/env bash
# Regenerate the IDL, its TypeScript type and error codes from the program and require the SDK copies match.
set -eu
cd "$(dirname "$0")/../protocol"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
anchor idl build -p serein -o "$out/serein.json" -t "$out/serein.ts"
for f in serein.json serein.ts serein_errors.ts; do cmp "$out/$f" "sdk/src/idl/$f"; done
