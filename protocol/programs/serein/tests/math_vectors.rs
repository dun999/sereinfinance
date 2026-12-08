//! Deterministic reference data for integer-only SDK implementations.
use serde_json::{json, Value};
use serein::{engine::*, math::*, PerpAccount, PerpPosition, Side, TriggerKind, MARKETS};
use std::{fs, path::Path};

macro_rules! inputs {
    ($($field:ident),+ $(,)?) => {
        json!({$(stringify!($field): $field.to_string()),+})
    };
}

fn row(inputs: Value, output: Value) -> Value {
    json!({ "inputs": inputs, "output": output })
}

fn credit_vectors() -> Value {
    let mut quotes = Vec::new();
    let mut repayment = Vec::new();
    let mut rates = Vec::new();
    for apy in [0, 1, 28_600, 1_000_000] {
        rates.push(row(
            inputs!(apy),
            json!(cash_rate(apy).unwrap().to_string()),
        ));
        for principal in [0, 20_000_000_001] {
            for months in [1, 12, 36] {
                for hurdle in [0, 80_000] {
                    let (haircut, premium) = (800_000, 50_000);
                    let (budget, credit) =
                        quote(principal, months, apy, hurdle, haircut, premium).unwrap();
                    quotes.push(row(
                        inputs!(principal, months, apy, hurdle, haircut, premium),
                        inputs!(budget, credit),
                    ));
                }
            }
            for debt in [0, 831_316_501] {
                let months = months_to_repay(debt, principal, apy).unwrap();
                repayment.push(row(
                    inputs!(debt, principal, apy),
                    json!(months.map(|x| x.to_string())),
                ));
            }
        }
    }
    json!({"cash_rate": rates, "quote": quotes, "months_to_repay": repayment})
}

fn arithmetic_vectors() -> Value {
    let mut funding = Vec::new();
    let (interest_ppb_8h, clamp_ppb, cap_ppb_hour) = (100_000, 500_000, 5_000_000);
    for avg_premium_ppb in [
        -40_500_008,
        -40_500_000,
        -9_123_457,
        0,
        10_000_000,
        40_500_000,
        40_500_008,
    ] {
        let rate = hourly_funding_ppb(avg_premium_ppb, interest_ppb_8h, clamp_ppb, cap_ppb_hour);
        funding.push(row(
            inputs!(avg_premium_ppb, interest_ppb_8h, clamp_ppb, cap_ppb_hour),
            json!(rate.to_string()),
        ));
    }
    let notionals: Vec<_> = [
        (0, 100_000_000),
        (999_999, 1),
        (1_234_567, 98_765_432),
        (u64::MAX, u64::MAX),
    ]
    .into_iter()
    .map(|(base, price)| {
        row(
            inputs!(base, price),
            json!(notional(base, price).to_string()),
        )
    })
    .collect();
    let ceilings: Vec<_> = [
        (0, 7, 3),
        (6, 5, 3),
        (7, 5, 3),
        (u128::from(u64::MAX), 9, 1_000_000),
    ]
    .into_iter()
    .map(|(a, b, d)| {
        row(
            inputs!(a, b, d),
            json!(ceil_mul_div(a, b, d).unwrap().to_string()),
        )
    })
    .collect();
    let portions: Vec<_> = [
        (0, 1_000_000),
        (1, 999_999),
        (1_234_567, 150),
        (u64::MAX, 1_000_000),
    ]
    .into_iter()
    .map(|(n, ppm)| row(inputs!(n, ppm), json!(portion(n, ppm).unwrap().to_string())))
    .collect();
    json!({"hourly_funding_ppb": funding, "notional": notionals, "ceil_mul_div": ceilings, "portion": portions})
}

fn portfolio_vectors() -> Vec<Value> {
    let risk = Risk {
        mark: [101_234_567, 71_345_679, 25_000_001],
        mmr: [50_000, 25_000, 60_000],
        max_lev: [10, 20, 8],
        cum: [2_345_678_912_345, -1_234_567_890_123, 0],
    };
    let risk_json = json!({
        "mark": risk.mark.map(|v| v.to_string()), "mmr": risk.mmr.map(|v| v.to_string()),
        "max_lev": risk.max_lev.map(|v| v.to_string()), "cum": risk.cum.map(|v| v.to_string())
    });
    let mut cases = Vec::new();
    for bases in [
        [0, 0, 0],
        [3_123_456, -2_123_457, 0],
        [-4_234_567, 0, 1_000_003],
    ] {
        for resting in [false, true] {
            let positions = std::array::from_fn(|i| PerpPosition {
                base: bases[i],
                entry_quote: bases[i] * [100, 72, 24][i],
                funding_snapshot: [1_234_567_890_121, -987_654_321_015, 0][i],
                leverage: [0, 99, 3][i],
                open_bids: if resting {
                    [100_001, 2_000_003, 0][i]
                } else {
                    0
                },
                open_asks: if resting {
                    [6_000_003, 200_007, 1_000_000][i]
                } else {
                    0
                },
            });
            let collateral = 120_000_001;
            let account = PerpAccount {
                owner: Default::default(),
                delegate: Default::default(),
                collateral,
                positions,
                triggers: Default::default(),
                open_orders: if resting { 5 } else { 0 },
                realized_pnl: 0,
                fees_paid: 0,
                funding_paid: 0,
                volume: 0,
                last_partial_liq: 0,
                is_liquidity: false,
                bump: 0,
            };
            let position_inputs: Vec<_> = positions
                .iter()
                .map(|p| {
                    let PerpPosition {
                        base,
                        entry_quote,
                        funding_snapshot,
                        leverage,
                        open_bids,
                        open_asks,
                    } = p;
                    inputs!(
                        base,
                        entry_quote,
                        funding_snapshot,
                        leverage,
                        open_bids,
                        open_asks
                    )
                })
                .collect();
            let maker_fee_ppm = 150;
            let mut orders = Vec::new();
            let mut resting_cost = 0;
            for (market, p) in positions.iter().enumerate() {
                let mark = risk.mark[market];
                for (bid, base, price) in [
                    (true, p.open_bids, mark + [1_100_001, 0, 25][market]),
                    (false, p.open_asks, mark - [0, 399_999, 3][market]),
                ] {
                    if base != 0 {
                        resting_cost += order_cost(bid, base, price, mark, maker_fee_ppm);
                        orders.push(json!({
                            "market": market.to_string(), "side": if bid { "buy" } else { "sell" },
                            "base": base.to_string(), "price": price.to_string()
                        }));
                    }
                }
            }
            let by_market: Vec<_> = (0..MARKETS)
                .map(|i| {
                    let p = &positions[i];
                    json!({
                        "pending_funding": pending_funding(p, risk.cum[i]).to_string(),
                        "upnl": upnl(p, risk.mark[i]).to_string(),
                        "leverage": leverage(p, risk.max_lev[i]).to_string()
                    })
                })
                .collect();
            cases.push(row(
                json!({
                    "collateral": collateral.to_string(), "positions": position_inputs, "risk": risk_json,
                    "maker_fee_ppm": maker_fee_ppm.to_string(), "orders": orders
                }),
                json!({
                    "per_market": by_market, "equity": equity(&account, &risk).to_string(),
                    "resting_cost": resting_cost.to_string(),
                    "initial_margin": initial_margin(&account, &risk, resting_cost).to_string(),
                    "maintenance_margin": maintenance_margin(&account, &risk).to_string(),
                    "transfer_margin": transfer_margin(&account, &risk, resting_cost).to_string()
                })
            ));
        }
    }
    cases
}

fn trigger_vectors() -> Vec<Value> {
    let mut cases = Vec::new();
    for (side, side_name) in [(Side::Buy, "buy"), (Side::Sell, "sell")] {
        for (kind, kind_name) in [
            (TriggerKind::TakeProfit, "tp"),
            (TriggerKind::StopLoss, "sl"),
        ] {
            for mark in [99_999_999u64, 100_000_000, 100_000_001] {
                cases.push(row(
                    json!({ "side": side_name, "kind": kind_name, "trigger_price": "100000000", "mark": mark.to_string() }),
                    json!(trigger_fires(side, kind, 100_000_000, mark)),
                ));
            }
        }
    }
    cases
}

#[test]
fn sdk_math_vectors_match() {
    let mut vectors = credit_vectors();
    vectors
        .as_object_mut()
        .unwrap()
        .extend(arithmetic_vectors().as_object().unwrap().clone());
    vectors["portfolio"] = json!(portfolio_vectors());
    vectors["trigger_fires"] = json!(trigger_vectors());
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/vectors/math.json");
    let expected = serde_json::to_string_pretty(&vectors).unwrap() + "\n";
    if std::env::var("UPDATE_VECTORS").as_deref() == Ok("1") {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, expected).unwrap();
    } else {
        assert_eq!(fs::read_to_string(path).unwrap(), expected);
    }
}
