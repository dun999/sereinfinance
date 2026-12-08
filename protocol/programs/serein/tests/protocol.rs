//! LiteSVM tests against the built program and shipped IDL.
include!("common/world.rs");

#[test]
fn sleeves_split_collateral_and_size_margin_at_the_blended_floor() {
    let mut w = World::setup();
    let bal = |w: &World, i: u8| w.balance(pda(&[b"sleeve_vault", &[i]]));
    assert_eq!(
        (bal(&w, 0), bal(&w, 1), bal(&w, 2)),
        (10_000 * ONE, 4_000 * ONE, 6_000 * ONE)
    );
    let s: Strategy = w.read(key("strategy"));
    assert_eq!(s.blended_floor_ppm(), 28_600);
    w.fail(
        Who::Trader,
        ix::DrawCredit {
            amount: DRAW + 20_000,
            horizon_months: 24,
        },
        "Budget",
    );
    w.draw(DRAW);
    assert_eq!(w.user(Who::Trader).debt().unwrap(), DEBT);
    assert_eq!(w.perp(Who::Trader).collateral, DRAW as i64);
    assert_eq!(w.balance(key("clearing_vault")), 20_000 * ONE + DRAW);
    w.fail(Who::Trader, ix::Withdraw {}, "Locked");
    w.fail(Who::Trader, ix::PerpWithdraw { amount: ONE }, "Locked");
    // Different sleeve APYs accrue independently; the reserve caps each sleeve.
    w.ok(
        Who::Admin,
        ix::FundYieldReserve {
            sleeve: 1,
            amount: 100 * ONE,
        },
    );
    w.ok(
        Who::Keeper,
        ix::SetSleeveApys {
            apys: [0, 100_000, 0],
        },
    );
    w.warp(365 * 86_400);
    w.ok(Who::Trader, ix::Accrue {});
    let s: Strategy = w.read(key("strategy"));
    assert_eq!(s.sleeves[0].value_wad, 10_000 * ONE as u128 * math::WAD);
    assert_eq!(s.sleeves[1].value_wad, 4_100 * ONE as u128 * math::WAD); // capped at 100 of reserve
    assert_eq!(s.sleeves[2].value_wad, 6_000 * ONE as u128 * math::WAD);
}

#[test]
fn payback_window_can_extend_while_debt_is_open() {
    let mut w = World::setup();
    let draw = |horizon_months| ix::DrawCredit {
        amount: ONE,
        horizon_months,
    };
    for months in [0, 37] {
        w.fail(Who::Trader, draw(months), "Policy");
    }
    w.ok(Who::Trader, draw(7));
    assert_eq!(w.user(Who::Trader).horizon_months, 7);
    w.fail(Who::Trader, draw(5), "Policy");
    w.ok(Who::Trader, draw(30));
    let u = w.user(Who::Trader);
    assert_eq!((u.horizon_months, u.policy), (30, 2));
    assert_eq!(u.debt().unwrap(), 2_100_000);
}

#[test]
fn pyth_accounts_are_verified_and_stale_prices_block_new_risk() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    let good = w.market(SOL).oracle_price;
    assert_eq!(good, usd(100.0));
    let t = w.now() + 30;
    w.warp(30);
    // Wrong owner, partial verification and a wide confidence band are ignored.
    w.write_pyth(0, usd(50.0), 0, t, true, Pubkey::new_unique());
    w.ok(Who::Keeper, ix::RefreshMarkets {});
    w.write_pyth(0, usd(50.0), 0, t, false, PYTH_RECEIVER);
    w.ok(Who::Keeper, ix::RefreshMarkets {});
    w.write_pyth(0, usd(50.0), usd(5.0), t, true, PYTH_RECEIVER);
    w.ok(Who::Keeper, ix::RefreshMarkets {});
    assert_eq!(w.market(SOL).oracle_price, good);
    // A refresh cannot be pointed at a different account.
    let mut i = w.instruction(w.at(Who::Keeper), ix::RefreshMarkets {}, &[]);
    i.accounts[4].pubkey = Pubkey::new_unique();
    assert!(w.send(Who::Keeper, vec![i]).unwrap_err().contains("Oracle"));
    w.warp(121);
    let e = w
        .order(Who::Trader, SOL, Buy, 100.2, 1.0, Ioc, false)
        .unwrap_err();
    assert!(e.contains("Stale"), "{e}");
    w.tick(1);
    w.order(Who::Trader, SOL, Buy, 100.2, 1.0, Ioc, false)
        .unwrap();
    assert_eq!(w.perp(Who::Trader).positions[0].base, ONE as i64);
}

#[test]
fn market_oracle_moves_only_to_a_verified_account_for_the_same_feed() {
    fn set(w: &mut World, who: Who, oracle: Pubkey) -> Result<(), String> {
        let mut i = w.instruction(w.at(who), ix::SetMarketOracle { index: SOL }, &[]);
        i.accounts[3].pubkey = oracle;
        w.send(who, vec![i])
    }
    let mut w = World::setup();
    let alt = Pubkey::new_unique();
    let t = w.now();
    let feed = w.feeds[0];
    let put = |w: &mut World, feed: [u8; 32], owner: Pubkey| {
        let data = pyth_data(feed, usd(123.0), usd(0.05), t, true);
        w.vm.set_account(
            alt,
            Account {
                lamports: 10_000_000,
                data,
                owner,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    };
    // Another feed id, or an owner that is not a Pyth receiver, is refused.
    put(&mut w, [7u8; 32], PYTH_RECEIVER_PRO);
    assert!(set(&mut w, Who::Admin, alt).unwrap_err().contains("Oracle"));
    put(&mut w, feed, Pubkey::new_unique());
    assert!(set(&mut w, Who::Admin, alt).unwrap_err().contains("Oracle"));
    // Only the admin can switch.
    put(&mut w, feed, PYTH_RECEIVER_PRO);
    assert!(set(&mut w, Who::Trader, alt).is_err());
    set(&mut w, Who::Admin, alt).unwrap();
    assert_eq!(w.market(SOL).pyth, alt);
    // Refresh now reads the new account, and only that one.
    w.pyth[0] = alt;
    w.warp(1);
    w.ok(Who::Keeper, ix::RefreshMarkets {});
    assert_eq!(w.market(SOL).oracle_price, usd(123.0));
}

#[test]
fn order_book_matching_fees_and_order_types() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.quotes(
        SOL,
        &[
            (Buy, 99.95, 2.0),
            (Buy, 99.90, 3.0),
            (Sell, 100.05, 2.0),
            (Sell, 100.10, 3.0),
        ],
    );
    let m = w.market(SOL);
    assert_eq!((m.best_bid, m.best_ask), (usd(99.95), usd(100.05)));
    // Market buy 3 SOL: price priority across two levels.
    w.order(Who::Trader, SOL, Buy, 100.2, 3.0, Ioc, false)
        .unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!(p.positions[0].base, 3 * ONE as i64);
    assert_eq!(p.positions[0].entry_quote, usd(300.2) as i64);
    assert_eq!(p.fees_paid, 90_045 + 45_045);
    assert_eq!(w.liq().fees_paid, 30_015 + 15_015);
    assert_eq!(w.market(SOL).fees_accrued, 135_090 + 45_030);
    assert_eq!(w.liq().positions[0].base, -3 * ONE as i64);
    let b = w.book(SOL);
    assert_eq!((b.ask_count, b.asks[0].base, b.fill_count), (1, 2 * ONE, 2));
    // IOC: fill what crosses, cancel the rest.
    w.order(Who::Trader, SOL, Buy, 100.10, 5.0, Ioc, false)
        .unwrap();
    assert_eq!(w.perp(Who::Trader).positions[0].base, 5 * ONE as i64);
    assert_eq!(w.book(SOL).ask_count, 0);
    // Post-only that would cross is rejected.
    let e = w
        .order(Who::Trader, SOL, Sell, 99.90, 1.0, Alo, false)
        .unwrap_err();
    assert!(e.contains("WouldCross"), "{e}");
    // GTC rests behind better prices and reserves margin.
    w.order(Who::Trader, SOL, Buy, 99.0, 1.0, Gtc, false)
        .unwrap();
    let b = w.book(SOL);
    assert_eq!(
        (b.bid_count, b.bids[2].price, b.bids[2].owner),
        (3, usd(99.0), perp_key(w.pk(Who::Trader)))
    );
    let p = w.perp(Who::Trader);
    assert_eq!((p.open_orders, p.positions[0].open_bids), (1, ONE));
    let id = b.bids[2].id;
    let mut at = w.at(Who::Trader);
    at.market = SOL;
    w.exec(
        Who::Trader,
        at,
        ix::CancelOrder {
            market: SOL,
            order_id: id,
        },
        &[],
    )
    .unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!(
        (
            p.open_orders,
            p.positions[0].open_bids,
            w.book(SOL).bid_count
        ),
        (0, 0, 2)
    );
    // Self-trade prevention expires the resting order instead of filling.
    w.order(Who::Trader, SOL, Sell, 101.0, 1.0, Gtc, true)
        .unwrap();
    w.order(Who::Trader, SOL, Buy, 101.0, 1.0, Ioc, false)
        .unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!(
        (p.positions[0].base, p.open_orders, w.book(SOL).ask_count),
        (5 * ONE as i64, 0, 0)
    );
    // Reduce-only clamps to the position, then refuses once flat.
    w.order(Who::Trader, SOL, Sell, 99.0, 10.0, Ioc, true)
        .unwrap();
    assert_eq!(w.perp(Who::Trader).positions[0].base, 0);
    assert_eq!(w.liq().positions[0].base, 0);
    let e = w
        .order(Who::Trader, SOL, Sell, 99.0, 1.0, Ioc, true)
        .unwrap_err();
    assert!(e.contains("ReduceOnly"), "{e}");
    for (price, size, code) in [
        (100.0005, 1.0, "Tick"),
        (100.0, 1.005, "Tick"),
        (100.0, 0.05, "MinNotional"),
    ] {
        let e = w
            .order(Who::Trader, SOL, Buy, price, size, Gtc, false)
            .unwrap_err();
        assert!(e.contains(code), "{code}: {e}");
    }
    let m = w.market(SOL);
    assert_eq!((m.long_oi, m.short_oi), (0, 0));
    // Fees: 80% to LPs, 20% to the insurance fund.
    let fees = m.fees_accrued;
    let lp = w.balance(key("lp_vault"));
    w.ok(Who::Other, ix::CollectFees {});
    assert_eq!(w.balance(key("lp_vault")) - lp, fees * 8 / 10);
    let pool: Pool = w.read(key("pool"));
    assert_eq!(pool.insurance_fund, fees - fees * 8 / 10);
    assert_eq!(w.market(SOL).fees_accrued, 0);
}

#[test]
fn initial_margin_leverage_and_withdrawal_rules() {
    let mut w = World::setup();
    w.draw(100 * ONE);
    w.sol_book(100.0);
    // 10x on 100 USDC: 11 SOL needs 110 of initial margin.
    let e = w
        .order(Who::Trader, SOL, Buy, 100.2, 11.0, Ioc, false)
        .unwrap_err();
    assert!(e.contains("Margin"), "{e}");
    w.order(Who::Trader, SOL, Buy, 100.2, 9.0, Ioc, false)
        .unwrap();
    let mut at = w.at(Who::Trader);
    at.market = SOL;
    let e = w
        .exec(
            Who::Trader,
            at,
            ix::SetLeverage {
                market: SOL,
                leverage: 5,
            },
            &[],
        )
        .unwrap_err();
    assert!(e.contains("Margin"), "{e}");
    w.exec(
        Who::Trader,
        at,
        ix::SetLeverage {
            market: SOL,
            leverage: 10,
        },
        &[],
    )
    .unwrap();
    // Own funds: deposit and withdraw, limited by the transfer margin rule.
    w.ok(
        Who::Other,
        ix::Faucet {
            amount: 1_000 * ONE,
        },
    );
    w.ok(Who::Other, ix::OpenAccount {});
    w.ok(Who::Other, ix::PerpDeposit { amount: 500 * ONE });
    w.ok(Who::Other, ix::PerpWithdraw { amount: 100 * ONE });
    let mut at = w.at(Who::Other);
    at.market = SOL;
    let args = OrderArgs {
        market: SOL,
        side: Sell,
        price: usd(99.8),
        base: usd(30.0),
        tif: Ioc,
        reduce_only: false,
        client_id: 1,
    };
    w.exec(Who::Other, at, ix::PlaceOrder { args }, &[liq_key()])
        .unwrap();
    assert_eq!(w.perp(Who::Other).positions[0].base, -30 * ONE as i64);
    // 30 SOL ≈ 3,000 of notional keeps max(300 IM, 300) of 400.
    w.fail(Who::Other, ix::PerpWithdraw { amount: 150 * ONE }, "Margin");
    w.ok(Who::Other, ix::PerpWithdraw { amount: 50 * ONE });
}

#[test]
fn mark_price_follows_the_book_within_the_oracle_band_and_funding_is_zero_sum() {
    let mut w = World::setup();
    let mut ex = ExchangeParams::defaults();
    ex.taker_fee_ppm = 0;
    w.fail(Who::Trader, ix::SetExchangeParams { ex }, "Unauthorized");
    w.draw(DRAW);
    w.sol_book(100.0);
    w.tick(5);
    assert_eq!(w.market(SOL).mark_price, usd(100.0));
    w.order(Who::Trader, SOL, Buy, 100.2, 5.0, Ioc, false)
        .unwrap();
    // The book trades 0.5% over the oracle: mark moves toward it.
    w.quotes(SOL, &[(Buy, 100.45, 20.0), (Sell, 100.55, 20.0)]);
    for _ in 0..10 {
        w.tick(10);
    }
    let m = w.market(SOL);
    assert!(
        m.mark_price > usd(100.3) && m.mark_price <= usd(100.55),
        "{}",
        m.mark_price
    );
    // A book far from the oracle is clamped to the 2% band.
    w.quotes(SOL, &[(Buy, 110.0, 20.0), (Sell, 110.2, 20.0)]);
    for _ in 0..30 {
        w.tick(10);
    }
    assert_eq!(w.market(SOL).mark_price, usd(102.0));
    // Funding: bids above the oracle give a positive premium, so longs pay shorts.
    let due = w.market(SOL).next_funding_ts - w.now();
    assert!(due > 0);
    w.ok(Who::Other, ix::SettleFunding {});
    assert_eq!(w.market(SOL).cum_funding, 0, "not due yet");
    w.warp(due);
    w.publish();
    let before = w.market(SOL);
    let avg = before.premium_sum as i128 / before.premium_samples as i128;
    let hourly = math::hourly_funding_ppb(avg, 100_000, 500_000, 5_000_000);
    assert!(hourly > 12_500);
    w.ok(Who::Other, ix::SettleFunding {});
    let after = w.market(SOL);
    assert_eq!(after.last_funding_rate_ppb as i128, hourly);
    let paid = hourly * after.oracle_price as i128;
    assert_eq!(after.cum_funding - before.cum_funding, paid);
    let r = w.risk();
    let (t, l) = (w.perp(Who::Trader), w.liq());
    let owed_t = engine::pending_funding(&t.positions[0], r.cum[0]);
    let owed_l = engine::pending_funding(&l.positions[0], r.cum[0]);
    assert!(owed_t > 0 && owed_t + owed_l == 0, "{owed_t} {owed_l}");
    // The next touch settles it into collateral.
    let c = t.collateral;
    w.order(Who::Trader, SOL, Sell, 100.0, 5.0, Ioc, true)
        .unwrap();
    assert_eq!(w.perp(Who::Trader).funding_paid, owed_t as i64);
    assert!(w.perp(Who::Trader).collateral < c + 5 * 15 * ONE as i64);
}

#[test]
fn liquidation_sells_into_the_book_below_maintenance_margin() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, Buy, 100.2, 70.0, Ioc, false)
        .unwrap();
    let at = At {
        signer: w.pk(Who::Keeper),
        owner: w.pk(Who::Trader),
        market: SOL,
        perp: Some(perp_key(w.pk(Who::Trader))),
    };
    let e = w
        .exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()])
        .unwrap_err();
    assert!(e.contains("Healthy"), "{e}");
    // Post while solvent. Liquidation must release this order after the price gap.
    w.order(Who::Trader, SOL, Sell, 105.0, 1.0, Gtc, true)
        .unwrap();
    w.set_price(0, usd(90.0));
    w.sol_book(90.0);
    w.tick(1);
    let r = w.risk();
    let p = w.perp(Who::Trader);
    assert!(engine::equity(&p, &r) < engine::maintenance_margin(&p, &r));
    assert_eq!(p.open_orders, 1);
    w.exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()])
        .unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!((p.positions[0].base, p.open_orders), (0, 0));
    assert!(p.collateral > 0, "keeps what is left: {}", p.collateral);
    let e = w
        .exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()])
        .unwrap_err();
    assert!(e.contains("Healthy"), "{e}");
}

#[test]
fn backstop_moves_positions_to_the_liquidity_account_and_insurance_covers_bad_debt() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, Buy, 100.2, 70.0, Ioc, false)
        .unwrap();
    w.ok(Who::Other, ix::CollectFees {});
    let insurance = w.read::<Pool>(key("pool")).insurance_fund;
    assert!(insurance > 0);
    // Price gaps through the liquidation price; the book has no bids.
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
    assert_eq!(w.perp(Who::Trader).positions[0].base, 70 * ONE as i64);
    let r = w.risk();
    let equity = engine::equity(&w.perp(Who::Trader), &r);
    assert!(equity < 0);
    let liq_before = w.liq().collateral;
    w.exec(Who::Keeper, at, ix::BackstopLiquidate {}, &[])
        .unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!((p.positions[0].base, p.collateral), (0, 0));
    assert_eq!(w.liq().positions[0].base, 0); // its short and the trader's long net out
    let pool: Pool = w.read(key("pool"));
    let deficit = (-equity) as u64;
    assert_eq!(pool.bad_debt_total, deficit);
    assert_eq!(pool.insurance_fund, insurance.saturating_sub(deficit));
    let m = w.market(SOL);
    assert_eq!((m.long_oi, m.short_oi), (0, 0));
    // The liquidity account realized its short at mark and paid the uncovered deficit.
    assert!(w.liq().collateral > liq_before);
    // Margin advanced by LPs is still owed and is repaid from yield.
    w.ok(Who::Trader, ix::Settle {});
    assert_eq!(w.user(Who::Trader).debt().unwrap(), DEBT);
}

#[test]
fn take_profit_and_stop_loss_trigger_on_mark() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, Buy, 100.2, 5.0, Ioc, false)
        .unwrap();
    let mut at = w.at(Who::Trader);
    at.market = SOL;
    let trig = |kind: TriggerKind, price: f64| ix::PlaceTrigger {
        market: SOL,
        side: Sell,
        kind,
        trigger_price: usd(price),
        size: 0,
        limit_price: 0,
    };
    let e = w
        .exec(Who::Trader, at, trig(TriggerKind::TakeProfit, 99.0), &[])
        .unwrap_err();
    assert!(e.contains("TriggerImmediate"), "{e}");
    w.exec(Who::Trader, at, trig(TriggerKind::TakeProfit, 105.0), &[])
        .unwrap();
    w.exec(Who::Trader, at, trig(TriggerKind::StopLoss, 95.0), &[])
        .unwrap();
    let keeper = At {
        signer: w.pk(Who::Keeper),
        owner: w.pk(Who::Trader),
        market: SOL,
        perp: Some(perp_key(w.pk(Who::Trader))),
    };
    let e = w
        .exec(
            Who::Keeper,
            keeper,
            ix::ExecuteTrigger {
                market: SOL,
                slot: 0,
            },
            &[liq_key()],
        )
        .unwrap_err();
    assert!(e.contains("NotTriggered"), "{e}");
    // Mark follows the oracle through the book's EMAs, so it takes a little time to cross.
    w.set_price(0, usd(106.0));
    w.sol_book(106.0);
    w.tick(1);
    assert!(w.market(SOL).mark_price < usd(105.0));
    let e = w
        .exec(
            Who::Keeper,
            keeper,
            ix::ExecuteTrigger {
                market: SOL,
                slot: 0,
            },
            &[liq_key()],
        )
        .unwrap_err();
    assert!(e.contains("NotTriggered"), "{e}");
    for _ in 0..12 {
        w.tick(10);
    }
    w.exec(
        Who::Keeper,
        keeper,
        ix::ExecuteTrigger {
            market: SOL,
            slot: 0,
        },
        &[liq_key()],
    )
    .unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!(p.positions[0].base, 0);
    assert!(p.realized_pnl > 25 * ONE as i64);
    assert!(!p.triggers[0].active && p.triggers[1].active);
    let e = w
        .exec(
            Who::Keeper,
            keeper,
            ix::ExecuteTrigger {
                market: SOL,
                slot: 1,
            },
            &[liq_key()],
        )
        .unwrap_err();
    assert!(e.contains("NotTriggered"), "{e}");
    // The stop fires later with no position left: it is simply removed.
    w.set_price(0, usd(94.0));
    w.sol_book(94.0);
    for _ in 0..12 {
        w.tick(10);
    }
    w.exec(
        Who::Keeper,
        keeper,
        ix::ExecuteTrigger {
            market: SOL,
            slot: 1,
        },
        &[liq_key()],
    )
    .unwrap();
    assert!(!w.perp(Who::Trader).triggers[1].active);
}

#[test]
fn full_loss_is_repaid_from_yield_across_sleeves() {
    let mut w = World::setup();
    for (sleeve, amount) in [(0u8, 10_000), (1, 4_000), (2, 6_000)] {
        w.ok(
            Who::Admin,
            ix::FundYieldReserve {
                sleeve,
                amount: amount * ONE,
            },
        );
    }
    let mut params = w.params();
    params.time_scale = 43_830;
    w.ok(Who::Admin, ix::SetParams { params });
    w.ok(Who::Keeper, ix::SetSleeveApys { apys: [40_500; 3] });
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, Buy, 100.2, 70.0, Ioc, false)
        .unwrap();
    w.quotes(SOL, &[]);
    w.set_price(0, usd(85.0));
    let at = At {
        signer: w.pk(Who::Keeper),
        owner: w.pk(Who::Trader),
        market: SOL,
        perp: Some(perp_key(w.pk(Who::Trader))),
    };
    w.exec(Who::Keeper, at, ix::BackstopLiquidate {}, &[])
        .unwrap();
    w.ok(Who::Trader, ix::Settle {});
    assert_eq!(w.user(Who::Trader).debt().unwrap(), DEBT);
    let start = w.balance(key("lp_vault"));
    let mut elapsed = 0;
    w.fail(Who::Trader, ix::SweepYield {}, "NothingToSweep");
    while w.user(Who::Trader).debt().unwrap() > 0 {
        let prev = w.user(Who::Trader).debt().unwrap();
        let (lp, treasury, vaults) = (
            w.balance(key("lp_vault")),
            w.balance(key("treasury_vault")),
            w.sleeves(),
        );
        w.warp(6);
        elapsed += 6;
        let at = At {
            signer: w.pk(Who::Keeper),
            owner: w.pk(Who::Trader),
            market: SOL,
            perp: None,
        };
        w.exec(Who::Keeper, at, ix::SweepYield {}, &[]).unwrap();
        let paid = prev - w.user(Who::Trader).debt().unwrap();
        assert_eq!(vaults - w.sleeves(), paid);
        assert_eq!(
            w.balance(key("lp_vault")) - lp + w.balance(key("treasury_vault")) - treasury,
            paid
        );
        let s: Strategy = w.read(key("strategy"));
        assert!(s.total_shares * s.index() <= u128::from(w.sleeves()) * math::WAD);
        assert!(elapsed < 780);
    }
    assert!(
        (750..=762).contains(&elapsed),
        "recovery took {elapsed} real seconds"
    );
    let pool: Pool = w.read(key("pool"));
    assert_eq!(pool.total_repaid, DEBT);
    assert_eq!(
        pool.credit_principal_outstanding + pool.premium_outstanding,
        0
    );
    assert_eq!(
        w.balance(key("lp_vault")) - start,
        DRAW + pool.total_premium_collected_lp
    );
    assert_eq!(
        w.balance(key("treasury_vault")),
        pool.total_premium_collected_protocol
    );
    w.ok(Who::Trader, ix::Withdraw {});
    println!(
        "Recovery took {elapsed} real seconds; withdrew {} base units",
        w.cash(Who::Trader)
    );
    assert!((20_000 * ONE..20_007 * ONE).contains(&w.cash(Who::Trader)));
    assert_eq!(w.user(Who::Trader).shares, 0);
}

#[test]
fn profit_settles_debt_first_and_lp_nav_includes_the_liquidity_account() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, Buy, 100.2, 50.0, Ioc, false)
        .unwrap();
    w.set_price(0, usd(110.0));
    w.sol_book(110.0);
    w.order(Who::Trader, SOL, Sell, 109.0, 50.0, Ioc, true)
        .unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!(p.positions[0].base, 0);
    let collateral = p.collateral as u64;
    assert!(collateral > DEBT);
    w.fail(Who::Trader, ix::Withdraw {}, "Locked");
    w.ok(Who::Trader, ix::Settle {});
    assert_eq!(w.user(Who::Trader).debt().unwrap(), 0);
    assert_eq!(w.cash(Who::Trader), collateral - DEBT);
    w.ok(Who::Trader, ix::Withdraw {});
    // NAV = LP cash + advanced margin + liquidity account equity at mark.
    let r = w.risk();
    let liq_equity = engine::equity(&w.liq(), &r) as u128;
    let pool: Pool = w.read(key("pool"));
    let nav = u128::from(w.balance(key("lp_vault")))
        + u128::from(pool.credit_principal_outstanding)
        + liq_equity;
    let supply = 50_000 * ONE as u128;
    w.ok(
        Who::Admin,
        ix::LpDeposit {
            amount: 1_000 * ONE,
        },
    );
    let minted = w.balance(ata(&w.pk(Who::Admin), &key("lp_mint"))) as u128 - supply;
    assert_eq!(minted, 1_000 * ONE as u128 * supply / nav);
    // The liquidity account lost the trader's profit; LPs see it in NAV.
    assert!(nav < 50_000 * ONE as u128 + DEBT as u128);
}

#[cfg(feature = "phoenix")]
#[path = "phoenix/proof.rs"]
mod phoenix_proof;

// Set up a balance-sheet snapshot directly in LiteSVM without constructing a loss through trading.
fn write_snapshot<T: anchor_lang::AccountSerialize>(w: &mut World, key: Pubkey, value: &T) {
    let mut stored = w.vm.get_account(&key).unwrap();
    value
        .try_serialize(&mut stored.data.as_mut_slice())
        .unwrap();
    w.vm.set_account(key, stored).unwrap();
}

#[test]
fn unhealthy_maker_expires_and_next_healthy_maker_fills() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.order(Who::Trader, SOL, Sell, 101.0, 1.0, Gtc, false)
        .unwrap();
    w.quotes(SOL, &[(Sell, 102.0, 1.0)]);
    // Unsettled losses on a different market push this maker below maintenance.
    let maker_key = perp_key(w.pk(Who::Trader));
    let mut maker = w.perp(Who::Trader);
    maker.positions[1].base = ONE as i64;
    maker.positions[1].entry_quote = (61_000 * ONE) as i64;
    write_snapshot(&mut w, maker_key, &maker);
    w.ok(Who::Other, ix::OpenAccount {});
    let mut taker = w.perp(Who::Other);
    taker.collateral = (200 * ONE) as i64;
    let taker_key = perp_key(w.pk(Who::Other));
    write_snapshot(&mut w, taker_key, &taker);
    let args = OrderArgs {
        market: SOL,
        side: Buy,
        price: 102 * ONE,
        base: ONE,
        tif: Ioc,
        reduce_only: false,
        client_id: 0,
    };
    w.exec(
        Who::Other,
        w.at(Who::Other),
        ix::PlaceOrder { args },
        &[maker_key, liq_key()],
    )
    .unwrap();
    let after = w.perp(Who::Trader);
    assert_eq!(
        (
            after.open_orders,
            after.positions[0].open_asks,
            after.positions[0].base
        ),
        (0, 0, 0)
    );
    assert_eq!(
        (after.collateral, after.fees_paid, after.volume),
        (maker.collateral, maker.fees_paid, maker.volume)
    );
    let book = w.book(SOL);
    assert_eq!((book.ask_count, book.fill_count), (0, 1));
    assert_eq!(
        (book.fills[0].maker, book.fills[0].price),
        (liq_key(), 102 * ONE)
    );
}

#[test]
fn flat_settlement_preserves_total_clearing_claims() {
    let mut w = World::setup();
    let mut trader = w.perp(Who::Trader);
    let mut lp = w.liq();
    let mut pool: Pool = w.read(key("pool"));
    let vault = w.balance(key("clearing_vault"));
    trader.collateral = -100;
    pool.insurance_fund = 30;
    lp.collateral = i64::try_from(vault).unwrap() + 70;
    let trader_key = perp_key(w.pk(Who::Trader));
    write_snapshot(&mut w, trader_key, &trader);
    write_snapshot(&mut w, liq_key(), &lp);
    write_snapshot(&mut w, key("pool"), &pool);
    w.ok(Who::Trader, ix::Settle {});
    let settled: Pool = w.read(key("pool"));
    assert_eq!(
        (
            w.perp(Who::Trader).collateral,
            settled.insurance_fund,
            settled.bad_debt_total
        ),
        (0, 0, 100)
    );
    assert_eq!(w.liq().collateral, lp.collateral - 70);
    assert_eq!(w.balance(key("clearing_vault")), vault);
    assert_eq!(
        i128::from(w.liq().collateral) + i128::from(settled.insurance_fund),
        i128::from(vault)
    );
}

#[test]
#[ignore = "known issue: initialized LP account must recognize the rotated keeper"]
fn rotated_keeper_can_manage_existing_lp_orders() {
    let mut w = World::setup();
    let new_keeper = w.pk(Who::Other);
    let params = Params {
        keeper: new_keeper,
        ..w.params()
    };
    w.ok(Who::Admin, ix::SetParams { params });
    let at = At {
        signer: new_keeper,
        owner: key("authority"),
        market: SOL,
        perp: Some(liq_key()),
    };
    w.exec(Who::Other, at, ix::CancelAll { market: SOL }, &[])
        .unwrap();
}

#[test]
#[ignore = "known issue: an empty book must preserve unexecuted protection"]
fn unfilled_stop_preserves_protection() {
    let mut w = World::setup();
    let owner = w.pk(Who::Trader);
    let mut account = w.perp(Who::Trader);
    account.positions[0].base = ONE as i64;
    account.positions[0].entry_quote = (100 * ONE) as i64;
    account.triggers[0] = serein::Trigger {
        active: true,
        market: SOL,
        kind: TriggerKind::StopLoss,
        side: Sell,
        trigger_price: 101 * ONE,
        limit_price: 0,
        size: ONE,
    };
    write_snapshot(&mut w, perp_key(owner), &account);
    let _result = w.call(
        Who::Trader,
        ix::ExecuteTrigger {
            market: SOL,
            slot: 0,
        },
    );
    let after = w.perp(Who::Trader);
    assert_eq!(after.positions[0].base, ONE as i64);
    assert!(after.triggers[0].active);
}

#[test]
#[ignore = "known issue: only a successful partial fill advances cooldown"]
fn unfilled_partial_liquidation_preserves_cooldown() {
    let mut w = World::setup();
    let owner = w.pk(Who::Trader);
    let mut account = w.perp(Who::Trader);
    account.positions[0].base = (2_000 * ONE) as i64;
    account.positions[0].entry_quote = (200_000 * ONE) as i64;
    write_snapshot(&mut w, perp_key(owner), &account);
    let _result = w.call(Who::Trader, ix::Liquidate { market: SOL });
    let after = w.perp(Who::Trader);
    assert_eq!(after.positions[0].base, account.positions[0].base);
    assert_eq!(after.last_partial_liq, account.last_partial_liq);
}

#[test]
#[ignore = "known issue: batch margin checks require fresh portfolio marks"]
fn batch_margin_validation_requires_fresh_position_prices() {
    let mut w = World::setup();
    let mut btc = w.market(1);
    btc.oracle_ts -= 1_000;
    write_snapshot(&mut w, market_key(1), &btc);
    // Zero collateral and zero unrealized gains. Both entry points must report the stale mark.
    let owner = w.pk(Who::Trader);
    let mut account = w.perp(Who::Trader);
    account.positions[1].base = ONE as i64;
    account.positions[1].entry_quote = btc.mark_price as i64;
    write_snapshot(&mut w, perp_key(owner), &account);
    w.fail(
        Who::Trader,
        ix::ReplaceQuotes {
            market: SOL,
            quotes: vec![Quote {
                side: Buy,
                price: 99 * ONE,
                base: ONE,
            }],
        },
        "Stale",
    );
}

#[test]
fn resting_margin_includes_price_distance_fees_and_other_books() {
    let mut w = World::setup();
    w.draw(20 * ONE);
    // At the $100 mark, a $110 bid needs $10 base IM, $10 of execution loss and $0.0165 fee.
    let error = w
        .order(Who::Trader, SOL, Buy, 110.0, 1.0, Gtc, false)
        .unwrap_err();
    assert!(error.contains("Margin"), "{error}");
    w.order(Who::Trader, SOL, Buy, 109.90, 1.0, Gtc, false)
        .unwrap();
    // Even a $60 BTC quote exceeds the remaining collateral after the SOL reservation.
    let error = w
        .order(Who::Trader, 1, Buy, 60_000.0, 0.001, Gtc, false)
        .unwrap_err();
    assert!(error.contains("Margin"), "{error}");
    w.ok(Who::Trader, ix::CancelAll { market: SOL });
    w.order(Who::Trader, 1, Buy, 60_000.0, 0.001, Gtc, false)
        .unwrap();
}

#[test]
fn open_interest_postcondition_rolls_back_order_changes() {
    let mut w = World::setup();
    w.draw(DRAW);
    let mut market = w.market(SOL);
    market.long_oi = 1;
    write_snapshot(&mut w, market_key(SOL), &market);

    let error = w
        .order(Who::Trader, SOL, Buy, 99.0, 1.0, Gtc, false)
        .unwrap_err();
    assert!(error.contains("Invariant"), "{error}");
    assert_eq!(w.book(SOL).bid_count, 0);
    assert_eq!(w.perp(Who::Trader).open_orders, 0);
}
