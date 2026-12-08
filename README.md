# Serein

Serein is a Solana devnet perpetual futures exchange. Liquidity providers fund trading margin against the expected yield of a trader’s USDC collateral. Trading proceeds pay down the debt first. After a loss, repayment can lock collateral for longer. The devnet sleeves simulate yield from funded test reserves. The Phoenix route is a local integration proof.

**Use test funds only.** The program has known open issues and has not undergone an independent audit.

## Trading app

With Node 22, run the following from the repository root. One npm workspace covers the SDK (`protocol/sdk`, imported by the app as `@serein/protocol`), the scripts and the web app.

```sh
npm ci
NEXT_PUBLIC_SEREIN_APP=1 npm run dev -w web
```

Open <http://localhost:3000/app>, connect a devnet wallet, fund fees with devnet SOL and use the app’s Faucet tab for test USDC. Append `?watch=<address>` to view a public account. Order book liquidity depends on a running keeper.

Set `NEXT_PUBLIC_SOLANA_RPC=/api/rpc` and the server-side `SOLANA_RPC_UPSTREAM` to use the same-origin proxy. Provider credentials belong in the server-side variable. For a local validator, set `NEXT_PUBLIC_SOLANA_CLUSTER=localnet`. Local development also supports a throwaway browser wallet with `NEXT_PUBLIC_TEST_WALLET=1`.

## Protocol

The localnet script starts a validator, clones the SDK’s Pyth accounts from devnet, bootstraps markets and starts the keeper. It resets its local ledger. The current script runtime requires the designated signer in `~/.config/solana/serein-devnet.json`. Cloned oracle prices remain fixed for the session.

```sh
npm ci
protocol/scripts/localnet.sh
```

Run the default program tests with the Rust version pinned in `protocol/rust-toolchain.toml`, Anchor CLI 1.2.0 and the Solana SBF tools: `protocol/scripts/test.sh` builds the program and then runs the unit and LiteSVM suites, which load the built binary. For the Phoenix fixture run `./scripts/phoenix-demo.sh`. The fixture uses local prices, onboarding and market-maker liquidity with verified Phoenix binaries. [Protocol tests](protocol/programs/serein/tests) · [SDK and account layouts](protocol/sdk/src)

Use `npx tsx scripts/set-oracles.ts` from `protocol/` for an admin-authorized move to the market accounts in the SDK. Operators can configure a dedicated endpoint with `SOLANA_RPC`. [Market configuration](protocol/sdk/src/addresses.ts) · [Deployment and keeper scripts](protocol/scripts)

## Economic model

Run `python3 model/serein_model.py` to refresh the historical snapshot from Kamino and DefiLlama. The web app imports `model/snapshot.json` directly. The resulting projections depend on the observation window.

## Checks

CI runs everything below on every push. Locally: `npm run check` (ESLint with import boundaries, type checks, knip, JS tests), `npm run build`, `npm run audit:npm` (fails on any production advisory not allowlisted with a reason in `scripts/npm-audit-allowlist.json`), and in `protocol/`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `scripts/test.sh`, `../scripts/check-idl.sh` and `cargo deny check advisories`.

What the protocol checks catch:

- **Stateful simulation** (`programs/serein/tests/simulation.rs`): random sequences of deposits, orders, cancels, LP quotes, price moves, funding, triggers, liquidations, backstops and settlement against the real SBF binary. After every step: open interest balances, books match accounts, and the clearing vault equals collateral − cost basis + funding + fees + insurance exactly, and covers every positive equity. `PROPTEST_CASES` sets the case count (24 in CI, 300 nightly).
- **Invariant checker** (`protocol/scripts/invariants.ts`): the same accounting checks through the TypeScript SDK, on the simulation's final state (CI compares its totals with the Rust ones) or on a live cluster (nightly on devnet).
- **SDK parity** (`protocol/sdk/test/vectors.test.ts`): the SDK's margin, funding, credit and trigger math against vectors the program's Rust writes (`UPDATE_VECTORS=1 cargo test --test math_vectors`).
- **Kani** (`programs/serein/src/proofs.rs`, `cargo kani -p serein --lib`) and **cargo-mutants** on `math.rs` and `vault.rs` (`protocol/.cargo/mutants.toml`), nightly and on pull requests that touch them.
- **Deployed binary** (`protocol/scripts/verify-deploy.sh`): the program on devnet is byte for byte the local build; `protocol/deployments/devnet.json` records the hash and commit.

