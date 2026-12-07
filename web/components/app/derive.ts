"use client";

import { MARKETS, MAX_HORIZON_MONTHS, horizonFor, monthsToRepay, quote, type MarketView } from "@/lib/protocol";
import { useApp } from "./state";

const n6 = (e6: bigint) => Number(e6) / 1e6;
/** Price in a market's own precision (SOL 0.001, BTC 0.1, ETH 0.01). */
export function px(e6: bigint | number, market: number) {
  const v = typeof e6 === "bigint" ? n6(e6) : e6;
  const d = MARKETS[market]?.priceDecimals ?? 2;
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
/** Size in base units at the market's lot precision. */
export function sz(e6: bigint | number, market: number) {
  const v = typeof e6 === "bigint" ? n6(e6) : e6;
  const d = MARKETS[market]?.sizeDecimals ?? 4;
  return v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: d });
}
/** Funding rate in ppb per hour → percent string. */
export const fundingPct = (ppb: bigint | number, digits = 4) => {
  const v = Number(ppb) / 1e7;
  return `${v >= 0 ? "" : "−"}${Math.abs(v).toFixed(digits)}%`;
};
export const fundingApr = (ppb: bigint | number) => (Number(ppb) / 1e9) * 24 * 365;

export function useDerived() {
  const { protocol: p, user: u } = useApp();
  const cfg = p?.config;
  const credit = u?.credit ?? null;
  const perp = u?.perp ?? null;
  const basis = credit?.principalBasisE6 ?? 0n;
  const debt = credit?.debtE6 ?? 0n;
  const horizon = credit?.horizonMonths ?? 0;
  const premiumPpm = BigInt(cfg?.premiumPpm ?? 50_000);
  const apyPpm = p?.strategy.blendedApyPpm ?? 0;
  const floorPpm = p?.strategy.blendedFloorPpm ?? 28_600;
  const timeScale = cfg?.timeScale ?? 1;
  const lpCash = p?.liquidity.lpCashE6 ?? 0n;
  const qp = cfg ? { floorApyPpm: floorPpm, haircutPpm: cfg.haircutPpm, lpHurdlePpm: cfg.lpHurdlePpm, premiumPpm: cfg.premiumPpm } : {};

  /** Largest new margin advance at the longest window: what the budget has left after the debt, less the fee, capped by LP cash. */
  const drawable = (() => {
    if (basis === 0n) return { budget: 0n, byBudget: 0n, max: 0n };
    const q = quote(basis, MAX_HORIZON_MONTHS, qp);
    const left = q.riskBudget - debt;
    const byBudget = left > 0n ? (left * 1_000_000n) / (1_000_000n + premiumPpm) : 0n;
    return { budget: q.riskBudget, byBudget, max: byBudget < lpCash ? byBudget : lpCash };
  })();
  /** Shortest payback window (months) that covers a new draw; an open window can only be extended. */
  const windowFor = (amount: bigint) =>
    amount > 0n && basis > 0n ? horizonFor(basis, debt, amount, qp, debt > 0n || (perp?.positions.length ?? 0) > 0 ? Math.max(1, horizon) : 1) : null;

  const monthsLeft = debt > 0n ? monthsToRepay(debt, basis, apyPpm) : 0;
  const monthsLeftFloor = debt > 0n ? monthsToRepay(debt, basis, floorPpm) : 0;
  const repaid = credit?.repaidE6 ?? 0n;
  const market = (i: number): MarketView | undefined => p?.markets[i];
  const fresh = (m: MarketView | undefined, now: number) =>
    !!m && m.oraclePriceE6 > 0n && m.markPriceE6 > 0n && (now === 0 || now - m.oracleTs <= (cfg?.maxOracleAgeSecs ?? 120));
  const positions = perp?.positions ?? [];
  const openPnl = positions.reduce((a, x) => a + x.upnlE6, 0n);
  const notional = positions.reduce((a, x) => a + x.notionalE6, 0n);
  const accountLeverage = perp && perp.equityE6 > 0n ? Number(notional) / Number(perp.equityE6) : 0;

  return {
    p, u, cfg, credit, perp, basis, debt, horizon, premiumPpm, apyPpm, floorPpm, timeScale, lpCash, drawable, windowFor,
    monthsLeft, monthsLeftFloor, repaid, market, fresh, positions, openPnl, notional, accountLeverage,
  };
}
