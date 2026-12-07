#!/usr/bin/env bash
# Local LiteSVM only. The only cluster operation is a read-only program dump.
set -euo pipefail
cd "$(dirname "$0")/.."
cache="$PWD/target/phoenix"
mkdir -p "$cache"
scratch=$(mktemp -d "$cache/download.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT

verified() { echo "$1  $2" | sha256sum --check --status; }
program() {
    local name=$1 id=$2 checksum=$3
    if [[ -f "$cache/$name" ]] && verified "$checksum" "$cache/$name"; then return; fi
    solana program dump --url mainnet-beta "$id" "$scratch/$name"
    if ! verified "$checksum" "$scratch/$name"; then
        echo "The deployed $name differs from the tested build. Supply the matching binary in $cache or revalidate the Rise fixture against the upgrade." >&2
        exit 1
    fi
    mv "$scratch/$name" "$cache/$name"
}
program eternal.so EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih 302004ae6d89b08f905ecda265d3fca77ed43ab30475396c150b3b70b91162f4
program ember.so EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy cbf33bb02b0f6b30dcc8083e80ee7e3e9565647236b084074fc754aa6753ded0
program hawkeye.so RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj 20ce7b3580d8ead7000778c7f1622c9d1e4df0525e68b39bb34ff6822795dd84
fixture=default-localnet.json
revision=930d60041906c64eb388d74dfdccb1fe70138db6
checksum=20c1b873dae14b356ec0adf61ebf409f96e4a2948125ebf32a19c1347605f21f
if [[ ! -f "$cache/$fixture" ]] || ! verified "$checksum" "$cache/$fixture"; then
    curl -fsSL "https://raw.githubusercontent.com/Ellipsis-Labs/rise-public/$revision/test-fixtures/$fixture" -o "$scratch/$fixture"
    verified "$checksum" "$scratch/$fixture"
    mv "$scratch/$fixture" "$cache/$fixture"
fi

# The existing Serein setup harness uses the regular Anchor IDL.
if [[ ! -f target/idl/serein.json ]]; then anchor build; fi
cargo build-sbf --manifest-path programs/serein/Cargo.toml --tools-version v1.57 \
    --arch v3 --features phoenix --sbf-out-dir "$cache"
cargo test --locked --features phoenix --test protocol phoenix_proof -- --nocapture --test-threads=1
