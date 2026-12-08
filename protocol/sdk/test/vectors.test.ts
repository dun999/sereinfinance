// The SDK reimplements the program's arithmetic for previews and account views. These vectors are
// written by the program's own Rust (programs/serein/tests/math_vectors.rs, UPDATE_VECTORS=1), so a
// change on either side that is not mirrored on the other fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  accountHealth,
  cashRate,
  hourlyFundingPpb,
  initialMargin,
  maintenanceMargin,
  monthsToRepay,
  notional,
  pendingFunding,
  positionLeverage,
  quote,
  restingCost,
  transferMargin,
  triggerFires,
  upnl,
  type RawPosition,
  type RestingOrder,
  type Risk,
} from "../src/math";

type Case<I, O> = { inputs: I; output: O };
type S = string;
const vectors = JSON.parse(readFileSync(new URL("../../tests/vectors/math.json", import.meta.url), "utf8")) as {
  cash_rate: Case<{ apy: S }, S>[];
  hourly_funding_ppb: Case<{ avg_premium_ppb: S; interest_ppb_8h: S; clamp_ppb: S; cap_ppb_hour: S }, S>[];
  months_to_repay: Case<{ debt: S; principal: S; apy: S }, S | null>[];
  notional: Case<{ base: S; price: S }, S>[];
  trigger_fires: Case<{ side: "buy" | "sell"; kind: "tp" | "sl"; trigger_price: S; mark: S }, boolean>[];
  quote: Case<{ principal: S; months: S; apy: S; hurdle: S; haircut: S; premium: S }, { budget: S; credit: S } | null>[];
  portfolio: Case<
    {
      collateral: S;
      maker_fee_ppm: S;
      orders: { market: S; side: "buy" | "sell"; base: S; price: S }[];
      positions: Record<"base" | "entry_quote" | "funding_snapshot" | "leverage" | "open_bids" | "open_asks", S>[];
      risk: { mark: S[]; mmr: S[]; max_lev: S[]; cum: S[] };
    },
    {
      equity: S;
      initial_margin: S;
      maintenance_margin: S;
      transfer_margin: S;
      resting_cost: S;
      per_market: { leverage: S; pending_funding: S; upnl: S }[];
    }
  >[];
};
const B = BigInt;
const N = Number;

test("cash rate", () => {
  for (const { inputs, output } of vectors.cash_rate) assert.equal(cashRate(N(inputs.apy)), B(output), inputs.apy);
});

test("hourly funding", () => {
  for (const { inputs: i, output } of vectors.hourly_funding_ppb)
    assert.equal(
      hourlyFundingPpb(B(i.avg_premium_ppb), B(i.interest_ppb_8h), B(i.clamp_ppb), B(i.cap_ppb_hour)),
      B(output),
      JSON.stringify(i),
    );
});

test("notional", () => {
  for (const { inputs, output } of vectors.notional) assert.equal(notional(B(inputs.base), B(inputs.price)), B(output));
});

test("quote", () => {
  assert.ok(vectors.quote.length > 0);
  for (const { inputs: i, output } of vectors.quote) {
    const p = { floorApyPpm: N(i.apy), lpHurdlePpm: N(i.hurdle), haircutPpm: N(i.haircut), premiumPpm: N(i.premium) };
    if (output === null) {
      assert.throws(() => quote(B(i.principal), N(i.months), p), JSON.stringify(i));
      continue;
    }
    const q = quote(B(i.principal), N(i.months), p);
    assert.deepEqual({ budget: q.riskBudget, credit: q.maxCredit }, { budget: B(output.budget), credit: B(output.credit) }, JSON.stringify(i));
  }
});

test("months to repay (Rust returns WAD fixed point, the SDK a float)", () => {
  for (const { inputs: i, output } of vectors.months_to_repay) {
    const got = monthsToRepay(B(i.debt), B(i.principal), N(i.apy));
    if (output === null) assert.equal(got, null, JSON.stringify(i));
    else {
      const want = N(output) / 1e12;
      assert.ok(got !== null && Math.abs(got - want) <= Math.max(1e-9, want * 1e-12), `${JSON.stringify(i)}: ${got} vs ${want}`);
    }
  }
});

test("portfolio margin, equity and resting-order reservation", () => {
  assert.ok(vectors.portfolio.some((c) => c.inputs.orders.length > 0), "vectors include resting orders");
  for (const { inputs: i, output: o } of vectors.portfolio) {
    const r: Risk = {
      mark: i.risk.mark.map(B),
      mmrPpm: i.risk.mmr.map(N),
      maxLeverage: i.risk.max_lev.map(N),
      cumFunding: i.risk.cum.map(B),
    };
    const ps: RawPosition[] = i.positions.map((p) => ({
      base: B(p.base),
      entryQuote: B(p.entry_quote),
      fundingSnapshot: B(p.funding_snapshot),
      leverage: N(p.leverage),
      openBids: B(p.open_bids),
      openAsks: B(p.open_asks),
    }));
    const orders: RestingOrder[] = i.orders.map((x) => ({ market: N(x.market), side: x.side, sizeE6: B(x.base), priceE6: B(x.price) }));
    const resting = restingCost(orders, r, N(i.maker_fee_ppm));
    const h = accountHealth(B(i.collateral), ps, r, resting);
    assert.deepEqual(
      {
        resting_cost: resting,
        equity: h.equity,
        initial_margin: initialMargin(ps, r, resting),
        maintenance_margin: maintenanceMargin(ps, r),
        transfer_margin: transferMargin(ps, r, resting),
        per_market: ps.map((p, m) => ({
          leverage: positionLeverage(p, r.maxLeverage[m]),
          pending_funding: pendingFunding(p, r.cumFunding[m]),
          upnl: upnl(p, r.mark[m]),
        })),
      },
      {
        resting_cost: B(o.resting_cost),
        equity: B(o.equity),
        initial_margin: B(o.initial_margin),
        maintenance_margin: B(o.maintenance_margin),
        transfer_margin: B(o.transfer_margin),
        per_market: o.per_market.map((x) => ({ leverage: B(x.leverage), pending_funding: B(x.pending_funding), upnl: B(x.upnl) })),
      },
    );
    assert.equal(h.initialMargin, initialMargin(ps, r, resting));
  }
});

test("trigger condition", () => {
  assert.equal(vectors.trigger_fires.length, 12);
  for (const { inputs: i, output } of vectors.trigger_fires)
    assert.equal(triggerFires(i.side, i.kind, B(i.trigger_price), B(i.mark)), output, JSON.stringify(i));
});
