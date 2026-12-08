#!/usr/bin/env python3
"""
Serein economic model: floating-yield snapshot, historical replay, and projection.

Pulls live Solana stablecoin yields (DefiLlama + Kamino public APIs), measures
*realized* cash yield from Kamino's on-chain cToken exchange rate, and answers:

  1. How much credit can a deposit be underwritten for?        (credit quote)
  2. If the trader loses it all, how long until release?        (Dynamic Time Margin)
  3. What would that have looked like on every past start day?  (historical replay)
  4. What does the forward distribution look like?              (block bootstrap)
  5. Does the LP get paid enough to fund it?                    (LP IRR)

Usage:  python3 model/serein_model.py            -> writes model/snapshot.json
Stdlib only. No keys. Numbers are a point-in-time snapshot, not a forecast.
"""
import json
import math
import random
import statistics as st
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(__file__).with_name("snapshot.json")
UA = {"User-Agent": "serein-model/0.1"}

# ---------------------------------------------------------------- parameters
P = 20_000.0             # principal (USDC)
HAIRCUT = 0.80           # credit haircut on PV of conservative yield
LP_HURDLE = 0.08         # annual discount rate = LP cost of capital
PREMIUM = 0.05           # flat, non-compounding financing premium per draw
LP_SHARE = 0.80          # share of premium to LPs (rest = protocol revenue)
HORIZONS = {"A": 12, "B_24": 24, "B_36": 36}   # underwriting horizons (months)
SIMS = 10_000
BLOCK_DAYS = 30
SEED = 7

KAMINO_MAIN = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF"
KAMINO_USDC_RESERVE = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59"

# DefiLlama pool ids for the Solana stablecoin venues Serein would underwrite against
LLAMA_POOLS = {
    "d783c8df-e2ed-44b4-8317-161ccc1b5f06": ("Jupiter Lend", "USDC", "Earn"),
    "1183ffb5-0049-5e11-859c-c1bf2788214c": ("Jupiter Lend", "PYUSD", "Earn · Sentora market"),
    "a2fbc7ec-22c2-43fe-aa42-49f854aa940d": ("Jupiter Lend", "USDT", "Earn"),
    "36f636df-3783-5b1b-b1c9-493e72cc51f4": ("Kamino", "PYUSD", "Sentora vault"),
    "8c4bbc10-5763-5d5b-8450-05ddd24b1c33": ("Kamino", "USDC", "RockawayX RWA vault"),
    "058afa77-d1cc-537c-9c28-1da002b45631": ("Kamino", "USDC", "Steakhouse vault"),
    "c21ad4e2-bec0-5aed-9588-fc3be164d7f8": ("Kamino", "USDG", "Steakhouse High Yield vault"),
    "dde4c16c-504d-470b-9404-006287ce0906": ("Save", "USDC", "Main pool"),
}


def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.load(r)


def pct(a, p):
    a = sorted(a)
    i = (len(a) - 1) * p
    lo = int(i)
    hi = min(lo + 1, len(a) - 1)
    return a[lo] + (a[hi] - a[lo]) * (i - lo)


def r2(x, n=2):
    return None if x is None else round(x, n)


# ---------------------------------------------------------------- 1. snapshot
def snapshot():
    pools = {p["pool"]: p for p in get("https://yields.llama.fi/pools")["data"]}
    rows = []
    for pid, (proto, sym, meta) in LLAMA_POOLS.items():
        p = pools.get(pid)
        if not p:
            continue
        rows.append({
            "protocol": proto, "asset": sym, "market": meta, "source": "DefiLlama",
            "apy": r2(p["apy"]), "apy_base": r2(p.get("apyBase")),
            "apy_reward": r2(p.get("apyReward") or 0),
            "apy_mean_30d": r2(p.get("apyMean30d")),
            "tvl_usd": round(p["tvlUsd"]),
            "pool": pid,
        })
    # Kamino main market straight from Kamino's API (not indexed by DefiLlama)
    km = get(f"https://api.kamino.finance/kamino-market/{KAMINO_MAIN}/reserves/metrics")
    for r in km:
        if r["reserve"] == KAMINO_USDC_RESERVE:
            s, b = float(r["totalSupplyUsd"]), float(r["totalBorrowUsd"])
            rows.append({
                "protocol": "Kamino", "asset": "USDC", "market": "Main market",
                "source": "Kamino API", "apy": r2(float(r["supplyApy"]) * 100),
                "apy_base": r2(float(r["supplyApy"]) * 100), "apy_reward": 0.0,
                "apy_mean_30d": None, "tvl_usd": round(s),
                "utilization": r2(b / s * 100, 1),
                "borrow_apy": r2(float(r["borrowApy"]) * 100),
                "pool": r["reserve"],
            })
    rows.sort(key=lambda x: -x["tvl_usd"])
    return rows


# ---------------------------------------------------------------- 2. realized history
def kamino_history():
    end = datetime.now(timezone.utc).date()
    start = end - timedelta(days=760)
    url = (f"https://api.kamino.finance/kamino-market/{KAMINO_MAIN}/reserves/"
           f"{KAMINO_USDC_RESERVE}/metrics/history?env=mainnet-beta"
           f"&start={start}T00:00:00Z&end={end}T00:00:00Z&frequency=day")
    by = {}
    for h in get(url)["history"]:
        m = h["metrics"]
        by[h["timestamp"][:10]] = {
            "date": h["timestamp"][:10],
            "apy": float(m["supplyInterestAPY"]) * 100,
            # cToken exchange rate (collateral per USDC) falls as interest accrues
            "er": float(m["exchangeRate"]),
            "tvl": float(m["depositTvl"]),
        }
    rows = [by[d] for d in sorted(by)]
    # realized daily growth of 1 USDC supplied, from the exchange rate
    for i, r in enumerate(rows):
        r["g"] = 0.0 if i == 0 else rows[i - 1]["er"] / r["er"] - 1
    return rows


def realized_stats(rows):
    def ann(i0, i1):
        days = (datetime.fromisoformat(rows[i1]["date"]) - datetime.fromisoformat(rows[i0]["date"])).days
        return ((rows[i0]["er"] / rows[i1]["er"]) ** (365 / days) - 1) * 100

    n = len(rows) - 1
    roll90 = [ann(i - 90, i) for i in range(90, len(rows))]
    roll365 = [(rows[i - 365]["er"] / rows[i]["er"] - 1) * 100 for i in range(365, len(rows))]
    months = defaultdict(list)
    for r in rows:
        months[r["date"][:7]].append(r)
    monthly = []
    for m in sorted(months):
        rs = months[m]
        days = max(1, (datetime.fromisoformat(rs[-1]["date"]) - datetime.fromisoformat(rs[0]["date"])).days)
        g = rs[0]["er"] / rs[-1]["er"]
        monthly.append({
            "month": m,
            "realized": r2((g ** (365 / days) - 1) * 100),
            "apy_avg": r2(st.mean(x["apy"] for x in rs)),
            "apy_min": r2(min(x["apy"] for x in rs)),
            "apy_max": r2(max(x["apy"] for x in rs)),
            "tvl_m": r2(rs[-1]["tvl"] / 1e6, 1),
        })
    apys = [r["apy"] for r in rows]
    full_days = (datetime.fromisoformat(rows[-1]["date"]) - datetime.fromisoformat(rows[0]["date"])).days
    return {
        "from": rows[0]["date"], "to": rows[-1]["date"], "days": len(rows),
        "trailing": {f"{k}d": r2(ann(n - k, n)) for k in (7, 30, 90, 180, 365)},
        "full_period_annualized": r2(ann(0, n)),
        "full_period_total": r2((rows[0]["er"] / rows[-1]["er"] - 1) * 100),
        "full_period_years": r2(full_days / 365),
        "rolling90": {"min": r2(min(roll90)), "p10": r2(pct(roll90, .10)), "p25": r2(pct(roll90, .25)),
                      "median": r2(pct(roll90, .5)), "p75": r2(pct(roll90, .75)),
                      "p90": r2(pct(roll90, .90)), "max": r2(max(roll90))},
        "rolling365": {"min": r2(min(roll365)), "median": r2(pct(roll365, .5)), "max": r2(max(roll365))},
        "spot_apy": {"min": r2(min(apys)), "p10": r2(pct(apys, .1)), "median": r2(pct(apys, .5)),
                     "p90": r2(pct(apys, .9)), "max": r2(max(apys))},
        "monthly": monthly,
        "worst_month": min(monthly[:-1], key=lambda m: m["realized"]),
        "best_month": max(monthly[:-1], key=lambda m: m["realized"]),
    }


def llama_series_stats(pid, since):
    data = get(f"https://yields.llama.fi/chart/{pid}")["data"]
    by = {x["timestamp"][:10]: x.get("apy") or 0 for x in data}
    pts = [(d, by[d]) for d in sorted(by) if d >= since]
    v = [p[1] for p in pts]
    last90 = [p[1] for p in pts[-90:]]
    return {"from": pts[0][0], "to": pts[-1][0], "mean": r2(st.mean(v)), "mean_90d": r2(st.mean(last90)),
            "p10": r2(pct(v, .1)), "p90": r2(pct(v, .9)), "min": r2(min(v)), "max": r2(max(v))}


# ---------------------------------------------------------------- 3. credit quote
def cash_rate(apy):
    """APY assumes compounding. Swept yield does not compound, so the cash rate
    on a constant principal is the continuous rate r = ln(1 + APY)."""
    return math.log1p(apy)


def credit_quote(principal, apy, months):
    """credit = haircut * PV(conservative monthly cash yield) / (1 + premium)"""
    cf = principal * cash_rate(apy) / 12
    i = LP_HURDLE / 12
    pv = cf * (1 - (1 + i) ** -months) / i
    budget = HAIRCUT * pv
    credit = budget / (1 + PREMIUM)
    return {"months": months, "pv_yield": r2(pv), "risk_budget": r2(budget),
            "max_credit": r2(credit), "premium": r2(credit * PREMIUM),
            "obligation_if_lost": r2(credit * (1 + PREMIUM)),
            "credit_pct_of_principal": r2(credit / principal * 100)}


# ---------------------------------------------------------------- 4. time margin
def months_to_repay(debt, principal, apy):
    """Sweep mode: principal held at P, cash yield P*r swept to debt. T = D / (P r)."""
    if debt == 0:
        return 0.0
    r = cash_rate(apy)
    return None if principal == 0 or r <= 0 else debt / (principal * r) * 12


def months_to_repay_accrue(debt, principal, apy):
    """Accrue mode: vault compounds, debt settled once P e^{rT} >= P + D.
    T = ln(1 + D/P) / r  (always <= sweep time, since ln(1+x) < x)."""
    if debt == 0:
        return 0.0
    r = cash_rate(apy)
    return None if principal == 0 or r <= 0 else math.log1p(debt / principal) / r * 12


def months_compounding_debt(credit, principal, apy, borrow_apy):
    """Counterfactual: debt accrues at a compounding borrow rate b instead of a flat premium.
    dD/dt = b D - P r  ->  T = -(1/b) ln(1 - b D0 / (P r)); never repays if b D0 >= P r."""
    r, b = cash_rate(apy), cash_rate(borrow_apy)
    x = b * credit / (principal * r)
    return None if x >= 1 else -math.log1p(-x) / b * 12


def cost_invariance(debt, principal):
    """Sweep mode with T = D/(P r): forgone value at release is P(e^{rT} - 1) = P(e^{D/P} - 1),
    and its present value is P(1 - e^{-D/P}). Neither depends on r."""
    x = debt / principal
    return {"fv_cost": r2(principal * math.expm1(x)), "pv_cost": r2(-principal * math.expm1(-x)),
            "accrue_mode_fv_cost": r2(debt)}


def replay(rows, principal, debt):
    """For every historical start day, sweep realized yield until the debt is gone."""
    out = []
    for s in range(1, len(rows)):
        paid, days = 0.0, None
        for j in range(s, len(rows)):
            paid += principal * rows[j]["g"]
            if paid >= debt:
                days = (datetime.fromisoformat(rows[j]["date"]) - datetime.fromisoformat(rows[s - 1]["date"])).days
                break
        out.append({"start": rows[s - 1]["date"], "days": days, "paid": paid})
    # Start days that have not finished yet are right-censored. Finish them at the
    # trailing-90-day cash rate so recent (low-yield) starts are not silently dropped.
    last = datetime.fromisoformat(rows[-1]["date"])
    r90 = math.log(rows[-91]["er"] / rows[-1]["er"]) * 365 / 90
    for o in out:
        o["projected"] = o["days"] is None
        if o["projected"]:
            elapsed = (last - datetime.fromisoformat(o["start"])).days
            o["days"] = elapsed + (debt - o["paid"]) / (principal * r90) * 365
    allm = [o["days"] / 30.4375 for o in out]
    done = [o["days"] / 30.4375 for o in out if not o["projected"]]
    monthly_starts = [o for o in out if o["start"].endswith("-01")]
    q = lambda a: {"min": r2(min(a), 1), "p10": r2(pct(a, .1), 1), "median": r2(pct(a, .5), 1),
                   "p90": r2(pct(a, .9), 1), "max": r2(max(a), 1)}
    return {
        "starts_tested": len(out), "completed": len(done), "projected_with_r90": r2(r90 * 100, 2),
        "months_completed_only": q(done),
        "months": q(allm),
        "by_month_start": [{"start": o["start"], "months": r2(o["days"] / 30.4375, 1),
                            "projected": o["projected"], "repaid_so_far": r2(min(o["paid"], debt))}
                           for o in monthly_starts],
    }


def bootstrap(rows, principal, debt, horizon_m=60, lookback_days=365):
    """Circular 30-day block bootstrap of realized daily growth -> debt paths.
    Default regime = the last 365 days (excludes the late-2024 rate spike)."""
    rng = random.Random(SEED)
    g = [r["g"] for r in rows[-lookback_days:]]
    n = len(g)
    days = int(horizon_m * 30.4375)
    rec, curves = [], []
    for _ in range(SIMS):
        path, rem, hit = [], debt, None
        d = 0
        while d < days:
            s = rng.randrange(n)
            for k in range(BLOCK_DAYS):
                if d >= days:
                    break
                rem -= principal * g[(s + k) % n]
                d += 1
                if rem <= 0 and hit is None:
                    hit = d
                if d % 30 == 0:
                    path.append(max(rem, 0))
        rec.append(hit / 30.4375 if hit else float("inf"))
        curves.append(path)
    months = len(curves[0])
    fan = []
    for m in range(months):
        col = [c[m] for c in curves]
        fan.append({"month": m + 1, "p10": r2(pct(col, .1)), "p50": r2(pct(col, .5)), "p90": r2(pct(col, .9))})
    fin = [x for x in rec if x != float("inf")]
    mean_apy = (1 + st.mean(g)) ** 365 - 1
    jensen = {"mean_recovery_months": r2(st.mean(fin), 1),
              "recovery_at_mean_rate": r2(months_to_repay(debt, principal, mean_apy), 1),
              "mean_rate_apy": r2(mean_apy * 100)}
    return {
        "lookback_days": lookback_days,
        "jensen": jensen,
        "sims": SIMS, "block_days": BLOCK_DAYS,
        "recovery_months": {"p10": r2(pct(rec, .1), 1), "p50": r2(pct(rec, .5), 1),
                            "p90": r2(pct(rec, .9), 1), "p99": r2(pct(rec, .99), 1)},
        "share_within_12m": r2(sum(1 for x in rec if x <= 12) / SIMS * 100, 1),
        "share_within_24m": r2(sum(1 for x in rec if x <= 24) / SIMS * 100, 1),
        "unfinished_at_horizon": SIMS - len(fin),
        "fan": [f for f in fan if f["month"] <= 30],
    }


def jensen_regime(rows, principal, debt):
    """If a 90-day rate regime persists for the whole repayment, T = D/(P r) is convex in r,
    so E[T] > T(E[r]). Uses every rolling 90-day realized rate as an equally likely regime."""
    rates = [math.log(rows[i - 90]["er"] / rows[i]["er"]) * 365 / 90 for i in range(90, len(rows))]
    ts = [debt / (principal * r) * 12 for r in rates]
    mean_r = st.mean(rates)
    return {"regimes": len(rates), "mean_cash_rate": r2(mean_r * 100, 2),
            "months_at_mean_rate": r2(debt / (principal * mean_r) * 12, 1),
            "mean_months": r2(st.mean(ts), 1), "p90_months": r2(pct(ts, .9), 1)}


# ---------------------------------------------------------------- 5. LP economics
def lp_irr(principal, credit, y_annual):
    """LP advances `credit`; trader loses all of it. Repaid from yield, principal
    first, then the LP's share of the premium. Returns annualized IRR (%)."""
    r = principal * cash_rate(y_annual) / 12
    lp_total = credit + credit * PREMIUM * LP_SHARE
    flows, left = [-credit], lp_total
    while left > 1e-9:
        pay = min(r, left)
        flows.append(pay)
        left -= pay
    lo, hi = -0.99, 1.0
    for _ in range(200):
        mid = (lo + hi) / 2
        npv = sum(f / (1 + mid) ** t for t, f in enumerate(flows))
        lo, hi = (mid, hi) if npv > 0 else (lo, mid)
    return r2(((1 + lo) ** 12 - 1) * 100), len(flows) - 1


def main():
    snap = snapshot()
    rows = kamino_history()
    ks = realized_stats(rows)
    jup = llama_series_stats("d783c8df-e2ed-44b4-8317-161ccc1b5f06", "2025-01-01")

    k_spot = next(s for s in snap if s["market"] == "Main market")["apy"]
    j_spot = next(s for s in snap if s["protocol"] == "Jupiter Lend" and s["asset"] == "USDC")["apy"]

    scen = {
        "stress": {"label": "Worst month on record", "rate": ks["worst_month"]["realized"],
                   "why": f"Kamino USDC realized, {ks['worst_month']['month']}"},
        "floor": {"label": "Underwriting floor", "rate": ks["rolling90"]["p10"],
                  "why": "10th percentile of rolling 90-day realized yield"},
        "base": {"label": "Trailing 12 months", "rate": ks["trailing"]["365d"],
                 "why": "Kamino USDC realized, last 365 days"},
        "spot": {"label": "Today, blended", "rate": r2((k_spot + j_spot) / 2),
                 "why": "50/50 Kamino main USDC + Jupiter Lend USDC"},
        "upside": {"label": "Strong quarter", "rate": ks["rolling90"]["p90"],
                   "why": "90th percentile of rolling 90-day realized yield"},
    }
    y_u = scen["floor"]["rate"] / 100
    quotes = {k: credit_quote(P, y_u, m) for k, m in HORIZONS.items()}
    credit = quotes["B_24"]["max_credit"]
    debt = quotes["B_24"]["obligation_if_lost"]

    k_borrow = next(s for s in snap if s["market"] == "Main market")["borrow_apy"] / 100
    for s in scen.values():
        a = s["rate"] / 100
        s["cash_rate"] = r2(cash_rate(a) * 100, 3)
        s["months_to_release"] = r2(months_to_repay(debt, P, a), 1)
        s["months_accrue_mode"] = r2(months_to_repay_accrue(debt, P, a), 1)
        s["months_if_debt_compounded"] = r2(months_compounding_debt(credit, P, a, k_borrow), 1)
        s["spiral_threshold_credit"] = r2(P * cash_rate(a) / cash_rate(k_borrow))
        s["months_per_100_usd"] = r2(months_to_repay(100, P, a), 2)
        s["annual_yield_usd"] = r2(P * cash_rate(a))
        irr, n = lp_irr(P, credit, s["rate"] / 100)
        s["lp_irr"] = irr
        s["lp_spread_vs_passive"] = r2(irr - s["rate"])

    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "params": {"principal": P, "haircut": HAIRCUT, "lp_hurdle": LP_HURDLE, "premium": PREMIUM,
                   "lp_share": LP_SHARE, "underwriting_rate": scen["floor"]["rate"]},
        "venues": snap,
        "kamino_usdc_realized": ks,
        "jupiter_usdc_history": jup,
        "scenarios": scen,
        "quotes": quotes,
        "example": {"credit": credit, "obligation": debt,
                    "borrow_apy_reference": r2(k_borrow * 100), **cost_invariance(debt, P)},
        "replay": replay(rows, P, debt),
        "projection": bootstrap(rows, P, debt),
        "jensen_regime": jensen_regime(rows, P, debt),
        "projection_full_history": {k: v for k, v in bootstrap(rows, P, debt, lookback_days=len(rows) - 1).items()
                                    if k != "fan"},
        "daily_apy": [[r["date"], r2(r["apy"])] for r in rows],
    }
    OUT.write_text(json.dumps(out, indent=1))
    print(f"wrote {OUT}")
    print(json.dumps({k: out[k] for k in ("params", "scenarios", "quotes", "example")}, indent=1))
    print("replay", json.dumps(out["replay"]["months"]), "completed-only", json.dumps(out["replay"]["months_completed_only"]))
    for k in ("projection", "projection_full_history"):
        pr = out[k]
        print(k, json.dumps(pr["recovery_months"]), "jensen", json.dumps(pr["jensen"]),
              "<=12m", pr["share_within_12m"], "<=24m", pr["share_within_24m"])


if __name__ == "__main__":
    main()
