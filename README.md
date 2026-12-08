# Serein

Serein is a perpetual futures exchange on Solana devnet. A trader deposits USDC as collateral, and the collateral earns yield. Liquidity providers advance trading margin against that future yield. The yield then repays the margin within a window of 1 to 36 months.

> **WARNING: USE TEST TOKENS ONLY. DO NOT SEND MAINNET ASSETS TO AN ADDRESS IN THIS REPOSITORY.**
>
> Serein operates on Solana devnet only. The program has known open issues. It has not had an independent audit.

## Hackathon build timeline

The v1 prototype tested whether future yield on a USDC deposit could repay a loss on a single position traded against a house account. V2 expanded it into an exchange where traders share margin across markets and trade against an on-chain order book. The first v2 deployment preceded the hackathon. During the event, we upgraded the exchange and tightened how it accounts for open orders and trading losses.

All times below are Jakarta time (UTC+7). The Solana Perps and Prediction Markets hackathon opened on December 1, 2026 at 20:30. [Event details](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)

| Date (2026) | Milestone | Record |
| --- | --- | --- |
| Nov 28, 12:13 | **V1 prototype.** We deployed the program used to test the yield-backed margin idea. A trader could draw margin from the liquidity pool, open and close one position, and use collateral yield to repay debt. | [V1 deployment](https://explorer.solana.com/tx/4Lnscgi18V1qhrmC5jX6YNCsQ6VC1xUuc6Q6Wa5B65qMcZysXh2SbQsgH5LZH7mCATFDxcBrRB1epx18Wq2tV4XV?cluster=devnet) · [Yield model snapshot](model/snapshot.json) |
| Dec 1, 03:58 | **First v2 deployment.** The exchange program went live on devnet before the event opened that evening. | [V2 deployment](https://explorer.solana.com/tx/YpEnddz26L1oAfcQH9wtBFc7Miei5cQU4w7gJPooTJyvhqExRHncFq8PewXAMfdda5bBfAiwaMWdRK5X1ek6kBe?cluster=devnet) |
| Dec 2 and 7 | **Hackathon upgrades.** We upgraded the v2 program on both dates. The Dec 7 repository snapshot includes the SOL, BTC and ETH markets, trading app, TypeScript SDK and keeper. | [Dec 2 upgrade](https://explorer.solana.com/tx/2th2mpxB3LfbRxRiQxFisNDcBaVQwuSxYR3AqWJzerRcgZVQf86bcVPDvvhcpq4CbQP71iFxAyWkTP9oB2i8BCtD?cluster=devnet) · [Dec 7 upgrade](https://explorer.solana.com/tx/TB2MV3kqEW29eF2iew6S3x9pjfs9XVvkwJCnTGNfyjjVNbZLXwxShHXh58oLeoZMtwXf7XWtRxziqugRMbHZ7uk?cluster=devnet) · [Source at Dec 7](https://github.com/dun999/sereinfinance/tree/e351853c52728515fb0d15b4a0d53e18a81335b8) |
| Dec 8, 11:55 | **Risk controls and release.** We reserved margin for fees and potential losses on resting orders, corrected how the exchange allocates clearing losses, and added simulations that check vault balances across sequences of trades. We deployed the updated program at slot 530709280. | [Code changes](https://github.com/dun999/sereinfinance/commit/3831bd4cc44d8a54002f070503454a6e0336057d) · [Devnet upgrade](https://explorer.solana.com/tx/3u15uk5bNsL5SHZBBBatdSFDybhmJCNUVh6hEG84z5tcxUWHb1To1cbGJ5au3jTt84jPbLDzmE4WWe1KB58Ffavz?cluster=devnet) · [Build hash](protocol/deployments/devnet.json) |

## About this document

This document is for three groups of readers:

| Reader | Sections to read |
| --- | --- |
| Traders and liquidity providers | [Use the devnet app](#use-the-devnet-app), [How Serein works](#how-serein-works), [Markets and parameters](#markets-and-parameters) |
| Developers | [Run the app on your computer](#run-the-app-on-your-computer), [Run a local network](#run-a-local-network), [Test the code](#test-the-code) |
| Operators | [Operate the devnet deployment](#operate-the-devnet-deployment) |

### Contents

1. [Terms](#terms)
2. [Use the devnet app](#use-the-devnet-app)
3. [How Serein works](#how-serein-works)
4. [Markets and parameters](#markets-and-parameters)
5. [Run the app on your computer](#run-the-app-on-your-computer)
6. [Run a local network](#run-a-local-network)
7. [Test the code](#test-the-code)
8. [Operate the devnet deployment](#operate-the-devnet-deployment)
9. [Economic model](#economic-model)
10. [Repository layout](#repository-layout)
11. [Known limits](#known-limits)

## Terms

| Term | Meaning |
| --- | --- |
| Collateral | The USDC that a trader deposits. It earns yield. A trade cannot use it. |
| Margin | The USDC that the liquidity pool advances to the trading account of a trader. |
| Debt | The margin that a trader has drawn, plus the premium on each draw. |
| Perpetual future | A contract that follows the price of an asset. It has no expiry date. |
| Mark price | The price that the program uses to calculate margin and profit or loss. |
| Equity | The trading account balance, plus the unrealized profit or loss, plus or minus the unsettled funding. |
| Resting order | A limit order that stays on the order book until it fills or the trader cancels it. |
| Funding | A payment between long and short positions each hour. It moves the mark price toward the oracle price. |
| Liquidity provider (LP) | A user who deposits USDC in the liquidity pool. |
| Keeper | An off-chain script that sends routine transactions to the program. |
| Devnet | The Solana test network. Devnet tokens have no value. |

## Use the devnet app

The app is at <https://serein.finance/app>. It connects to Solana devnet.

Before you start, get a Solana wallet that supports devnet, for example Phantom, Solflare or Backpack.

1. Set your wallet to devnet.
2. Get devnet SOL for transaction fees from <https://faucet.solana.com>.
3. Open <https://serein.finance/app>.
4. Connect your wallet.
5. Open the **Faucet** tab.
6. Get test USDC.
7. Open the **Collateral** tab.
8. Deposit test USDC.
9. Open the **Margin** tab.
10. Enter an amount and select **Get margin**.
11. Open the **Trade** tab.
12. Place an order.

To see an account without a wallet, add `?watch=<address>` to the app URL.

## How Serein works

### Collateral

The program divides each deposit into three yield sleeves:

| Sleeve | Share of the deposit | Floor APY |
| --- | --- | --- |
| Kamino USDC | 50% | 3.0% |
| Ethena sUSDe | 20% | 2.3% |
| Jupiter Lend USDC | 30% | 3.0% |

The floor APY is the minimum annual yield that the program uses for each sleeve. The blended floor APY of the three sleeves is 2.86%.

On devnet, each sleeve is a stand-in vault. The vault pays yield from a funded test reserve. The keeper sets the yield rate of each vault from live Kamino and DefiLlama data.

Devnet time for yield is accelerated. One real minute is approximately one month of yield.

### Margin

Each draw has a repayment window from 1 to 36 months. The program calculates a risk budget for the window in three steps:

1. It calculates the floor yield of the collateral for each month of the window.
2. It discounts each monthly amount at the LP hurdle rate of 8% a year.
3. It multiplies the total by a haircut of 80%.

Each draw adds a premium of 5% of the amount to the debt. The debt cannot be more than the risk budget.

**Example:** A trader deposits 10,000 USDC, and the window is 12 months. The risk budget is 216.11 USDC. The trader can draw a maximum of 205.82 USDC. The premium on that draw is 10.29 USDC.

The program sends the margin to the trading account of the trader.

The app selects the shortest window that covers the new debt. If the trader has debt or positions, the new window cannot be shorter than the current window.

### Repayment

The keeper sweeps the collateral yield at regular intervals. The swept yield repays the debt.

Each repayment pays the margin first and then the premium. The LP pool receives the margin and 80% of the premium. The treasury receives the other 20% of the premium.

When the trading account has no positions and no open orders, the trader can settle it. Settlement does these steps:

1. It uses the trading account balance to repay the debt.
2. It sends the remainder to the wallet of the trader.

A trading loss does not decrease the collateral. A loss increases the time that the yield needs to repay the debt.

The trader can withdraw the collateral only when all of these conditions are true:

- The debt is zero.
- The trading account has no positions and no open orders.
- The trading account balance is zero.

### Trading

Each market has a central limit order book with price-time priority. The app and the SDK supply these order types:

| Order type | Behavior |
| --- | --- |
| Limit, good until cancelled | The order stays on the book until it fills or the trader cancels it. |
| Limit, immediate or cancel | The order fills as much as it can. The program cancels the remainder. |
| Limit, post only | The program rejects the order if the order can fill immediately. |
| Market | An immediate-or-cancel order with a maximum slippage. The default maximum is 1%. |
| Reduce only | The order can only decrease a position. |
| Take profit and stop loss | The keeper executes the order when the mark price reaches the trigger price. The maximum slippage is 10%. |

All positions in one trading account share their margin (cross margin). The trader sets the leverage for each market, up to the market maximum.

The program calculates the mark price from the Pyth oracle price and the order book. The mark price cannot be more than 2% from the oracle price. If the book has no bids or no asks, the mark price is the oracle price.

The program calculates funding each hour. The 8-hour rate is the average book premium, plus the difference between the interest rate and that premium. This difference is limited to ±0.05%. The hourly rate is one eighth of the 8-hour rate, limited to ±0.5%.

### Liquidity providers

A liquidity provider deposits USDC and receives LP tokens. The LP pool supplies:

- The margin that traders draw.
- The capital of the liquidity account. The keeper uses this account to quote each order book.
- The capital that takes over positions in a backstop liquidation.

The LP pool receives 80% of trading fees, the margin repayments and 80% of premiums. The insurance fund receives the other 20% of trading fees.

### Risk controls

| Control | Rule |
| --- | --- |
| Oracle | The program accepts only Pyth price accounts with full Wormhole verification and the correct feed ID. It rejects old prices and prices with a wide confidence interval. |
| Initial margin | For each market, the program calculates the position after all buy orders fill and after all sell orders fill. It divides the value of the larger position by the leverage. Each resting order also reserves its maker fee and its loss against the mark price. |
| Maintenance margin | Half of the initial margin at maximum leverage. |
| Liquidation | If the account equity is below the maintenance margin, the keeper closes positions into the order book. Positions above 100,000 USDC close in steps of 20%. The minimum time between steps is 30 seconds. |
| Backstop | If the account equity is below two thirds of the maintenance margin, the liquidity account takes the positions. The insurance fund pays a deficit first. The LP pool pays the remainder. |
| Maker health | Before a resting order fills, the program calculates the equity of its owner after the fill. If that equity is below the maintenance margin, the program removes the order. |
| Open interest | Long and short open interest must be equal after each order instruction. Each market has an open interest cap. |
| Rounding | Account values round against the account. The total of all claims cannot be more than the clearing vault holds. |
| Pause | The administrator can stop new risk in all markets, or in one market. |

## Markets and parameters

| Market | Oracle | Maximum leverage | Maintenance margin | Tick size | Lot size | Open interest cap |
| --- | --- | --- | --- | --- | --- | --- |
| SOL-PERP | Pyth SOL/USD | 10× | 5% | 0.001 USDC | 0.01 SOL | 2,000,000 USDC |
| BTC-PERP | Pyth BTC/USD | 25× | 2% | 0.10 USDC | 0.00001 BTC | 2,000,000 USDC |
| ETH-PERP | Pyth ETH/USD | 20× | 2.5% | 0.01 USDC | 0.0001 ETH | 2,000,000 USDC |

| Parameter | Value |
| --- | --- |
| Taker fee | 0.045% |
| Maker fee | 0.015% |
| Minimum order value | 10 USDC |
| Funding interval | 1 hour |
| Funding cap | 0.5% each hour |
| Interest rate for funding | 0.01% each 8 hours |
| Mark price band | 2% from the oracle price |
| Maximum oracle age | 180 seconds |
| Maximum slippage for triggers | 10% |
| LP hurdle rate | 8% a year |
| Haircut | 80% |
| Premium | 5% of each draw |
| Faucet limit | 25,000 test USDC for each request |

The program keeps these values in its configuration account. The administrator can change them.

## Run the app on your computer

You need Node.js 22 and npm. The file `.nvmrc` records the Node.js version.

1. Clone this repository.
2. In the repository root, install the dependencies:

   ```sh
   npm ci
   ```

3. Start the development server:

   ```sh
   NEXT_PUBLIC_SEREIN_APP=1 npm run dev -w web
   ```

4. Open <http://localhost:3000/app>.

The app reads Solana devnet. The order books show quotes only while the keeper operates.

The npm workspace contains three packages: the SDK in `protocol/sdk`, the scripts in `protocol` and the app in `web`. The app imports the SDK as `@serein/protocol`.

### Environment variables for the app

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SEREIN_APP` | Set to `1` to show the trading app. Without it, `/app` does not show the app. |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | Set to `localnet` to use a local validator. The default is devnet. |
| `NEXT_PUBLIC_SOLANA_RPC` | Set to `/api/rpc` to send RPC requests through the app server. |
| `SOLANA_RPC_UPSTREAM` | The RPC endpoint for `/api/rpc`. Only the server reads this variable. |
| `NEXT_PUBLIC_TEST_WALLET` | Set to `1` to use a temporary browser wallet. Only development builds read this variable. |

> **CAUTION: PUT RPC PROVIDER KEYS ONLY IN `SOLANA_RPC_UPSTREAM`.**
>
> The browser receives the value of each `NEXT_PUBLIC_` variable.

## Run a local network

The local network script starts a validator with the program. It copies the three Pyth price accounts from devnet. Then it creates the markets and starts the keeper.

You need these tools:

- The Rust version in `protocol/rust-toolchain.toml`.
- Anchor CLI 1.2.0.
- `cargo-build-sbf` 4.1.0 with platform tools v1.57.
- The Solana CLI, which includes `solana-test-validator`.

> **CAUTION: MAKE SURE THAT `~/.config/solana/serein-devnet.json` CONTAINS THE SEREIN ADMINISTRATOR KEY.**
>
> The scripts sign with this key. They stop if the file contains a different key.

1. In the repository root, install the dependencies:

   ```sh
   npm ci
   ```

2. Start the local network:

   ```sh
   protocol/scripts/localnet.sh
   ```

   The validator is at `http://127.0.0.1:8899`. The script deletes the previous local ledger when it starts.

3. In a second terminal, start the app for the local network:

   ```sh
   NEXT_PUBLIC_SEREIN_APP=1 NEXT_PUBLIC_SOLANA_CLUSTER=localnet npm run dev -w web
   ```

4. Optional: run the end-to-end test with a new trader account:

   ```sh
   npm run smoke -w protocol
   ```

5. To stop the validator and the keeper, press Ctrl-C in the first terminal.

The copied oracle prices do not change during the session.

## Test the code

### Program tests

You need the tools from [Run a local network](#run-a-local-network).

1. In the repository root, build the program and run all Rust test suites:

   ```sh
   protocol/scripts/test.sh
   ```

The script builds the program before the tests. The LiteSVM tests load the built binary. Thus a test run cannot use an old binary.

### TypeScript tests and static checks

1. In the repository root, run:

   ```sh
   npm run check
   ```

This command runs ESLint, the TypeScript compiler, knip and the JavaScript tests.

### What each check shows

| Check | What it shows | Command | When CI runs it |
| --- | --- | --- | --- |
| Stateful simulation | Random sequences of deposits, orders, price changes, funding, liquidations and settlements keep the accounts consistent. After each step, the clearing vault must equal the total of all claims, fees and insurance. | `cargo test --test simulation` in `protocol/` | Each push: 24 cases. Each night: 300 cases. |
| Invariant checker | The TypeScript SDK reads the final simulation state. It must get the same totals as the Rust test. | `npx tsx protocol/scripts/invariants.ts --state protocol/target/litesvm-state.json` | Each push |
| Devnet invariants | The same checks pass for the accounts on devnet. | `npx tsx protocol/scripts/invariants.ts` | Each night |
| SDK parity | The SDK calculates margin, funding, credit and triggers exactly as the program does. The Rust code of the program writes the reference values. | `npm test` | Each push |
| Kani proofs | Division, rounding, funding limits and deposit splits are correct for all inputs in the stated bounds. | `cargo kani -p serein --lib` in `protocol/` | Each night |
| Mutation tests | The tests detect each mutation of `math.rs` and `vault.rs`. One equivalent mutation is excluded, and the configuration records the reason. | `cargo mutants` in `protocol/` | Each night |
| IDL check | The committed interface files agree with the program. | `scripts/check-idl.sh` | Each push |
| Static analysis | Formatting, Clippy, ESLint with import boundaries, strict TypeScript and the unused-export check pass. | See `.github/workflows/checks.yml` | Each push |
| Dependency advisories | No dependency has an advisory that is not on the allowlist. Each allowlist entry has a reason. | `npm run audit:npm`, and `cargo deny check advisories` in `protocol/` | Each push |

The nightly checks, except the devnet invariants, also run on pull requests that change the arithmetic of the program.

## Operate the devnet deployment

### Deployed program

| Item | Value |
| --- | --- |
| Program ID | `8z3oPgzDjcKxn861FDW9pbb7a8PeHKHhjnJxixEDDdkc` |
| Binary SHA-256 | `d512b40508d9dad383e06aee54916796a4a137c8f429da6bb6da9a59ae2f55a1` |
| Deployment record | [`protocol/deployments/devnet.json`](protocol/deployments/devnet.json) |

To make sure that devnet runs the code in this repository:

1. Build the program with the tool versions in [Run a local network](#run-a-local-network):

   ```sh
   protocol/scripts/test.sh
   ```

2. Compare the deployed program with your build:

   ```sh
   protocol/scripts/verify-deploy.sh
   ```

If the bytes are the same, the script prints the deployment record. If the bytes are different, the script stops with an error. A different tool version gives a different binary.

### Keeper

The keeper quotes the order books from the liquidity account. It also does these tasks:

- It updates the mark prices.
- It settles funding.
- It liquidates unhealthy accounts.
- It executes take-profit and stop-loss orders.
- It collects fees.
- It sweeps yield to repay debt.

The keeper signs with the administrator key. Refer to the caution in [Run a local network](#run-a-local-network).

1. Set `SOLANA_RPC` to a dedicated devnet RPC endpoint. The default public endpoint limits the request rate.
2. In the repository root, start the keeper:

   ```sh
   npm run keeper -w protocol
   ```

If the keeper stops, the order books have no quotes.

### Oracle accounts

The administrator can move each market to the Pyth account in [`protocol/sdk/src/addresses.ts`](protocol/sdk/src/addresses.ts).

1. In `protocol/`, run:

   ```sh
   npx tsx scripts/set-oracles.ts
   ```

## Economic model

The model in `model/serein_model.py` measures stablecoin yields on Solana. It uses DefiLlama data and the Kamino public API.

1. Refresh the yield snapshot:

   ```sh
   python3 model/serein_model.py
   ```

2. Run the model tests:

   ```sh
   python3 -B -m unittest discover -s model
   ```

The app imports `model/snapshot.json` directly. The projections change with the observation window.

## Repository layout

| Path | Contents |
| --- | --- |
| `protocol/programs/serein` | The Anchor program and its Rust tests |
| `protocol/sdk` | The TypeScript SDK, the generated IDL and the SDK tests |
| `protocol/scripts` | The keeper, bootstrap, deployment, local network and check scripts |
| `protocol/deployments` | The record of the devnet deployment |
| `web` | The Next.js landing page and trading app |
| `model` | The yield model and its snapshot |
| `scripts` | Repository checks: the IDL comparison and the npm advisory check |
| `.github/workflows` | The CI checks and the nightly checks |

## Known limits

- Serein operates on devnet only.
- The yield sleeves are stand-in vaults with funded test reserves. They do not deposit in Kamino, Ethena or Jupiter Lend.
- Devnet time for yield is accelerated. One real minute is approximately one month.
- The order books have liquidity only while the keeper operates.
- The Phoenix route is a cargo feature. It operates only in a local test with Phoenix program binaries from mainnet. To run this test, use `protocol/scripts/phoenix-demo.sh`.
- Four tests record known issues. These tests are marked as ignored, and the issues are open.
- The program has not had an independent audit.
