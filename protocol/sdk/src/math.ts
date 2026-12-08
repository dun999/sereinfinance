export type QuoteParams = {
  floorApyPpm: number;
  lpHurdlePpm: number;
  haircutPpm: number;
  premiumPpm: number;
};

export const WAD = 1_000_000_000_000n;
export const E6 = 1_000_000n;
export const PPM = 1_000_000n;
export const MAX_HORIZON_MONTHS = 36;
export const PPB = 1_000_000_000n;
const FUNDING_SCALE = 1_000_000_000_000_000n;
const U64_MAX = (1n << 64n) - 1n;

export function amount64(value: bigint): bigint {
  if (value < 0n || value > U64_MAX) throw new RangeError("Amount outside u64");
  return value;
}

function rate(value: number): bigint {
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000)
    throw new RangeError("Invalid ppm rate");
  return BigInt(value);
}

export function cashRate(apyPpm: number): bigint {
  const x = rate(apyPpm);
  const z = (x * WAD) / (2n * PPM + x);
  const z2 = (z * z) / WAD;
  let term = z,
    sum = 0n;
  for (let odd = 1n; odd <= 31n && term > 0n; odd += 2n) {
    sum += term / odd;
    term = (term * z2) / WAD;
  }
  return 2n * sum;
}

export function isValidHorizon(months: number): boolean {
  return Number.isInteger(months) && months >= 1 && months <= MAX_HORIZON_MONTHS;
}

const DEFAULT_PREMIUM_PPM = 50_000;

/** Margin that can be advanced against `principal` of collateral, from its floor yield. */
export function quote(principal: bigint, horizonMonths: number, p: Partial<QuoteParams> = {}) {
  amount64(principal);
  if (!isValidHorizon(horizonMonths)) throw new RangeError("Invalid horizon");
  const i = (rate(p.lpHurdlePpm ?? 80_000) * WAD) / (12n * PPM);
  let annuity = 0n,
    discount = WAD;
  for (let k = 0; k < horizonMonths; k++) {
    discount = (discount * WAD) / (WAD + i);
    annuity += discount;
  }
  const factor = (cashRate(p.floorApyPpm ?? 28_600) * annuity) / (12n * WAD);
  const riskBudget = amount64((((principal * factor) / WAD) * rate(p.haircutPpm ?? 800_000)) / PPM);
  const premiumRate = rate(p.premiumPpm ?? DEFAULT_PREMIUM_PPM);
  const maxCredit = (riskBudget * PPM) / (PPM + premiumRate);
  return { riskBudget, maxCredit, premium: (maxCredit * premiumRate) / PPM };
}

/** Shortest window covering the new obligation, including its rounded-down fee. */
export function horizonFor(
  principal: bigint,
  debt: bigint,
  amount: bigint,
  p: Partial<QuoteParams> = {},
  minMonths = 1,
): number | null {
  const fee = (amount64(amount) * rate(p.premiumPpm ?? DEFAULT_PREMIUM_PPM)) / PPM;
  const obligation = amount64(debt) + amount + fee;
  for (let months = Math.max(1, Math.ceil(minMonths)); months <= MAX_HORIZON_MONTHS; months++) {
    if (obligation <= quote(principal, months, p).riskBudget) return months;
  }
  return null;
}

export function drawFromBudget(budget: bigint, debt: bigint, premiumPpm = DEFAULT_PREMIUM_PPM): bigint {
  const room = budget - amount64(debt);
  if (room <= 0n) return 0n;
  // x + floor(x * premium / PPM) <= room iff x * (PPM + premium) < (room + 1) * PPM.
  return ((room + 1n) * PPM - 1n) / (PPM + rate(premiumPpm));
}

/** Largest additional draw the 36-month risk budget can cover, including the fee. */
export function maxDraw(principal: bigint, debt: bigint, p: Partial<QuoteParams> = {}): bigint {
  const { riskBudget } = quote(principal, MAX_HORIZON_MONTHS, p);
  return drawFromBudget(riskBudget, debt, p.premiumPpm);
}

export function monthsToRepay(debt: bigint, principal: bigint, apyPpm: number): number | null {
  amount64(debt);
  amount64(principal);
  if (debt === 0n) return 0;
  const denominator = principal * cashRate(apyPpm);
  return denominator === 0n ? null : Number(debt * 12n * WAD) / Number(denominator);
}

// ---------- perps ----------

const abs = (x: bigint) => (x < 0n ? -x : x);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

export function roundToTick(priceE6: bigint, tickE6: bigint, mode: "down" | "up" | "nearest" = "nearest") {
  const down = (priceE6 / tickE6) * tickE6;
  if (mode === "down" || down === priceE6) return max(down, tickE6);
  if (mode === "up") return down + tickE6;
  return priceE6 - down >= tickE6 / 2n ? down + tickE6 : max(down, tickE6);
}
export function roundToLot(sizeE6: bigint, lotE6: bigint) {
  return (sizeE6 / lotE6) * lotE6;
}
export function notional(baseE6: bigint, priceE6: bigint) {
  return (abs(baseE6) * priceE6) / E6;
}

/** Hyperliquid hourly funding from an average premium (ppb): clamp((P + clamp(I − P, ±c)) / 8, ±cap). */
export function hourlyFundingPpb(avgPremiumPpb: bigint, interest8h = 100_000n, clamp = 500_000n, cap = 5_000_000n) {
  const f8 = avgPremiumPpb + max(-clamp, min(clamp, interest8h - avgPremiumPpb));
  return max(-cap, min(cap, f8 / 8n));
}

/** One market's slice of the risk inputs. */
export type Risk = { mark: bigint[]; mmrPpm: number[]; maxLeverage: number[]; cumFunding: bigint[] };
export type RawPosition = {
  base: bigint;
  entryQuote: bigint;
  fundingSnapshot: bigint;
  leverage: number;
  openBids: bigint;
  openAsks: bigint;
};

export function positionLeverage(p: RawPosition, maxLeverage: number) {
  return BigInt(Math.max(1, p.leverage === 0 ? maxLeverage : Math.min(p.leverage, maxLeverage)));
}
/** Floor division; BigInt `/` truncates toward zero. */
const floorDiv = (n: bigint, d: bigint) => (n / d) * d === n || n >= 0n ? n / d : n / d - 1n;
/** Funding owed, rounded up against the account, as the program settles it. */
export function pendingFunding(p: RawPosition, cum: bigint) {
  return -floorDiv(-p.base * (cum - p.fundingSnapshot), FUNDING_SCALE);
}
/** Unrealized P&L at the mark, rounded down for both sides, as the program values it. */
export function upnl(p: RawPosition, mark: bigint) {
  return floorDiv(p.base * mark, E6) - p.entryQuote;
}
export function equity(collateral: bigint, ps: RawPosition[], r: Risk) {
  return ps.reduce((e, p, i) => e + upnl(p, r.mark[i]) - pendingFunding(p, r.cumFunding[i]), collateral);
}
const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d;

/**
 * What the program reserves for one resting order beyond its base margin: the loss if it fills at
 * its price instead of the mark (bids above mark, asks below) plus the maker fee, each rounded up.
 * Mirrors `order_cost` in engine.rs.
 */
export function orderCost(bid: boolean, baseE6: bigint, priceE6: bigint, markE6: bigint, makerFeePpm: number) {
  const distance = bid ? max(priceE6 - markE6, 0n) : max(markE6 - priceE6, 0n);
  return ceilDiv(baseE6 * distance, PPM) + ceilDiv(notional(baseE6, priceE6) * BigInt(makerFeePpm), PPM);
}
export type RestingOrder = { market: number; side: "buy" | "sell"; sizeE6: bigint; priceE6: bigint };
/** Sum of `orderCost` over an account's resting orders in every market. */
export function restingCost(orders: RestingOrder[], r: Risk, makerFeePpm: number) {
  return orders.reduce((t, o) => t + orderCost(o.side === "buy", o.sizeE6, o.priceE6, r.mark[o.market], makerFeePpm), 0n);
}

/** Positions plus resting orders on their worse side, at the effective leverage, plus `restingCostE6`. */
export function initialMargin(ps: RawPosition[], r: Risk, restingCostE6 = 0n) {
  return ps.reduce((im, p, i) => {
    const worst = max(abs(p.base + p.openBids), abs(p.base - p.openAsks));
    return im + (worst * r.mark[i]) / E6 / positionLeverage(p, r.maxLeverage[i]);
  }, restingCostE6);
}
export function maintenanceMargin(ps: RawPosition[], r: Risk) {
  return ps.reduce((mm, p, i) => mm + (((abs(p.base) * r.mark[i]) / E6) * BigInt(r.mmrPpm[i])) / PPM, 0n);
}
function positionNotional(ps: RawPosition[], r: Risk) {
  return ps.reduce((n, p, i) => n + (abs(p.base) * r.mark[i]) / E6, 0n);
}
/** Hyperliquid's transfer rule: an account keeps max(initial margin, 10% of position value). */
export function transferMargin(ps: RawPosition[], r: Risk, restingCostE6 = 0n) {
  return max(initialMargin(ps, r, restingCostE6), positionNotional(ps, r) / 10n);
}

export function accountHealth(collateral: bigint, ps: RawPosition[], r: Risk, restingCostE6 = 0n) {
  const funding = ps.reduce((f, p, i) => f + pendingFunding(p, r.cumFunding[i]), 0n);
  const eq = equity(collateral, ps, r);
  const im = initialMargin(ps, r, restingCostE6);
  const mm = maintenanceMargin(ps, r);
  const withdrawable = max(0n, min(collateral - funding, eq - transferMargin(ps, r, restingCostE6)));
  return {
    equity: eq,
    initialMargin: im,
    maintenanceMargin: mm,
    withdrawable,
    freeMargin: max(0n, eq - im),
    /** Maintenance margin over equity: liquidation starts at 1. */
    marginRatio: eq > 0n ? Number(mm) / Number(eq) : mm > 0n ? Infinity : 0,
  };
}

/** Mark price of market `i` at which this account's equity falls to maintenance margin. */
export function liquidationPrice(collateral: bigint, ps: RawPosition[], r: Risk, i: number): number | null {
  const p = ps[i];
  if (p.base === 0n) return null;
  const base = Number(p.base) / 1e6;
  const mark = Number(r.mark[i]) / 1e6;
  const eq = Number(equity(collateral, ps, r)) / 1e6;
  const others = ps.map((q, j) => (j === i ? { ...q, base: 0n } : q));
  const mmOther = Number(maintenanceMargin(others, r)) / 1e6;
  const mmr = r.mmrPpm[i] / 1e6;
  // eq + base·(x − mark) = mmOther + |base|·x·mmr
  const x = (mmOther - eq + base * mark) / (base - Math.abs(base) * mmr);
  return Number.isFinite(x) && x > 0 ? x : null;
}

/**
 * Whether a trigger fires at `markE6`, as the program decides. A sell trigger closes a long: take
 * profit at or above the trigger price, stop loss at or below. Reversed for buy triggers.
 */
export function triggerFires(side: "buy" | "sell", kind: "tp" | "sl", triggerPriceE6: bigint, markE6: bigint) {
  return (side === "sell") === (kind === "tp") ? markE6 >= triggerPriceE6 : markE6 <= triggerPriceE6;
}

export type Level = { priceE6: bigint; sizeE6: bigint };
/** Walk resting levels for a market order. `levels` are the opposite side, best first. */
export function simulateMarketFill(levels: Level[], sizeE6: bigint, limitE6?: bigint, buy = true) {
  let left = sizeE6,
    quote = 0n,
    worst = 0n;
  for (const l of levels) {
    if (left === 0n) break;
    if (limitE6 !== undefined && (buy ? l.priceE6 > limitE6 : l.priceE6 < limitE6)) break;
    const take = min(left, l.sizeE6);
    quote += (take * l.priceE6) / E6;
    left -= take;
    worst = l.priceE6;
  }
  const filled = sizeE6 - left;
  return {
    filledE6: filled,
    quoteE6: quote,
    avgPriceE6: filled > 0n ? (quote * E6) / filled : 0n,
    worstPriceE6: worst,
    complete: left === 0n,
  };
}
