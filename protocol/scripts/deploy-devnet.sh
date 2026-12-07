#!/usr/bin/env bash
# Deploy the program to devnet with the designated wallet. Prints the cost first and stops if the
# wallet cannot cover it. A first deploy writes a buffer and then the program data account, so the
# peak requirement is about twice the program rent; the buffer rent comes back after the deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
wallet="$HOME/.config/solana/serein-devnet.json"
program_key="target/deploy/serein-keypair.json"
binary="target/deploy/serein.so"
[[ "$(solana-keygen pubkey "$wallet")" == BnZa5yCXCt6dnK7RgMwyJAghdQXwP7bbyaHXWsmzs8S4 ]]
anchor build
size=$(stat -c %s "$binary")
max_len=$(( (size + 1023) / 1024 * 1024 ))
rpc=(solana --url devnet --keypair "$wallet")
balance=$("${rpc[@]}" balance --lamports | awk '{print $1}')
rent(){ "${rpc[@]}" rent "$1" --lamports | awk '/minimum:/ {print $(NF-1)}'; }
data_rent=$(rent "$((max_len+45))")
buffer_rent=$(rent "$((size+37))")
program_rent=$(rent 36)
[[ "$balance" =~ ^[0-9]+$ && "$data_rent" =~ ^[0-9]+$ && "$buffer_rent" =~ ^[0-9]+$ ]]
locked=$((data_rent + program_rent))
minimum=$((locked + buffer_rent + 50000000))
sol(){ awk -v l="$1" 'BEGIN{printf "%.3f SOL", l/1e9}'; }
echo "Program $(solana-keygen pubkey "$program_key"), binary $size bytes."
echo "Stays locked as rent: $(sol $locked). Peak needed during deploy: $(sol $minimum). Wallet: $(sol $balance)."
if ((balance < minimum)); then echo "Fund the designated devnet wallet before deploying." >&2; exit 1; fi
"${rpc[@]}" program deploy "$binary" --program-id "$program_key" --upgrade-authority "$wallet" --max-len "$max_len"
echo 'Next: npx tsx scripts/bootstrap-devnet.ts, then npx tsx scripts/keeper.ts.'
