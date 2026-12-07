# Serein

**Trade and leverage your future yield.**

Serein is a perpetual futures (perps) exchange on Solana. Your margin comes from the future yield of your collateral. A trading loss cannot touch your collateral.

> [!WARNING]
> Do not use real funds. Serein operates only on Solana devnet, and the program is not audited.

| Item | Value |
| --- | --- |
| Network | Solana devnet |
| Program ID | `8z3oPgzDjcKxn861FDW9pbb7a8PeHKHhjnJxixEDDdkc` |
| Price oracle | Pyth |
| Markets | SOL-PERP, BTC-PERP, ETH-PERP |

## Contents

- [Who this document is for](#who-this-document-is-for)
- [What Serein does](#what-serein-does)
- [How Serein works](#how-serein-works)
- [Margin examples](#margin-examples)
- [The exchange](#the-exchange)
- [Run Serein](#run-serein)
- [Configuration](#configuration)
- [Repository map](#repository-map)
- [Status and limits](#status-and-limits)
- [Terms](#terms)

## Who this document is for

- **Reviewers and judges.** Read [What Serein does](#what-serein-does) and [How Serein works](#how-serein-works).
- **Developers.** Go to [Run Serein](#run-serein) and [Configuration](#configuration).

For the full protocol specification, read [`protocol/README.md`](protocol/README.md). It gives the accounts, instructions, oracle checks, keeper and compute budgets.

## What Serein does

You deposit USDC as collateral. The collateral earns yield in Kamino, Ethena and Jupiter Lend. Serein calculates your margin from the yield that your collateral will earn. You use the margin to trade perps on an on-chain order book.

- **If you win,** the profit pays back the margin immediately.
- **If you lose,** the yield of your collateral pays back the debt over time. When the debt is zero, your collateral unlocks.

The maximum loss is the margin. A loss costs you time, not collateral.

## How Serein works

1. **Deposit collateral.** Serein puts 50% of your USDC in Kamino, 20% in Ethena sUSDe and 30% in Jupiter Lend. The collateral starts to earn yield immediately.
2. **Draw margin.** Type the margin that you need. Serein calculates the number of months of yield that pay it back. Liquidity providers (LPs) supply the margin, and it goes into your perps account.
3. **Trade.** Trade SOL, BTC and ETH perps on the order book. You can use market, limit, post-only, reduce-only and TP/SL orders. The maximum leverage is 25×.
4. **Settle.** Serein closes the cycle in one of two ways:
   - **Profit.** The profit pays back the margin and a flat 5% fee. The rest goes to your wallet.
   - **Loss.** The yield of your collateral pays back the debt. Your collateral unlocks when the debt is zero.

The debt does not increase. Serein does not charge interest. It charges only the flat 5% fee. Because of this, any yield above zero pays back the debt. If the yield decreases by half, the payback time is two times longer.

## Margin examples

You can deposit any amount of collateral. Then you type the margin that you need. Serein finds the shortest payback window that your yield covers. The window is a number of full months, with a maximum of 36. Serein uses the blended low-case APY of 2.86%. More margin gives a longer window.

The table shows examples for $20,000 of collateral.

| Margin | Debt if you lose all of the margin | Payback window | Payback time at the low-case yield |
| ---: | ---: | ---: | ---: |
| $250 | $262.50 | 8 months | 5.6 months |
| $500 | $525.00 | 15 months | 11.2 months |
| $1,000 | $1,050.00 | 32 months | 22.3 months |
| $1,142.69 (maximum) | $1,199.83 | 36 months | 25.5 months |

You can draw more margin while you have debt. Then the payback window can become longer. It cannot become shorter.

Serein calculates the margin in four steps:

1. It calculates the yield over the payback window at 2.86% APY.
2. It keeps 80% of that yield.
3. It discounts each month at the LP target return of 8%.
4. It keeps back the 5% fee.

The test suite proves the full loss case. In the test, a trader lost all of a $791.73 margin draw. The debt was $831.32. The yield paid back the debt, and the trader withdrew all of the collateral.

## The exchange

The matching and risk rules follow [the published rules of Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/trading). Serein changes a rule only where Solana needs a different design.

| Feature | Rule |
| --- | --- |
| Order book | Each market has one on-chain book with price-time priority. Each side holds a maximum of 48 resting orders. Makers settle in the transaction of the taker. |
| Orders | Market, limit (GTC, IOC, post-only) and reduce-only orders. Each account can have a maximum of 8 TP/SL triggers. A self-trade cancels the resting order. |
| Margin mode | Cross margin across all markets. You set the leverage for each market. |
| Mark price | The median of three prices, the same as Hyperliquid. The mark price stays within 2% of the oracle price. |
| Funding | Serein settles funding each hour. Longs and shorts pay each other, so the total is zero. |
| Liquidation | Serein sells a position below maintenance margin into the book. If the book cannot take the position, the liquidity vault takes it. The insurance fund pays bad debt first, and then the vault pays. |
| Fees | Taker fee 4.5 bps. Maker fee 1.5 bps. LPs get 80% of fees, and the insurance fund gets 20%. |

| Market | Oracle | Maximum leverage |
| --- | --- | ---: |
| SOL-PERP | Pyth SOL/USD | 10× |
| BTC-PERP | Pyth BTC/USD | 25× |
| ETH-PERP | Pyth ETH/USD | 20× |

### Liquidity vault

LPs deposit USDC and get vault shares. The vault has four functions:

- It supplies the margin for traders.
- It quotes each book with six price levels on each side of the oracle price.
- It takes positions in backstop liquidations.
- It gets 80% of trading fees and 80% of margin fees.

### Phoenix route

You can also trade the same margin on Phoenix Perpetuals. A Serein PDA owns the Phoenix trader account. Because of this, the margin can only go back to Serein, and it pays the debt first.

Phoenix operates only on mainnet. A local test proves the route against the real Phoenix programs. To run it, use [`protocol/scripts/phoenix-demo.sh`](protocol/scripts/phoenix-demo.sh).

## Run Serein

You need this software:

- Node 22.
- To build the program: Rust stable, Solana CLI 4.2 (the tested version) and Anchor CLI 1.2.0.

### Run the trading app on devnet

1. Make the file `web/.env.local` with this line:

   ```sh
   NEXT_PUBLIC_SEREIN_APP=1
   ```

2. Install the packages and start the app:

   ```sh
   cd web
   npm ci
   npm run dev
   ```

3. Open <http://localhost:3000/app>.
4. Set Phantom or Solflare to devnet, and connect the wallet.
5. Get devnet SOL for fees from [faucet.solana.com](https://faucet.solana.com).
6. On the **Faucet** tab of the app, mint test USDC.

> [!NOTE]
> The order books have liquidity only while the keeper operates. The keeper quotes the markets, settles funding and pays back debt from yield. The devnet keeper signs with the deployer key. To operate all parts yourself, use localnet.

### Run all parts on localnet

1. Go to the `protocol` folder and install the packages:

   ```sh
   cd protocol
   npm ci
   ```

2. Make a keypair for the scripts. Any keypair is satisfactory on localnet. If a keypair is already at this path, skip this step.

   ```sh
   solana-keygen new --no-bip39-passphrase -o ~/.config/solana/serein-devnet.json
   ```

3. Start localnet:

   ```sh
   ./scripts/localnet.sh
   ```

   The script does these tasks:

   - It builds the program, if necessary.
   - It starts a validator with the program loaded.
   - It copies the three Pyth price accounts from devnet.
   - It bootstraps the exchange.
   - It starts the keeper.

4. Put these lines in `web/.env.local`:

   ```sh
   NEXT_PUBLIC_SEREIN_APP=1
   NEXT_PUBLIC_SOLANA_CLUSTER=localnet
   NEXT_PUBLIC_TEST_WALLET=1
   ```

5. Start the app (step 2 of the devnet procedure), and connect the **Test wallet (dev only)**.
6. Send SOL to the test wallet. Use the wallet address from the app:

   ```sh
   solana airdrop 10 <address> --url localhost
   ```

7. Optional: in a second terminal, go to the `protocol` folder and run a script:

   ```sh
   npx tsx scripts/smoke.ts          # Runs the full trade flow against localnet.
   npx tsx scripts/demo-trader.ts    # Makes an account with positions.
   ```

   To see the demo account, open `/app?watch=<address>`.

> [!NOTE]
> The copied Pyth prices do not change. Because of this, localnet accepts old prices. The books still move with keeper quotes and trades.

### Run the tests

```sh
cd protocol
anchor build
cargo test
```

The tests include the fixed-point unit tests and 11 LiteSVM scenarios. The scenarios examine these functions:

- Sleeve splits and Pyth account checks.
- Matching, fees and order types.
- Leverage and initial margin.
- Mark price and zero-sum funding.
- Liquidation into the book, and backstop to the vault.
- TP/SL triggers.
- A full loss that the yield pays back.
- A profit that pays the debt first.

To run the three Phoenix route tests, use `cargo test --features phoenix`.

### Run the economic model

```sh
python3 model/serein_model.py     # Gets live yields and writes model/snapshot.json.
(cd web && npm run sync-data)     # Copies the snapshot into the landing page.
```

The model needs no packages and no API keys. Its numbers show one point in time. They are not a forecast.

## Configuration

Web app settings go in `web/.env.local`.

| Variable | Default | Function |
| --- | --- | --- |
| `NEXT_PUBLIC_SEREIN_APP` | Not set | Set to `1` to enable `/app`. If it is not set, `/app` shows "Coming soon". |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | `devnet` | Set to `devnet` or `localnet`. |
| `NEXT_PUBLIC_SOLANA_RPC` | The public devnet RPC, or `127.0.0.1:8899` on localnet | A custom RPC endpoint. |
| `NEXT_PUBLIC_TEST_WALLET` | Not set | Set to `1` for a test wallet that keeps its key in the browser. Do not set it in a deployment. |

Script settings are environment variables for the scripts in `protocol/scripts`.

| Variable | Default | Function |
| --- | --- | --- |
| `SOLANA_RPC` | The public devnet RPC | The RPC for bootstrap and the keeper. Give the keeper a dedicated RPC, because the public RPC limits the request rate. |
| `MAX_ORACLE_AGE` | `120` seconds | The maximum age of a Pyth price that the program accepts. Bootstrap sets it. Devnet uses `180`, because the Pyth devnet feeds update approximately every 75 seconds. |
| `TIME_SCALE` | `43830` | The speed of the demo clock. Bootstrap sets it. With the default, one minute is approximately one month of yield. |

## Repository map

| Path | Contents |
| --- | --- |
| [`protocol/programs/serein`](protocol/programs/serein) | The Anchor program in Rust: order book, margin, funding, liquidations, collateral sleeves and liquidity vault. |
| [`protocol/programs/serein/tests`](protocol/programs/serein/tests) | LiteSVM tests: 11 end-to-end scenarios and 3 Phoenix route tests. |
| [`protocol/sdk`](protocol/sdk) | The TypeScript SDK (`@serein/protocol`): IDL, addresses, account readers, instruction builders and margin math. |
| [`protocol/scripts`](protocol/scripts) | Devnet deploy and bootstrap, the keeper, a localnet runner, a smoke test and a demo trader. |
| [`web`](web) | The Next.js site: the landing page at `/` and the trading app at `/app`. |
| [`model`](model) | The economic model in Python: live yields, margin calculation, historical replay and payback simulation. |

## Status and limits

- **Devnet only.** Trading uses test USDC from the faucet. Serein has no mainnet deployment, and the program is not audited.
- **Simulated yield.** Each collateral sleeve is a program vault. The vault earns the live mainnet rate of its protocol. Serein reads the rates from the Kamino API and DefiLlama, and pays them from a funded reserve. In production, each sleeve will deposit into the real protocol.
- **Fast demo clock.** One minute of real time is approximately one month of yield. Because of this, you can see the payback during a demo. Oracle freshness always uses real seconds.
- **Tested end to end.** On 1 December 2026, the full flow operated on devnet through the web app with the test wallet. The test did these steps: deposit, draw margin, trade all three markets with TP/SL and limit orders, close, settle, and withdraw all of the collateral and its yield.

## Terms

This document uses each term with one meaning only.

| Term | Meaning |
| --- | --- |
| Collateral | The USDC that you deposit. It earns yield. A trade cannot touch it. |
| Margin | The USDC that you trade with. LPs supply it, and your future yield pays it back. |
| Debt | The margin that you drew, plus the 5% fee. Profit or yield pays it back. |
| Payback window | The number of months of yield that Serein uses to calculate your margin. The maximum is 36. |
| Low-case APY | A conservative annual yield. Serein uses 2.86%. |
| Sleeve | The part of your collateral in one yield protocol. |
| LP | Liquidity provider. An LP deposits USDC in the liquidity vault. |
| Keeper | A script that quotes the books, settles funding and pays back debt from yield. |
