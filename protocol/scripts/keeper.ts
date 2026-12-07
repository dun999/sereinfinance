// Keeper: keeps Pyth prices and mark fresh on-chain, quotes the books from the LP liquidity account
// (Hyperliquid HLP style), settles hourly funding, liquidates, fires TP/SL, sweeps yield into what
// traders owe and keeps the devnet sleeve reserves and live APYs current. Every action it takes is
// permissionless except quoting (it is the liquidity account's delegate) and APY reports.
import { ComputeBudgetProgram, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  E6,
  MARKETS,
  SereinClient,
  roundToLot,
  roundToTick,
  type BookView,
  type PerpAccountView,
  type ProtocolState,
  type TriggerView,
} from "../sdk/src";
import { pythPrices, sleeveApysPpm } from "./feeds";
import { attempt, runtime } from "./runtime";

const ONE = 1_000_000n;
const CYCLE_MS = 6_000;
const REFRESH_SECS = 20; // on-chain staleness limit is 120 s
const REQUOTE_BPS = 4n; // move quotes when the oracle moves this much
const REQUOTE_SECS = 45;
// Quote only around a recent Pyth price (localnet clones a static snapshot and raises this).
const QUOTE_MAX_AGE = Number(process.env.MAX_ORACLE_AGE ?? 60);
const SCAN_MS = 12_000; // liquidations and triggers
const FEES_MS = 600_000;
const ACCRUE_MS = 60_000;
const SWEEP_MS = 60_000; // 1 minute ≈ 1 model month on the demo clock
const APY_MS = 600_000;
const RESERVE = [10_000n * ONE, 4_000n * ONE, 6_000n * ONE];
// Quote ladder: distance from centre (bps) and size (USD notional) per level, each side.
// Six levels a side (36 resting orders across three markets, under the 40-order account cap).
const LADDER: [bigint, bigint][] = [
  [3n, 800n],
  [6n, 1_200n],
  [10n, 2_000n],
  [16n, 3_000n],
  [24n, 5_000n],
  [35n, 8_000n],
];
const SKEW_PER_100K_BPS = 15n;
const MAX_SKEW_BPS = 25n;

const budget = (units = 400_000) => ComputeBudgetProgram.setComputeUnitLimit({ units });
const usd = (e6: bigint) => (Number(e6) / 1e6).toFixed(2);

function fires(t: TriggerView, mark: bigint) {
  const above = mark >= t.triggerPriceE6;
  const below = mark <= t.triggerPriceE6;
  return (t.side === "sell") === (t.kind === "tp") ? above : below;
}

// A rate-limited (429) RPC call inside a library can reject outside any await.
// Log it and keep running instead of letting Node exit on an unhandled rejection.
process.on("unhandledRejection", (e) => {
  console.error(new Date().toISOString().slice(11, 19), "unhandled", String((e as Error)?.message ?? e).slice(0, 200));
});

async function main() {
  const { client, owner, send } = runtime();
  const liquidity = (await client.fetchProtocol()).liquidity.account?.address;
  if (!liquidity) throw new Error("Run bootstrap first: no liquidity account");
  const lastQuote = MARKETS.map(() => ({ center: 0n, ts: 0, position: 0n, orders: 0 }));
  let lastRefresh = 0,
    nextScan = 0,
    nextFees = 0,
    nextAccrue = 0,
    nextSweep = 0,
    nextApy = 0;

  for (;;) {
    const start = Date.now();
    const now = Math.floor(start / 1000);
    let protocol: ProtocolState | undefined;
    let books: BookView[] = [];
    await attempt("read", async () => {
      [protocol, books] = await Promise.all([client.fetchProtocol(), client.fetchBooks()]);
    });
    if (!protocol || books.length !== 3) {
      await new Promise((r) => setTimeout(r, CYCLE_MS));
      continue;
    }
    const p = protocol;

    // 1. Quotes. Each requote transaction also refreshes the oracle for every market.
    await attempt("quotes", async () => {
      const prices = await pythPrices();
      const acct = p.liquidity.account!;
      const scale = acct.equityE6 > 40_000n * ONE ? 100n : (acct.equityE6 * 100n) / (40_000n * ONE);
      let refreshed = false;
      for (const m of p.markets) {
        const px = prices[m.index];
        if (!px || now - px.publishedAt > QUOTE_MAX_AGE || !m.active) continue;
        const position = acct.raw[m.index].base;
        const mine = books[m.index].orders.filter((o) => o.owner.equals(liquidity)).length;
        const q = lastQuote[m.index];
        const moved = q.center === 0n ? 10_000n : ((px.priceE6 > q.center ? px.priceE6 - q.center : q.center - px.priceE6) * 10_000n) / q.center;
        if (moved < REQUOTE_BPS && now - q.ts < REQUOTE_SECS && position === q.position && mine === q.orders) continue;
        // Lean against inventory: long inventory lowers both sides to sell it down.
        const inventory = (position * px.priceE6) / E6;
        let skew = (inventory * SKEW_PER_100K_BPS) / (100_000n * ONE);
        skew = skew > MAX_SKEW_BPS ? MAX_SKEW_BPS : skew < -MAX_SKEW_BPS ? -MAX_SKEW_BPS : skew;
        const center = (px.priceE6 * (10_000n - skew)) / 10_000n;
        const quotes = LADDER.flatMap(([bps, usdSize]) => {
          const size = roundToLot((usdSize * ONE * E6 * scale) / 100n / center, m.lotE6);
          if (size === 0n) return [];
          return [
            { side: "buy" as const, priceE6: roundToTick((center * (10_000n - bps)) / 10_000n, m.tickE6, "down"), sizeE6: size },
            { side: "sell" as const, priceE6: roundToTick((center * (10_000n + bps)) / 10_000n, m.tickE6, "up"), sizeE6: size },
          ];
        });
        const ixs: TransactionInstruction[] = [budget(800_000)];
        if (!refreshed) ixs.push(await client.refreshIx(owner));
        ixs.push(await client.replaceQuotesIx(owner, m.index, quotes));
        await send(`quote ${m.symbol} @ ${usd(center)}`, ixs, true);
        refreshed = true;
        lastQuote[m.index] = { center: px.priceE6, ts: now, position, orders: quotes.length };
      }
      if (refreshed) lastRefresh = now;
    });
    if (now - lastRefresh >= REFRESH_SECS)
      await attempt("refresh", async () => {
        await send("refresh", [budget(200_000), await client.refreshIx(owner)], true);
        lastRefresh = now;
      });

    // 2. Hourly funding.
    if (p.markets.some((m) => m.nextFundingTs > 0 && now >= m.nextFundingTs))
      await attempt("funding", async () => {
        await send("settle funding", [await client.refreshIx(owner), await client.settleFundingIx(owner)]);
      });

    // 3. Liquidations and TP/SL triggers.
    if (start >= nextScan) {
      nextScan = start + SCAN_MS;
      await attempt("scan", async () => {
        const accounts = await client.fetchAllPerpAccounts(p);
        for (const a of accounts) {
          if (a.address.equals(liquidity)) continue;
          if (a.positions.length || a.openOrders) await liquidate(a, p, books);
          for (const t of a.triggers) {
            const m = p.markets[t.market];
            if (!fires(t, m.markPriceE6)) continue;
            await attempt("trigger " + a.address.toBase58().slice(0, 6), async () => {
              const pos = a.raw[t.market].base;
              const size = t.sizeE6 > 0n ? t.sizeE6 : pos < 0n ? -pos : pos;
              const limit = t.side === "buy" ? (m.markPriceE6 * 11n) / 10n : (m.markPriceE6 * 9n) / 10n;
              const makers = SereinClient.makersFor(books[t.market], t.side === "buy", limit, size, a.address);
              await send(`${t.kind.toUpperCase()} ${m.symbol} ${a.address.toBase58().slice(0, 6)}`, [
                budget(),
                await client.refreshIx(owner),
                await client.executeTriggerIx(owner, a.address, t.market, t.slot, makers),
              ]);
            });
          }
        }
      });
    }

    async function liquidate(a: PerpAccountView, p: ProtocolState, books: BookView[]) {
      if (a.equityE6 >= a.mmRequiredE6) return;
      const tag = a.address.toBase58().slice(0, 6);
      console.log(`liquidating ${tag}: equity ${usd(a.equityE6)} < maintenance ${usd(a.mmRequiredE6)}`);
      for (const m of p.markets) {
        const raw = a.raw[m.index];
        if (raw.base === 0n && raw.openBids === 0n && raw.openAsks === 0n) continue;
        await attempt("liquidate " + tag, async () => {
          const buy = raw.base < 0n;
          const size = buy ? -raw.base : raw.base;
          const limit = buy ? (m.markPriceE6 * 105n) / 100n : (m.markPriceE6 * 95n) / 100n;
          const makers = SereinClient.makersFor(books[m.index], buy, limit, size, a.address);
          await send(`liquidate ${tag} ${m.symbol}`, [
            budget(),
            await client.refreshIx(owner),
            await client.liquidateIx(owner, a.address, m.index, makers),
          ]);
        });
      }
      // Whatever the book could not absorb goes to the liquidity account below 2/3 of maintenance.
      const fresh = await client.fetchProtocol();
      const info = (await client.fetchAllPerpAccounts(fresh)).find((x) => x.address.equals(a.address));
      if (!info || info.openOrders > 0 || info.positions.length === 0) return;
      const threshold = (info.mmRequiredE6 * 666_667n) / 1_000_000n;
      if (info.equityE6 < threshold)
        await attempt("backstop " + tag, async () => {
          await send(`backstop ${tag}`, [budget(), await client.refreshIx(owner), await client.backstopIx(owner, a.address)]);
        });
    }

    // 4. Trading fees: 80% to LPs, 20% to the insurance fund.
    if (start >= nextFees && p.markets.some((m) => m.feesAccruedE6 > 0n))
      await attempt("fees", async () => {
        await send("collect fees", [await client.collectFeesIx(owner)]);
        nextFees = start + FEES_MS;
      });

    // 5. Live APYs for the sleeves.
    if (start >= nextApy)
      await attempt("APY", async () => {
        const apys = await sleeveApysPpm();
        const current = p.strategy.sleeves.map((s) => s.apyPpm);
        const next = apys.map((a, i) => a ?? current[i]) as [number, number, number];
        if (next.some((a, i) => a !== current[i]))
          await send("sleeve APYs " + next.map((x) => (x / 1e4).toFixed(2) + "%").join(" / "), [await client.setSleeveApysIx(owner, next)]);
        nextApy = start + APY_MS;
      });

    // 6. Sleeve reserves: each sleeve's devnet yield is paid from a funded reserve.
    if (start >= nextAccrue) {
      nextAccrue = start + ACCRUE_MS;
      for (const s of p.strategy.sleeves) {
        if (s.reserveE6 >= RESERVE[s.id] / 2n) continue;
        await attempt("reserve " + s.key, async () => {
          const amount = RESERVE[s.id] < p.config.faucetCap ? RESERVE[s.id] : p.config.faucetCap;
          await send(`reserve ${s.name} +${usd(amount)}`, [
            ...(await client.faucetIxs(owner, amount)),
            await client.fundYieldReserveIx(owner, s.id, amount),
          ]);
        });
      }
      await attempt("accrue", async () => send("accrue", [await client.accrueIx(owner)], true));
    }

    // 7. Apply yield above each owner's protected collateral to what they owe.
    if (start >= nextSweep) {
      nextSweep = start + SWEEP_MS;
      await attempt("sweep", async () => {
        const users = await client.program.account.userAccount.all();
        const index = p.strategy.sharePriceWad;
        const WAD = 1_000_000_000_000n;
        for (const { account: u } of users) {
          if (u.principalOutstanding.isZero() && u.premiumOutstanding.isZero()) continue;
          const protectedShares = (BigInt(u.principalBasis.toString()) * WAD + index - 1n) / index;
          if (BigInt(u.shares.toString()) <= protectedShares) continue;
          await attempt("sweep " + u.owner.toBase58().slice(0, 6), async () =>
            send("sweep " + u.owner.toBase58().slice(0, 6), await client.sweepIxs(u.owner as PublicKey, owner)),
          );
        }
      });
    }

    await new Promise((r) => setTimeout(r, Math.max(0, CYCLE_MS - (Date.now() - start))));
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
