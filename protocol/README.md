# Serein protocol (v2)

Serein is a perpetuals exchange on Solana where margin can come from future yield. A trader deposits USDC collateral, which is split across three yield sources and never traded. The trader draws margin sized from what that collateral will earn, and trades it on an on-chain order book. If the margin is lost, the collateral's yield pays the debt back. Then the collateral unlocks.

The program ID is `8z3oPgzDjcKxn861FDW9pbb7a8PeHKHhjnJxixEDDdkc`. Amounts use six decimal places. The [TypeScript SDK](sdk/src) ships the instruction and account schemas, and it also reads state and builds instructions. The previous single-position version (v1, `FFbpVVQ6D9TLHQ2f1jsWEe3H2x5P1QMnN623TeHPH5Ci`) also remains on devnet. Its source is not in this repository.

## Exchange: Hyperliquid's rules, on Solana

The matching engine and risk rules follow [Hyperliquid's documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/trading). Where the two differ, the reason is a Solana constraint.

| Area | Rule |
| --- | --- |
| Order book | Each market has an on-chain central limit order book with price-time priority and 48 resting orders per side. A ring buffer holds the last 24 fills. Makers are settled in the same transaction: the client passes their accounts, and the SDK picks them from the book. |
| Order types | Market (IOC with a slippage cap), limit GTC, IOC and ALO (post-only). Any order can be reduce-only. Self-trades are prevented by cancelling the resting order. |
| TP / SL | Up to 8 trigger orders per account. They fire on the **mark** price, can close the whole position or a set size, and execute as market or limit orders. Anyone can crank `execute_trigger`. |
| Margin | Cross margin across all markets, with per-market leverage set by the trader. Initial margin is notional ÷ leverage. Maintenance margin is notional × 1/(2 × max leverage). |
| Fees | Taker 4.5 bps, maker 1.5 bps. 80% goes to the liquidity vault and 20% to the insurance fund. |
| Mark price | The median of: oracle plus a 150 s EMA of the book's basis; the median of best bid, best ask and last trade; and a 30 s EMA of mid. It is clamped to within 2% of the oracle. |
| Funding | Paid hourly on position value at the oracle price. Premium P comes from impact bid and ask prices against the oracle. The hourly rate is clamp((P + clamp(0.01% − P, ±0.05%)) / 8, ±0.5%). Funding is zero-sum between longs and shorts. |
| Liquidation | Below maintenance margin, a position is sold into the book with an IOC at up to 5% slippage. Above $100k notional, liquidation is partial: 20% per step. |
| Backstop | Below ⅔ of maintenance margin, the position and its remaining collateral move to the liquidity vault's trading account, as Hyperliquid's HLP does. Bad debt is covered by the insurance fund first, then by the vault. |

| Market | Oracle | Tick | Lot | Max leverage |
| --- | --- | ---: | ---: | ---: |
| SOL-PERP | Pyth SOL/USD, `7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE` | 0.001 | 0.01 SOL | 10× |
| BTC-PERP | Pyth BTC/USD, `APgzQGGdv2qCgBkX6aHVkrGePtBVDDg68GiqaM7rmtf5` | 0.1 | 0.00001 BTC | 25× |
| ETH-PERP | Pyth ETH/USD, `7odryi4WfoMFHtv2eubdMgP1pqQMmdiXSK1N2tqZ2nRH` | 0.01 | 0.0001 ETH | 20× |

Every market has a $10 minimum order, a $1,000 impact notional and a $2M open-interest cap per side.

**Oracle.** The program reads Pyth's sponsored price-feed accounts directly. They are free, keyless and refreshed by Pyth on mainnet and devnet. The program checks the account owner (the Pyth Solana Receiver, `rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp`), full Wormhole verification, the feed ID and freshness. Trading pauses when the price is older than `max_oracle_age_secs`. Closing positions to reduce risk, repaying and withdrawing collateral stay available.

## Collateral strategy

A deposit is split by weight across three sleeves. Each sleeve has its own vault, index and APY.

| Sleeve | Weight | Low-case APY | Live rate source |
| --- | ---: | ---: | --- |
| Kamino USDC (main market) | 50% | 3.00% | [Kamino API](https://api.kamino.finance/kamino-market/7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF/reserves/metrics), `supplyApy` |
| Ethena sUSDe | 20% | 2.30% | [DefiLlama pool chart](https://yields.llama.fi/chart/66985a81-9c51-46ca-9977-42b4fe7bc6df) |
| Jupiter Lend USDC | 30% | 3.00% | [DefiLlama pool chart](https://yields.llama.fi/chart/d783c8df-e2ed-44b4-8317-161ccc1b5f06) |

The low-case APYs blend to **2.86%**, and that blended rate sizes margin. The keeper reads live APYs every ten minutes and writes them with `set_sleeve_apys`. A failed read keeps the previous rate.

**Test networks.** Each sleeve is a vault holding test USDC that accrues at its protocol's live mainnet rate. A funded reserve pays out that yield. In production, each sleeve would be an adapter that deposits into the real protocol and reports its actual gains and impairments.

## Margin from yield

The trader picks any amount. `draw_credit(amount, horizon_months)` takes a payback window of 1 to 36 whole months (`MAX_HORIZON_MONTHS`), and the SDK's `horizonFor` picks the shortest window whose budget covers what is owed plus the new draw and its fee. While margin is owed or positions are open, a new draw may keep or extend the window but never shorten it.

| Window | Risk budget on 20,000 USDC | Maximum margin |
| ---: | ---: | ---: |
| 12 months | 432.22 | 411.64 |
| 24 months | 831.32 | 791.73 |
| 36 months | 1,199.83 | 1,142.69 |

How the budget is sized:

1. Take the cash yield at the 2.86% blended low-case APY.
2. Apply an 80% haircut.
3. Discount each month at an 8% liquidity-provider hurdle.
4. Reserve the flat 5% fee.

What happens to drawn margin:

- **Draw.** Margin moves from liquidity-vault cash into the trader's cross-margin account. Margin and own USDC are pooled there.
- **Withdraw.** Trading-account withdrawals are blocked while margin is owed.
- **Settle.** When flat, the account pays margin back first. Of the fee, 80% goes to the vault and 20% to the treasury. The rest goes to the wallet.
- **Losses.** If the margin is lost, sweeps of realized collateral yield pay the debt down. Repayments restore the budget.

In LiteSVM on the demo clock, a fully lost 791.73 draw (831.32 owed) was repaid from yield across all three sleeves in 750–762 real seconds. The trader then withdrew all collateral.

## Liquidity vault

LPs deposit USDC for vault shares. Share price is the vault's net asset value per share:

- **Cash.**
- **Margin advanced to traders**, carried at face value.
- **Equity of its trading account**, including unrealized P&L.

The vault earns 80% of trading fees and 80% of margin fees. In exchange it market-makes and takes over backstop liquidations:

- **Market making.** The keeper quotes every book from the vault's trading account through `replace_quotes`. Quotes are a six-level ladder at 3, 6, 10, 16, 24 and 35 bps from the oracle, with inventory skew.
- **Backstop.** Positions the book cannot absorb move into the vault's trading account.

LP withdrawals are limited to vault cash.

## Phoenix route (local proof)

The same margin can trade on [Phoenix Perpetuals](https://phoenix.trade) instead of Serein's book. This is built behind the `phoenix` cargo feature, off by default. Phoenix Perps runs only on mainnet, so the devnet binary leaves it out.

- **`phoenix_open`.** Registers a Phoenix trader account whose authority is a Serein PDA (`[b"phx", user]`). The trader never holds its keys.
- **`phoenix_fund(amount)`.** Moves drawn margin from the trader's Serein perps account into that Phoenix account (USDC → Ember → Phoenix). It refuses to run while Serein positions are open, and collateral is never sent.
- **`phoenix_order(...)`.** The owner signs, and Serein places the Phoenix order through CPI, signing as the PDA.
- **`phoenix_settle`.** Needs a flat Phoenix account. It withdraws everything back to Serein's clearing vault and runs the normal settle: debt first, then the LP and treasury fees, then the rest to the wallet. No instruction sends Phoenix funds straight to a wallet.

The instruction builders and Hawkeye margin layout come from Ellipsis Labs' MIT-licensed [Rise SDK](https://github.com/Ellipsis-Labs/rise-public) (`phoenix-rise-ix`).

```sh
./scripts/phoenix-demo.sh
```

The script runs LiteSVM against Phoenix's real mainnet programs: Eternal, Ember and Hawkeye. It dumps them read-only and checks their hashes. It loads Rise's localnet fixture and runs three tests:

- **Profit.** Draw 500 USDC and long 10 SOL-PERP at $150. Close at $155, and the profit repays the margin and fees. The rest goes to the wallet.
- **Loss.** Same position, closed at $145. The leftover debt is paid by a yield sweep, and the collateral is then withdrawn.
- **Custody.** Other signers can't trade or settle the account. Redirecting a settle to the wallet fails, and so does funding more than the drawn margin.

What the fixture fakes:

- The Phoenix exchange and markets are initialized locally.
- Oracle prices are set by the fixture's authority.
- Market-maker liquidity comes from fixture traders.
- The Serein PDA's trader account is activated by the fixture's onboarder.

On mainnet, activation needs Phoenix's onboarding co-signature, and the program needs an audit.

## Accounts

Seeds are UTF-8 literals. Owner seeds use the owner's 32-byte public key. Market, book and sleeve seeds use the index as a little-endian integer.

| PDA seeds | Account |
| --- | --- |
| `config` | Admin, keeper, mints, fee and risk parameters, sleeve weights, demo clock, pause, bumps |
| `strategy` | The three sleeves: index, shares, basis, APY, floor, last accrual |
| `pool` | LP deposits, margin outstanding, repayments, fees, insurance fund, bad debt |
| `authority` | Signs for all program vaults and owns the liquidity vault's trading account |
| `usdc`, `lp_mint` | Test USDC and LP share mints |
| `lp_vault`, `treasury_vault`, `clearing_vault`, `sleeve_vault` + i | LP cash, fees, trading collateral (all accounts), sleeve collateral |
| `market` + i | Oracle, mark, EMAs, funding accumulator, open interest, volume, market spec |
| `book` + i | Zero-copy order book: 48 bids, 48 asks, 24-fill ring |
| `user` + owner | Collateral shares per sleeve, payback window, debt, repayments |
| `perp` + owner | Cross-margin account: collateral, positions, leverage, triggers, realized P&L, fees, funding, volume |
| `perp` + authority | The liquidity vault's trading account |

| Signer | Instructions |
| --- | --- |
| Upgrade authority | `initialize` |
| Admin | `init_vaults`, `set_params`, `set_exchange_params`, `set_sleeves`, `create_market`, `set_market`, `init_liquidity`, `allocate_liquidity` |
| Keeper | `set_sleeve_apys`, `replace_quotes` (as the vault account's delegate) |
| Anyone (cranks) | `refresh_markets`, `settle_funding`, `accrue`, `sweep_yield`, `collect_fees`, `fund_yield_reserve`, `faucet`, `liquidate`, `backstop_liquidate`, `execute_trigger` |
| LP | `lp_deposit`, `lp_withdraw` |
| Trader | `open_account`, `deposit`, `withdraw`, `draw_credit`, `settle`, `repay`, `perp_deposit`, `perp_withdraw`, `set_leverage`, `set_delegate`, `place_order`, `cancel_order`, `cancel_all`, `place_trigger`, `cancel_trigger` |

## Build and test

Requirements:

- Anchor CLI 1.2.0 and its SBF platform tools.
- Rust from `rust-toolchain.toml`.
- Node 22.

```sh
npm ci
anchor build && cargo test
cp target/idl/serein.json target/types/serein.ts sdk/src/idl/
(cd sdk && npx tsc --noEmit) && npx tsc --noEmit
```

`cargo test` runs the fixed-point unit tests and eleven LiteSVM scenarios against the built binary. The scenarios use fake Pyth `PriceUpdateV2` accounts and cover:

- Sleeve splits and Pyth account checks.
- Matching, fees and order types.
- Leverage and initial margin.
- Mark price and zero-sum funding.
- Liquidation into the book and backstop to the vault.
- TP/SL triggers.
- Full-loss recovery from yield.
- Profit settling debt first.

Set `SEREIN_CU=1` to print compute units per instruction.

The default binary is **725,240 bytes**, inside the 726,016-byte devnet program account. The largest end-to-end transaction is 746 bytes: a market order with TP/SL and makers.

## Run it locally

```sh
./scripts/localnet.sh                       # validator + bootstrap + keeper
npx tsx scripts/smoke.ts                    # end-to-end trade flow (localnet only)
npx tsx scripts/demo-trader.ts              # a populated account for UI review (localnet only)
```

`localnet.sh` starts `solana-test-validator` with the program preloaded and clones the three Pyth accounts from devnet. Then it bootstraps and runs the keeper.

- **Prices.** Cloned Pyth accounts do not update, so the script raises `MAX_ORACLE_AGE` to one year. The book still moves with keeper quotes and trades.
- **Web app.** Set `NEXT_PUBLIC_SOLANA_CLUSTER=localnet` in `web/.env.local`.
- **Viewing an account.** `/app?watch=<address>` shows any account read-only.

### Bootstrap

`bootstrap-devnet.ts` is idempotent. It sets up config, vaults, sleeves and markets, and the vault's trading account. It also:

- Raises LP deposits to 100,000 test USDC and allocates 40,000 of them to market making.
- Funds sleeve reserves of 10,000, 4,000 and 6,000.
- Writes live APYs.
- Sets the demo clock. `TIME_SCALE` defaults to 43,830, so a minute of yield is about a month. Oracle age always uses real seconds.

### Keeper

The keeper (`keeper.ts`) runs on a 6-second cycle:

| Task | Interval |
| --- | --- |
| Requote ladders | On a 4 bps oracle move, or every 45 s |
| Refresh marks | 20 s |
| Settle funding | Hourly |
| Scan for liquidations, backstops and triggers | 12 s |
| Accrue | 60 s |
| Sweep yield for indebted accounts | 60 s |
| Collect fees | 10 min |
| Refresh APYs | 10 min |
| Top up sleeve reserves | When low |

Every task is isolated, so one failure does not stop the others. Stop it with Ctrl-C or `pkill -f "keepe[r]\.ts"`.

## Deploying to devnet

v2 is deployed and bootstrapped on devnet at `8z3oPgzDjcKxn861FDW9pbb7a8PeHKHhjnJxixEDDdkc` (December 1, 2026).

```sh
./scripts/deploy-devnet.sh
npx tsx scripts/bootstrap-devnet.ts
npx tsx scripts/keeper.ts
```

The scripts sign with `~/.config/solana/serein-devnet.json` (`BnZa5yCXCt6dnK7RgMwyJAghdQXwP7bbyaHXWsmzs8S4`). The deploy script reads live rent and stops if the wallet is short. The deploy locked **1.870 SOL** of rent and needed 3.788 SOL at its peak, while the temporary buffer account existed.

Devnet runs with `MAX_ORACLE_AGE=180`, because Pyth's devnet price accounts update about every 75 seconds. Scripts and the web app confirm transactions by polling `getSignatureStatuses` (`confirmSignature` in the SDK), not through websockets. On the public devnet RPC, rejected websockets reconnect in a loop and use up the per-IP connection limit. For a shared demo, give the keeper its own RPC through `SOLANA_RPC`.

**End-to-end check (December 1, 2026, devnet, through the web UI).** The full flow worked:

1. Mint test USDC.
2. Deposit $20,000, split 10k/4k/6k across the sleeves.
3. Draw $791.73 of margin over 24 months.
4. Set SOL leverage to 5×.
5. Market buy 21.09 SOL at 71.117, matching the ticket's estimate, with TP/SL.
6. Place a BTC limit bid, then cancel it.
7. Market short 0.549 ETH.
8. Close both positions.
9. Settle: yield had repaid $407 of the $831 owed, and equity covered the rest.
10. Withdraw all collateral plus yield.

To repeat it, set `NEXT_PUBLIC_TEST_WALLET=1` in `web/.env.local`. This lists a dev-only test wallet whose throwaway key is kept in localStorage. Fund its address from the Faucet page.
