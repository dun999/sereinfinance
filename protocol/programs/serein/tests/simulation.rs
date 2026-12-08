//! Stateful accounting checks against the serialized accounts of a local SBF program.
#![allow(dead_code, unused_imports)] // Each suite uses a different subset of World.
include!("common/world.rs");

use proptest::strategy::Strategy as _;
use proptest::{
    prelude::*,
    test_runner::{FileFailurePersistence, RngSeed, TestCaseError},
};
use serein::{BOOK_DEPTH, MARKETS};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy)]
enum Action {
    Faucet,
    Deposit,
    Draw,
    PerpDeposit,
    Withdraw,
    Order,
    Cancel,
    Quotes,
    Price,
    Funding,
    Trigger,
    ExecuteTrigger,
    Liquidate,
    Backstop,
    Settle,
    Collect,
}

#[derive(Debug, Clone)]
struct Op {
    action: Action,
    second: bool,
    market: u8,
    buy: bool,
    size: u8,
    offset: i8,
    mode: u8,
}

fn operations() -> impl proptest::strategy::Strategy<Value = Vec<Op>> {
    use Action::*;
    let actions = prop::sample::select(vec![
        Faucet,
        Deposit,
        Draw,
        PerpDeposit,
        Withdraw,
        Order,
        Order,
        Order,
        Order,
        Order,
        Order,
        Cancel,
        Quotes,
        Quotes,
        Price,
        Price,
        Funding,
        Trigger,
        ExecuteTrigger,
        Liquidate,
        Backstop,
        Settle,
        Collect,
    ]);
    prop::collection::vec(
        (
            actions,
            any::<bool>(),
            0..3u8,
            any::<bool>(),
            1..=60u8,
            -10..=10i8,
            0..3u8,
        )
            .prop_map(|(action, second, market, buy, size, offset, mode)| Op {
                action,
                second,
                market,
                buy,
                size,
                offset,
                mode,
            }),
        20..=60,
    )
}

fn trader_keys(w: &World) -> [Pubkey; 3] {
    [
        perp_key(w.pk(Who::Trader)),
        perp_key(w.pk(Who::Other)),
        liq_key(),
    ]
}

impl Op {
    fn apply(&self, w: &mut World) -> Result<(), String> {
        let who = if self.second { Who::Other } else { Who::Trader };
        let market = self.market;
        let mut at = w.at(who);
        at.market = market;
        let keys = trader_keys(w);
        let makers = [keys[usize::from(!self.second)], keys[2]];
        let m = w.market(market);
        let side = Side::from_bid(self.buy);
        let base = (20 * ONE * ONE / m.mark_price / m.lot + 1) * m.lot * u64::from(self.size);
        let mid = m.mark_price / m.tick * m.tick;
        let price = mid
            .saturating_add_signed(i64::from(self.offset) * m.tick as i64)
            .max(m.tick);
        let amount = u64::from(self.size) * ONE;
        match self.action {
            Action::Faucet => w.call(who, ix::Faucet { amount }),
            Action::Deposit => w.call(who, ix::Deposit { amount }),
            Action::Draw => w.call(
                who,
                ix::DrawCredit {
                    amount,
                    horizon_months: 24,
                },
            ),
            Action::PerpDeposit => w.call(who, ix::PerpDeposit { amount }),
            Action::Withdraw => w.call(who, ix::PerpWithdraw { amount }),
            Action::Order => {
                let args = OrderArgs {
                    market,
                    side,
                    price,
                    base,
                    tif: [Gtc, Ioc, Alo][self.mode as usize],
                    reduce_only: false,
                    client_id: 0,
                };
                w.exec(who, at, ix::PlaceOrder { args }, &makers)
            }
            Action::Cancel if self.mode == 0 => {
                let book = w.book(market);
                let id = (0..book.count(self.buy))
                    .map(|i| book.order(self.buy, i))
                    .find(|o| o.owner == perp_key(at.owner))
                    .map_or(0, |o| o.id);
                w.exec(
                    who,
                    at,
                    ix::CancelOrder {
                        market,
                        order_id: id,
                    },
                    &[],
                )
            }
            Action::Cancel => w.exec(who, at, ix::CancelAll { market }, &[]),
            Action::Quotes => {
                let at = At {
                    signer: w.pk(Who::Keeper),
                    owner: key("authority"),
                    market,
                    perp: Some(liq_key()),
                };
                let quotes = vec![
                    Quote {
                        side: Buy,
                        price: mid - m.tick,
                        base,
                    },
                    Quote {
                        side: Sell,
                        price: mid + m.tick,
                        base,
                    },
                ];
                w.exec(Who::Keeper, at, ix::ReplaceQuotes { market, quotes }, &[])
            }
            Action::Price => {
                w.warp(if self.mode == 2 {
                    3600
                } else {
                    i64::from(self.size)
                });
                // An absolute price band keeps sequences and their shrinks in the same domain.
                w.prices[market as usize] = [100, 60_000, 2_000][market as usize]
                    * ONE
                    * (100 + i64::from(self.offset) * 3) as u64
                    / 100;
                for i in 0..MARKETS {
                    w.write_pyth(
                        i,
                        w.prices[i],
                        w.prices[i] / 2000,
                        w.now(),
                        true,
                        PYTH_RECEIVER,
                    );
                }
                w.call(Who::Keeper, ix::RefreshMarkets {})
            }
            Action::Funding => w.call(Who::Keeper, ix::SettleFunding {}),
            Action::Trigger => w.exec(
                who,
                at,
                ix::PlaceTrigger {
                    market,
                    side,
                    kind: TriggerKind::StopLoss,
                    trigger_price: if self.buy { mid + m.tick } else { mid - m.tick },
                    size: 0,
                    limit_price: 0,
                },
                &[],
            ),
            Action::ExecuteTrigger => w.exec(
                who,
                at,
                ix::ExecuteTrigger {
                    market,
                    slot: self.mode,
                },
                &makers,
            ),
            Action::Liquidate => w.exec(who, at, ix::Liquidate { market }, &makers),
            Action::Backstop => w.exec(who, at, ix::BackstopLiquidate {}, &[]),
            Action::Settle => w.call(who, ix::Settle {}),
            Action::Collect => w.call(who, ix::CollectFees {}),
        }
    }
}

/// Signed increase in aggregate (collateral - entry quote) from splitting a flip into
/// independently rounded closing and opening notionals. On these books tick * lot is a
/// multiple of E6, so only a backstop at an off-tick mark can contribute.
fn backstop_dust(w: &World, op: &Op) -> i128 {
    if !matches!(op.action, Action::Backstop) {
        return 0;
    }
    let trader = w.perp(if op.second { Who::Other } else { Who::Trader });
    let lp = w.liq();
    let mut dust = 0;
    for i in 0..MARKETS {
        let qty = trader.positions[i].base;
        let held = lp.positions[i].base;
        if qty.signum() == -held.signum() && qty.unsigned_abs() > held.unsigned_abs() {
            let mark = w.market(i as u8).mark_price;
            let value = |base| math::notional(base, mark) as i128;
            let close = held.unsigned_abs();
            dust += i128::from(qty.signum())
                * (value(qty.unsigned_abs()) - value(close) - value(qty.unsigned_abs() - close));
        }
    }
    dust
}

/// Clearing-vault identity, exact in token base units:
///
/// `vault = Σ(collateral − entry_quote + funding_paid) + Σ fees_accrued + insurance − flip_dust`
///
/// Rounding sources, none of which breaks the identity: funding settlement rounds up against the
/// account and is recorded verbatim in `funding_paid`; prorating `entry_quote` on a reduction
/// truncates, but the same amount leaves basis and enters realized P&L; fees round up with an
/// equal credit to `fees_accrued`; fee collection floors the LP share and credits the exact
/// remainder to insurance; backstop flips leave the dust described on `backstop_dust`.
///
/// Solvency, with zero tolerance: when no account has negative equity, the vault covers
/// Σ equity + fees + insurance. It holds exactly because equity rounds against the account
/// (mark value down, pending funding up), so summed claims never exceed realizable value.
fn check(w: &World, flip_dust: i128) -> Result<BTreeMap<String, String>, TestCaseError> {
    let keys = trader_keys(w);
    let accounts = keys.map(|k| w.read::<PerpAccount>(k));
    let mut totals = BTreeMap::new();
    let mut counts = [0; 3];
    let mut fees = 0i128;
    let mut entries = 0i128;
    for i in 0..MARKETS {
        let m = w.market(i as u8);
        let book = w.book(i as u8);
        let mut base = 0i128;
        let mut longs = 0i128;
        for a in &accounts {
            let p = a.positions[i];
            base += i128::from(p.base);
            longs += i128::from(p.base.max(0));
            entries += i128::from(p.entry_quote);
        }
        prop_assert_eq!(base, 0, "market {}", i);
        prop_assert_eq!(i128::from(m.long_oi), longs);
        prop_assert_eq!(m.long_oi, m.short_oi);
        fees += i128::from(m.fees_accrued);
        totals.insert(format!("market{i}_long_oi"), longs.to_string());
        for bid in [true, false] {
            let n = book.count(bid);
            prop_assert!(n <= BOOK_DEPTH);
            let mut previous: Option<serein::Order> = None;
            let mut reserved = [0u128; 3];
            for j in 0..n {
                let o = book.order(bid, j);
                prop_assert!(o.base > 0);
                let owner = keys.iter().position(|k| k == &o.owner).ok_or_else(|| {
                    TestCaseError::fail(format!("unknown order owner {}", o.owner))
                })?;
                reserved[owner] += u128::from(o.base);
                counts[owner] += 1u16;
                if let Some(p) = previous {
                    let sorted = if p.price == o.price {
                        p.ts <= o.ts && p.id < o.id
                    } else if bid {
                        p.price > o.price
                    } else {
                        p.price < o.price
                    };
                    prop_assert!(sorted, "market {i}, bid={bid}, depth {j}");
                }
                previous = Some(o);
            }
            for (j, a) in accounts.iter().enumerate() {
                let p = a.positions[i];
                prop_assert_eq!(
                    reserved[j],
                    u128::from(if bid { p.open_bids } else { p.open_asks })
                );
            }
        }
    }
    let risk = w.risk();
    let mut collateral = 0i128;
    let mut funding = 0i128;
    let mut positive_equity = 0;
    let mut solvent_accounts = true;
    for (j, a) in accounts.iter().enumerate() {
        prop_assert_eq!(a.open_orders, counts[j]);
        collateral += i128::from(a.collateral);
        funding += i128::from(a.funding_paid);
        let equity = engine::equity(a, &risk);
        positive_equity += equity.max(0);
        solvent_accounts &= equity >= 0;
    }
    let pool: Pool = w.read(key("pool"));
    let insurance = i128::from(pool.insurance_fund);
    let cash = i128::from(w.balance(key("clearing_vault")));
    prop_assert_eq!(
        cash,
        collateral - entries + funding + fees + insurance - flip_dust
    );
    let liabilities = positive_equity + fees + insurance;
    prop_assert!(
        !solvent_accounts || cash >= liabilities,
        "positive claims {liabilities} exceed vault {cash} with every account nonnegative"
    );
    for (name, total) in [
        ("clearing_vault", cash),
        ("collateral", collateral),
        ("entry_quote", entries),
        ("funding_paid", funding),
        ("fees_accrued", fees),
        ("insurance_fund", insurance),
        ("positive_equity", positive_equity),
        ("flip_dust", flip_dust),
    ] {
        totals.insert(name.to_owned(), total.to_string());
    }
    Ok(totals)
}

fn simulation_world() -> World {
    let mut w = World::setup();
    w.ok(Who::Other, ix::OpenAccount {});
    for who in [Who::Trader, Who::Other] {
        w.ok(who, ix::Faucet { amount: 3000 * ONE });
        w.ok(who, ix::PerpDeposit { amount: 500 * ONE });
    }
    for (m, mid, size) in [(0, 100.0, 10.0), (1, 60_000.0, 0.03), (2, 2000.0, 1.0)] {
        let tick = w.market(m).tick as f64 / ONE as f64;
        w.quotes(m, &[(Buy, mid - tick, size), (Sell, mid + tick, size)]);
        // Start with inventory on both sides, so funding and margin operations
        // exercise live positions even in short sequences with few fills.
        let who = if m == 1 { Who::Other } else { Who::Trader };
        w.order(who, m, Buy, mid + tick, size / 2.0, Ioc, false)
            .unwrap();
    }
    w
}

fn config() -> ProptestConfig {
    let mut cfg = ProptestConfig::default();
    if std::env::var_os("PROPTEST_CASES").is_none() {
        cfg.cases = 24;
    }
    if cfg.rng_seed == RngSeed::Random {
        cfg.rng_seed = RngSeed::Fixed(20261208);
    }
    cfg.failure_persistence = Some(Box::new(FileFailurePersistence::Direct(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../tests/proptest-regressions/simulation.txt"
    ))));
    cfg
}

proptest! {
    #![proptest_config(config())]
    #[test]
    fn stateful_simulation(ops in operations()) {
        let mut w = simulation_world();
        let mut dust = 0;
        check(&w, dust)?;
        for (i, op) in ops.iter().enumerate() {
            let delta = backstop_dust(&w, op);
            match op.apply(&mut w) {
                Ok(()) => {
                    dust += delta;
                    check(&w, dust).map_err(|e| TestCaseError::fail(format!("{e}\noperations: {:?}", &ops[..=i])))?;
                }
                Err(e) => prop_assert!(e.contains("Custom("), "unexpected VM failure {e}, history {:?}", &ops[..=i]),
            }
        }
    }
}

/// Writes `protocol/target/litesvm-state.json` for the TypeScript invariant checker
/// (`protocol/scripts/invariants.ts --state`). Format:
///
/// ```json
/// { "accounts": { "<base58>": { "owner": "<base58>", "lamports": 1, "data": "<base64>" } },
///   "expected": { "<total>": "<decimal string>" } }
/// ```
///
/// `accounts` holds every Serein-owned account the scenario touched and the clearing, LP and
/// treasury token vaults. `expected` holds the totals `check` computed here, so the checker is
/// compared against this Rust implementation rather than against itself. The scenario ends with
/// positions in two markets, resting orders, a backstopped bad debt and a nonzero insurance fund.
#[test]
fn state_dump_for_the_typescript_checker() {
    let mut w = World::setup();
    w.ok(Who::Other, ix::OpenAccount {});
    w.ok(Who::Other, ix::Faucet { amount: 3000 * ONE });
    w.ok(Who::Other, ix::PerpDeposit { amount: 2000 * ONE });
    // A leveraged long that the price gaps through, as in the backstop scenario.
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, Buy, 100.2, 70.0, Ioc, false)
        .unwrap();
    w.ok(Who::Other, ix::CollectFees {});
    w.quotes(SOL, &[]);
    w.set_price(0, usd(85.0));
    let at = At {
        signer: w.pk(Who::Keeper),
        owner: w.pk(Who::Trader),
        market: SOL,
        perp: Some(perp_key(w.pk(Who::Trader))),
    };
    w.exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()])
        .unwrap();
    w.exec(Who::Keeper, at, ix::BackstopLiquidate {}, &[])
        .unwrap();
    // Positions in BTC and ETH for the second trader, with the liquidity account opposite,
    // and resting orders from both.
    w.quotes(1, &[(Buy, 59_990.0, 0.05), (Sell, 60_010.0, 0.05)]);
    w.quotes(2, &[(Buy, 1_999.0, 1.0), (Sell, 2_001.0, 1.0)]);
    w.order(Who::Other, 1, Sell, 59_990.0, 0.01, Ioc, false)
        .unwrap();
    w.order(Who::Other, 2, Buy, 2_001.0, 0.4, Ioc, false)
        .unwrap();
    w.order(Who::Other, 2, Buy, 1_990.0, 0.2, Gtc, false)
        .unwrap();
    w.order(Who::Other, 1, Sell, 60_100.0, 0.005, Gtc, false)
        .unwrap();
    w.ok(Who::Other, ix::CollectFees {});

    let pool: Pool = w.read(key("pool"));
    assert!(pool.bad_debt_total > 0 && pool.insurance_fund > 0);
    let expected = check(&w, 0).unwrap();

    let other = w.pk(Who::Other);
    let trader = w.pk(Who::Trader);
    let mut keys = vec![
        key("config"),
        key("pool"),
        key("strategy"),
        liq_key(),
        perp_key(trader),
        perp_key(other),
        pda(&[b"user", trader.as_ref()]),
        pda(&[b"user", other.as_ref()]),
        key("clearing_vault"),
        key("lp_vault"),
        key("treasury_vault"),
    ];
    for i in 0..MARKETS as u8 {
        keys.push(market_key(i));
        keys.push(book_key(i));
    }
    use base64::Engine as _;
    let accounts: serde_json::Map<String, serde_json::Value> = keys
        .iter()
        .filter_map(|k| w.vm.get_account(k).map(|a| (k, a)))
        .map(|(k, a)| {
            (
                k.to_string(),
                serde_json::json!({
                    "owner": a.owner.to_string(),
                    "lamports": a.lamports,
                    "data": base64::engine::general_purpose::STANDARD.encode(&a.data),
                }),
            )
        })
        .collect();
    assert_eq!(accounts.len(), keys.len(), "every dumped account exists");
    let out = serde_json::json!({ "accounts": accounts, "expected": expected });
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/litesvm-state.json");
    std::fs::write(&path, serde_json::to_string_pretty(&out).unwrap() + "\n").unwrap();
}
