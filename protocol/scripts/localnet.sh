#!/usr/bin/env bash
# Run the whole exchange locally: validator with the program preloaded and the three Pyth price
# accounts cloned from devnet, bootstrap, then the keeper. No devnet SOL needed. Cloned prices are a
# snapshot, so localnet accepts old prices (MAX_ORACLE_AGE). Point the web app at it with
# NEXT_PUBLIC_SOLANA_CLUSTER=localnet.
set -euo pipefail
cd "$(dirname "$0")/.."
wallet="$HOME/.config/solana/serein-devnet.json"
authority=$(solana-keygen pubkey "$wallet")
program=$(grep -oP 'declare_id!\("\K[^"]+' programs/serein/src/lib.rs)  # fresh clones get a random target/deploy keypair
ledger="${LEDGER:-.anchor/localnet-ledger}"
rpc=http://127.0.0.1:8899
pyth=(7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE APgzQGGdv2qCgBkX6aHVkrGePtBVDDg68GiqaM7rmtf5 7odryi4WfoMFHtv2eubdMgP1pqQMmdiXSK1N2tqZ2nRH)
clones=()
for a in "${pyth[@]}"; do clones+=(--maybe-clone "$a"); done
[[ -f target/deploy/serein.so ]] || anchor build
solana-test-validator --reset --quiet --ledger "$ledger" --url devnet "${clones[@]}" \
  --upgradeable-program "$program" target/deploy/serein.so "$authority" &
validator=$!
trap 'kill $validator 2>/dev/null' EXIT
until solana cluster-version --url "$rpc" >/dev/null 2>&1; do sleep 1; done
solana airdrop 100 "$authority" --url "$rpc" >/dev/null
export SOLANA_RPC=$rpc PYTH_RPC=$rpc MAX_ORACLE_AGE=${MAX_ORACLE_AGE:-31536000}
npx tsx scripts/bootstrap-devnet.ts
echo "Localnet ready at $rpc. Keeper running (Ctrl-C stops everything)."
npx tsx scripts/keeper.ts
