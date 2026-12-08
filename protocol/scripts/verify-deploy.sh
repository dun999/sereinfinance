#!/usr/bin/env bash
# Check that the program deployed on a cluster is byte for byte the local build, and print the
# record to keep in deployments/<cluster>.json. Read-only: it dumps the program data account.
#   scripts/verify-deploy.sh [rpc-url]   (default: devnet)
set -euo pipefail
cd "$(dirname "$0")/.."
url="${1:-devnet}"
program=$(grep -oP 'declare_id!\("\K[^"]+' programs/serein/src/lib.rs)
local_so=target/deploy/serein.so
dump=$(mktemp)
trap 'rm -f "$dump"' EXIT
solana program dump --url "$url" "$program" "$dump" >/dev/null
size=$(stat -c %s "$local_so")
# The program data account is allocated with room to grow; past the binary it must be zeros.
if ! cmp -s <(head -c "$size" "$dump") "$local_so"; then
  echo "MISMATCH: $program on $url is not $local_so" >&2
  exit 1
fi
if [[ -n "$(tail -c +"$((size + 1))" "$dump" | tr -d '\0' | head -c 1)" ]]; then
  echo "MISMATCH: nonzero bytes after the binary on $url" >&2
  exit 1
fi
slot=$(solana program show --url "$url" "$program" | awk '/Last Deployed In Slot/ {print $NF}')
cat <<JSON
{
  "program": "$program",
  "cluster": "$url",
  "sha256": "$(sha256sum "$local_so" | cut -d' ' -f1)",
  "bytes": $size,
  "deployedSlot": $slot,
  "toolchain": "cargo-build-sbf 4.1.0, platform tools v1.57, rustc $(grep -oP 'channel = "\K[^"]+' rust-toolchain.toml)"
}
JSON
