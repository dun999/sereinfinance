//! LiteSVM tests against the built program, with instructions assembled from the shipped IDL.
use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{
        bpf_loader_upgradeable,
        instruction::{AccountMeta, Instruction},
        program_pack::Pack,
        system_program,
    },
    AccountDeserialize, InstructionData,
};
use anchor_spl::{
    associated_token::{
        get_associated_token_address as ata,
        spl_associated_token_account::instruction::create_associated_token_account,
    },
    token::{self, spl_token},
};
use litesvm::LiteSVM;
use serde_json::Value;
use serein::{
    engine, instruction as ix, math, oracle::PYTH_RECEIVER, ExchangeParams, Market, MarketArgs,
    OrderArgs, OrderBook, Params, PerpAccount, Pool, Quote, Strategy, UserAccount, BUY, SELL,
    TIF_ALO, TIF_GTC, TIF_IOC,
};
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

const ONE: u64 = 1_000_000;
const DRAW: u64 = 791_730_000;
const DEBT: u64 = 831_316_500;
const SOL: u8 = 0;
const START: i64 = 1_764_000_000;

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &serein::ID).0
}
fn key(name: &str) -> Pubkey {
    pda(&[name.as_bytes()])
}
fn market_key(i: u8) -> Pubkey {
    pda(&[b"market", &[i]])
}
fn book_key(i: u8) -> Pubkey {
    pda(&[b"book", &[i]])
}
fn perp_key(owner: Pubkey) -> Pubkey {
    pda(&[b"perp", owner.as_ref()])
}
fn liq_key() -> Pubkey {
    perp_key(key("authority"))
}
fn program_data() -> Pubkey {
    Pubkey::find_program_address(&[serein::ID.as_ref()], &bpf_loader_upgradeable::ID).0
}
/// USD to e6.
fn usd(x: f64) -> u64 {
    (x * 1e6).round() as u64
}

fn pyth_data(feed: [u8; 32], price_e6: u64, conf_e6: u64, ts: i64, full: bool) -> Vec<u8> {
    let mut d = vec![0u8; 134];
    d[..8].copy_from_slice(&[0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd]);
    let mut o = 41;
    if full {
        d[40] = 1;
    } else {
        d[41] = 5;
        o = 42;
    }
    d[o..o + 32].copy_from_slice(&feed);
    o += 32;
    d[o..o + 8].copy_from_slice(&((price_e6 as i64) * 100).to_le_bytes());
    d[o + 8..o + 16].copy_from_slice(&(conf_e6 * 100).to_le_bytes());
    d[o + 16..o + 20].copy_from_slice(&(-8i32).to_le_bytes());
    d[o + 20..o + 28].copy_from_slice(&ts.to_le_bytes());
    d
}

#[derive(Clone, Copy, PartialEq)]
enum Who {
    Admin,
    Trader,
    Keeper,
    Other,
}

/// Who signs, whose accounts, which market's book, and an optional PerpAccount override.
#[derive(Clone, Copy)]
struct At {
    signer: Pubkey,
    owner: Pubkey,
    market: u8,
    perp: Option<Pubkey>,
}

struct World {
    vm: LiteSVM,
    keys: [Keypair; 4],
    idl: Value,
    pyth: [Pubkey; 3],
    feeds: [[u8; 32]; 3],
    prices: [u64; 3],
}

impl World {
    fn pk(&self, who: Who) -> Pubkey {
        self.keys[who as usize].pubkey()
    }
    fn at(&self, who: Who) -> At {
        let k = self.pk(who);
        At { signer: k, owner: k, market: SOL, perp: None }
    }
    fn now(&self) -> i64 {
        self.vm.get_sysvar::<Clock>().unix_timestamp
    }
    fn instruction(&self, at: At, data: impl InstructionData, extra: &[Pubkey]) -> Instruction {
        let encoded = data.data();
        let d = self.idl["instructions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| {
                i["discriminator"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .zip(&encoded)
                    .all(|(a, b)| a.as_u64() == Some((*b).into()))
            })
            .unwrap();
        let o = at.owner;
        let mut accounts: Vec<AccountMeta> = d["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| {
                let name = a["name"].as_str().unwrap();
                let pubkey = match name {
                    "admin" | "actor" | "cranker" | "signer" => at.signer,
                    "owner" => o,
                    "program_data" => program_data(),
                    "token_program" => token::ID,
                    "system_program" => system_program::ID,
                    "usdc_mint" => key("usdc"),
                    "lp_mint" => key("lp_mint"),
                    "usdc_ata" => ata(&o, &key("usdc")),
                    "lp_ata" => ata(&o, &key("lp_mint")),
                    "user" => pda(&[b"user", o.as_ref()]),
                    "perp" => at.perp.unwrap_or(perp_key(o)),
                    "liquidity" => liq_key(),
                    "market" => market_key(at.market),
                    "book" => book_key(at.market),
                    n if n.starts_with("market") => market_key(n[6..].parse().unwrap()),
                    n if n.starts_with("book") => book_key(n[4..].parse().unwrap()),
                    n if n.starts_with("pyth") => self.pyth[n[4..].parse::<usize>().unwrap()],
                    n if n.starts_with("sleeve_vault") => {
                        pda(&[b"sleeve_vault", &[n[12..].parse().unwrap()]])
                    }
                    _ => key(name),
                };
                AccountMeta {
                    pubkey,
                    is_signer: a["signer"] == true,
                    is_writable: a["writable"] == true,
                }
            })
            .collect();
        accounts.extend(extra.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction { program_id: serein::ID, accounts, data: encoded }
    }
    fn send(&mut self, who: Who, ixs: Vec<Instruction>) -> Result<(), String> {
        self.vm.expire_blockhash();
        let payer = &self.keys[who as usize];
        let mut cu = vec![0x02];
        cu.extend_from_slice(&1_400_000u32.to_le_bytes());
        let budget = Instruction {
            program_id: "ComputeBudget111111111111111111111111111111".parse().unwrap(),
            accounts: vec![],
            data: cu,
        };
        let all: Vec<Instruction> = std::iter::once(budget).chain(ixs).collect();
        let msg = Message::new_with_blockhash(&all, Some(&payer.pubkey()), &self.vm.latest_blockhash());
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[payer]).unwrap();
        self.vm
            .send_transaction(tx)
            .map(|m| {
                if std::env::var("SEREIN_CU").is_ok() {
                    let name = m.logs.iter().find_map(|l| l.strip_prefix("Program log: Instruction: ")).unwrap_or("?");
                    println!("CU {name} {}", m.compute_units_consumed);
                }
            })
            .map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
    }
    fn exec(&mut self, who: Who, at: At, data: impl InstructionData, extra: &[Pubkey]) -> Result<(), String> {
        let i = self.instruction(at, data, extra);
        self.send(who, vec![i])
    }
    fn call(&mut self, who: Who, data: impl InstructionData) -> Result<(), String> {
        let at = self.at(who);
        self.exec(who, at, data, &[])
    }
    fn ok(&mut self, who: Who, data: impl InstructionData) {
        self.call(who, data).unwrap()
    }
    fn fail(&mut self, who: Who, data: impl InstructionData, code: &str) {
        let e = self.call(who, data).unwrap_err();
        assert!(e.contains(code), "expected {code}: {e}");
    }
    fn read<T: AccountDeserialize>(&self, k: Pubkey) -> T {
        T::try_deserialize(&mut self.vm.get_account(&k).unwrap().data.as_slice()).unwrap()
    }
    fn user(&self, who: Who) -> UserAccount {
        self.read(pda(&[b"user", self.pk(who).as_ref()]))
    }
    fn perp(&self, who: Who) -> PerpAccount {
        self.read(perp_key(self.pk(who)))
    }
    fn liq(&self) -> PerpAccount {
        self.read(liq_key())
    }
    fn market(&self, i: u8) -> Market {
        self.read(market_key(i))
    }
    fn book(&self, i: u8) -> OrderBook {
        let a = self.vm.get_account(&book_key(i)).unwrap();
        bytemuck::pod_read_unaligned(&a.data[8..8 + std::mem::size_of::<OrderBook>()])
    }
    fn risk(&self) -> engine::Risk {
        let ms = [self.market(0), self.market(1), self.market(2)];
        engine::Risk::of([&ms[0], &ms[1], &ms[2]])
    }
    fn balance(&self, k: Pubkey) -> u64 {
        spl_token::state::Account::unpack(&self.vm.get_account(&k).unwrap().data).unwrap().amount
    }
    fn cash(&self, who: Who) -> u64 {
        self.balance(ata(&self.pk(who), &key("usdc")))
    }
    fn sleeves(&self) -> u64 {
        (0u8..3).map(|i| self.balance(pda(&[b"sleeve_vault", &[i]]))).sum()
    }
    fn warp(&mut self, seconds: i64) {
        let mut clock = self.vm.get_sysvar::<Clock>();
        clock.unix_timestamp += seconds;
        clock.slot += (seconds.max(1) as u64) * 2;
        self.vm.set_sysvar(&clock);
        self.vm.warp_to_slot(clock.slot);
    }
    fn write_pyth(&mut self, i: usize, price: u64, conf: u64, ts: i64, full: bool, owner: Pubkey) {
        let acc = Account {
            lamports: 10_000_000,
            data: pyth_data(self.feeds[i], price, conf, ts, full),
            owner,
            executable: false,
            rent_epoch: 0,
        };
        self.vm.set_account(self.pyth[i], acc).unwrap();
    }
    /// Publish fresh Pyth prices for every market at the current clock, then refresh.
    fn publish(&mut self) {
        let t = self.now();
        for i in 0..3 {
            self.write_pyth(i, self.prices[i], self.prices[i] / 2_000, t, true, PYTH_RECEIVER);
        }
        self.ok(Who::Keeper, ix::RefreshMarkets {});
    }
    fn set_price(&mut self, i: usize, price: u64) {
        self.prices[i] = price;
        self.publish();
    }
    fn tick(&mut self, seconds: i64) {
        self.warp(seconds);
        self.publish();
    }
    fn params(&self) -> Params {
        Params::defaults(self.pk(Who::Keeper))
    }
    /// The LP liquidity account quotes through the keeper (its delegate).
    fn quotes(&mut self, m: u8, q: &[(u8, f64, f64)]) {
        let at = At { signer: self.pk(Who::Keeper), owner: key("authority"), market: m, perp: Some(liq_key()) };
        let quotes = q
            .iter()
            .map(|&(side, price, size)| Quote { side, price: usd(price), base: usd(size) })
            .collect();
        self.exec(Who::Keeper, at, ix::ReplaceQuotes { market: m, quotes }, &[]).unwrap();
    }
    #[allow(clippy::too_many_arguments)]
    fn order(&mut self, who: Who, m: u8, side: u8, price: f64, size: f64, tif: u8, reduce_only: bool) -> Result<(), String> {
        let mut at = self.at(who);
        at.market = m;
        let args = OrderArgs { market: m, side, price: usd(price), base: usd(size), tif, reduce_only, client_id: 7 };
        self.exec(who, at, ix::PlaceOrder { args }, &[liq_key()])
    }
    fn draw(&mut self, amount: u64) {
        self.ok(Who::Trader, ix::DrawCredit { amount, horizon_months: 24 })
    }

    fn setup() -> Self {
        let mut vm = LiteSVM::new();
        #[cfg(not(feature = "phoenix"))]
        let binary = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/serein.so"));
        #[cfg(feature = "phoenix")]
        let binary = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/phoenix/serein.so"));
        vm.add_program(serein::ID, binary)
        .unwrap();
        let keys = [Keypair::new(), Keypair::new(), Keypair::new(), Keypair::new()];
        // LiteSVM installs immutable bytecode. Give its loader metadata a local deployer.
        let mut loader = vm.get_account(&program_data()).unwrap();
        loader.data[12] = 1;
        loader.data[13..45].copy_from_slice(keys[0].pubkey().as_ref());
        vm.set_account(program_data(), loader).unwrap();
        for signer in &keys {
            vm.airdrop(&signer.pubkey(), 10_000_000_000).unwrap();
        }
        let mut clock = vm.get_sysvar::<Clock>();
        clock.unix_timestamp = START;
        vm.set_sysvar(&clock);
        let mut w = Self {
            vm,
            keys,
            idl: serde_json::from_reader(
                std::fs::File::open(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/idl/serein.json"))
                    .expect("build the program and IDL first"),
            )
            .unwrap(),
            pyth: [Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique()],
            feeds: [[1; 32], [2; 32], [3; 32]],
            prices: [usd(100.0), usd(60_000.0), usd(2_000.0)],
        };
        w.ok(Who::Admin, ix::Initialize { params: w.params() });
        w.ok(Who::Admin, ix::InitVaults {});
        for (i, (symbol, tick, lot, lev)) in [
            ("SOL-PERP", 1_000, 10_000, 10),
            ("BTC-PERP", 100_000, 10, 25),
            ("ETH-PERP", 10_000, 100, 20),
        ]
        .into_iter()
        .enumerate()
        {
            let args = MarketArgs {
                symbol: symbol.into(),
                feed_id: w.feeds[i],
                pyth: w.pyth[i],
                tick,
                lot,
                max_leverage: lev,
                impact_notional: 1_000 * ONE,
                max_oi_notional: 2_000_000 * ONE,
            };
            let mut at = w.at(Who::Admin);
            at.market = i as u8;
            w.exec(Who::Admin, at, ix::CreateMarket { index: i as u8, args }, &[]).unwrap();
        }
        w.ok(Who::Admin, ix::InitLiquidity {});
        for who in [Who::Admin, Who::Trader, Who::Other, Who::Keeper] {
            let owner = w.pk(who);
            let mut ixs = vec![create_associated_token_account(&owner, &owner, &key("usdc"), &token::ID)];
            if who == Who::Admin {
                ixs.push(create_associated_token_account(&owner, &owner, &key("lp_mint"), &token::ID));
            }
            w.send(who, ixs).unwrap();
        }
        for _ in 0..3 {
            w.ok(Who::Admin, ix::Faucet { amount: 25_000 * ONE });
        }
        w.ok(Who::Admin, ix::LpDeposit { amount: 50_000 * ONE });
        w.ok(Who::Keeper, ix::AllocateLiquidity { amount: 20_000 * ONE, to_market_making: true });
        w.publish();
        w.ok(Who::Trader, ix::Faucet { amount: 20_000 * ONE });
        w.ok(Who::Trader, ix::OpenAccount {});
        w.ok(Who::Trader, ix::Deposit { amount: 20_000 * ONE });
        w
    }
    /// A two-sided SOL book around $100: 40 SOL a level.
    fn sol_book(&mut self, mid: f64) {
        self.quotes(SOL, &[
            (BUY, mid - 0.05, 40.0),
            (BUY, mid - 0.10, 40.0),
            (SELL, mid + 0.05, 40.0),
            (SELL, mid + 0.10, 40.0),
        ]);
    }
}

#[test]
fn sleeves_split_collateral_and_size_margin_at_the_blended_floor() {
    let mut w = World::setup();
    let bal = |w: &World, i: u8| w.balance(pda(&[b"sleeve_vault", &[i]]));
    assert_eq!((bal(&w, 0), bal(&w, 1), bal(&w, 2)), (10_000 * ONE, 4_000 * ONE, 6_000 * ONE));
    let s: Strategy = w.read(key("strategy"));
    assert_eq!(s.blended_floor_ppm(), 28_600);
    w.fail(Who::Trader, ix::DrawCredit { amount: DRAW + 20_000, horizon_months: 24 }, "Budget");
    w.draw(DRAW);
    assert_eq!(w.user(Who::Trader).debt().unwrap(), DEBT);
    assert_eq!(w.perp(Who::Trader).collateral, DRAW as i64);
    assert_eq!(w.balance(key("clearing_vault")), 20_000 * ONE + DRAW);
    w.fail(Who::Trader, ix::Withdraw {}, "Locked");
    w.fail(Who::Trader, ix::PerpWithdraw { amount: ONE }, "Locked");
    // Different sleeve APYs accrue independently; the reserve caps each sleeve.
    w.ok(Who::Admin, ix::FundYieldReserve { sleeve: 1, amount: 100 * ONE });
    w.ok(Who::Keeper, ix::SetSleeveApys { apys: [0, 100_000, 0] });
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
    let draw = |horizon_months| ix::DrawCredit { amount: ONE, horizon_months };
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
    let e = w.order(Who::Trader, SOL, BUY, 100.2, 1.0, TIF_IOC, false).unwrap_err();
    assert!(e.contains("Stale"), "{e}");
    w.tick(1);
    w.order(Who::Trader, SOL, BUY, 100.2, 1.0, TIF_IOC, false).unwrap();
    assert_eq!(w.perp(Who::Trader).positions[0].base, ONE as i64);
}

#[test]
fn order_book_matching_fees_and_order_types() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.quotes(SOL, &[(BUY, 99.95, 2.0), (BUY, 99.90, 3.0), (SELL, 100.05, 2.0), (SELL, 100.10, 3.0)]);
    let m = w.market(SOL);
    assert_eq!((m.best_bid, m.best_ask), (usd(99.95), usd(100.05)));
    // Market buy 3 SOL: price priority across two levels.
    w.order(Who::Trader, SOL, BUY, 100.2, 3.0, TIF_IOC, false).unwrap();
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
    w.order(Who::Trader, SOL, BUY, 100.10, 5.0, TIF_IOC, false).unwrap();
    assert_eq!(w.perp(Who::Trader).positions[0].base, 5 * ONE as i64);
    assert_eq!(w.book(SOL).ask_count, 0);
    // Post-only that would cross is rejected.
    let e = w.order(Who::Trader, SOL, SELL, 99.90, 1.0, TIF_ALO, false).unwrap_err();
    assert!(e.contains("WouldCross"), "{e}");
    // GTC rests behind better prices and reserves margin.
    w.order(Who::Trader, SOL, BUY, 99.0, 1.0, TIF_GTC, false).unwrap();
    let b = w.book(SOL);
    assert_eq!((b.bid_count, b.bids[2].price, b.bids[2].owner), (3, usd(99.0), perp_key(w.pk(Who::Trader))));
    let p = w.perp(Who::Trader);
    assert_eq!((p.open_orders, p.positions[0].open_bids), (1, ONE));
    let id = b.bids[2].id;
    let mut at = w.at(Who::Trader);
    at.market = SOL;
    w.exec(Who::Trader, at, ix::CancelOrder { market: SOL, order_id: id }, &[]).unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!((p.open_orders, p.positions[0].open_bids, w.book(SOL).bid_count), (0, 0, 2));
    // Self-trade prevention expires the resting order instead of filling.
    w.order(Who::Trader, SOL, SELL, 101.0, 1.0, TIF_GTC, true).unwrap();
    w.order(Who::Trader, SOL, BUY, 101.0, 1.0, TIF_IOC, false).unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!((p.positions[0].base, p.open_orders, w.book(SOL).ask_count), (5 * ONE as i64, 0, 0));
    // Reduce-only clamps to the position, then refuses once flat.
    w.order(Who::Trader, SOL, SELL, 99.0, 10.0, TIF_IOC, true).unwrap();
    assert_eq!(w.perp(Who::Trader).positions[0].base, 0);
    assert_eq!(w.liq().positions[0].base, 0);
    let e = w.order(Who::Trader, SOL, SELL, 99.0, 1.0, TIF_IOC, true).unwrap_err();
    assert!(e.contains("ReduceOnly"), "{e}");
    for (price, size, code) in [(100.0005, 1.0, "Tick"), (100.0, 1.005, "Tick"), (100.0, 0.05, "MinNotional")] {
        let e = w.order(Who::Trader, SOL, BUY, price, size, TIF_GTC, false).unwrap_err();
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
    let e = w.order(Who::Trader, SOL, BUY, 100.2, 11.0, TIF_IOC, false).unwrap_err();
    assert!(e.contains("Margin"), "{e}");
    w.order(Who::Trader, SOL, BUY, 100.2, 9.0, TIF_IOC, false).unwrap();
    let mut at = w.at(Who::Trader);
    at.market = SOL;
    let e = w.exec(Who::Trader, at, ix::SetLeverage { market: SOL, leverage: 5 }, &[]).unwrap_err();
    assert!(e.contains("Margin"), "{e}");
    w.exec(Who::Trader, at, ix::SetLeverage { market: SOL, leverage: 10 }, &[]).unwrap();
    // Own funds: deposit and withdraw, limited by the transfer margin rule.
    w.ok(Who::Other, ix::Faucet { amount: 1_000 * ONE });
    w.ok(Who::Other, ix::OpenAccount {});
    w.ok(Who::Other, ix::PerpDeposit { amount: 500 * ONE });
    w.ok(Who::Other, ix::PerpWithdraw { amount: 100 * ONE });
    let mut at = w.at(Who::Other);
    at.market = SOL;
    let args = OrderArgs { market: SOL, side: SELL, price: usd(99.8), base: usd(30.0), tif: TIF_IOC, reduce_only: false, client_id: 1 };
    w.exec(Who::Other, at, ix::PlaceOrder { args }, &[liq_key()]).unwrap();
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
    w.order(Who::Trader, SOL, BUY, 100.2, 5.0, TIF_IOC, false).unwrap();
    // The book trades 0.5% over the oracle: mark moves toward it.
    w.quotes(SOL, &[(BUY, 100.45, 20.0), (SELL, 100.55, 20.0)]);
    for _ in 0..10 {
        w.tick(10);
    }
    let m = w.market(SOL);
    assert!(m.mark_price > usd(100.3) && m.mark_price <= usd(100.55), "{}", m.mark_price);
    // A book far from the oracle is clamped to the 2% band.
    w.quotes(SOL, &[(BUY, 110.0, 20.0), (SELL, 110.2, 20.0)]);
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
    w.order(Who::Trader, SOL, SELL, 100.0, 5.0, TIF_IOC, true).unwrap();
    assert_eq!(w.perp(Who::Trader).funding_paid, owed_t as i64);
    assert!(w.perp(Who::Trader).collateral < c + 5 * 15 * ONE as i64);
}

#[test]
fn liquidation_sells_into_the_book_below_maintenance_margin() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, BUY, 100.2, 70.0, TIF_IOC, false).unwrap();
    let at = At { signer: w.pk(Who::Keeper), owner: w.pk(Who::Trader), market: SOL, perp: Some(perp_key(w.pk(Who::Trader))) };
    let e = w.exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()]).unwrap_err();
    assert!(e.contains("Healthy"), "{e}");
    w.set_price(0, usd(90.0));
    w.sol_book(90.0);
    w.tick(1);
    let r = w.risk();
    let p = w.perp(Who::Trader);
    assert!(engine::equity(&p, &r) < engine::maintenance_margin(&p, &r));
    // A resting order is cancelled first.
    w.order(Who::Trader, SOL, SELL, 95.0, 1.0, TIF_GTC, true).unwrap();
    w.exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()]).unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!((p.positions[0].base, p.open_orders), (0, 0));
    assert!(p.collateral > 0, "keeps what is left: {}", p.collateral);
    let e = w.exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()]).unwrap_err();
    assert!(e.contains("Healthy"), "{e}");
}

#[test]
fn backstop_moves_positions_to_the_liquidity_account_and_insurance_covers_bad_debt() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, BUY, 100.2, 70.0, TIF_IOC, false).unwrap();
    w.ok(Who::Other, ix::CollectFees {});
    let insurance = w.read::<Pool>(key("pool")).insurance_fund;
    assert!(insurance > 0);
    // Price gaps through the liquidation price; the book has no bids.
    w.quotes(SOL, &[]);
    w.set_price(0, usd(85.0));
    let at = At { signer: w.pk(Who::Keeper), owner: w.pk(Who::Trader), market: SOL, perp: Some(perp_key(w.pk(Who::Trader))) };
    w.exec(Who::Keeper, at, ix::Liquidate { market: SOL }, &[liq_key()]).unwrap();
    assert_eq!(w.perp(Who::Trader).positions[0].base, 70 * ONE as i64);
    let r = w.risk();
    let equity = engine::equity(&w.perp(Who::Trader), &r);
    assert!(equity < 0);
    let liq_before = w.liq().collateral;
    w.exec(Who::Keeper, at, ix::BackstopLiquidate {}, &[]).unwrap();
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
    w.order(Who::Trader, SOL, BUY, 100.2, 5.0, TIF_IOC, false).unwrap();
    let mut at = w.at(Who::Trader);
    at.market = SOL;
    let trig = |kind: u8, price: f64| ix::PlaceTrigger { market: SOL, side: SELL, kind, trigger_price: usd(price), size: 0, limit_price: 0 };
    let e = w.exec(Who::Trader, at, trig(0, 99.0), &[]).unwrap_err();
    assert!(e.contains("TriggerImmediate"), "{e}");
    w.exec(Who::Trader, at, trig(0, 105.0), &[]).unwrap();
    w.exec(Who::Trader, at, trig(1, 95.0), &[]).unwrap();
    let keeper = At { signer: w.pk(Who::Keeper), owner: w.pk(Who::Trader), market: SOL, perp: Some(perp_key(w.pk(Who::Trader))) };
    let e = w.exec(Who::Keeper, keeper, ix::ExecuteTrigger { market: SOL, slot: 0 }, &[liq_key()]).unwrap_err();
    assert!(e.contains("NotTriggered"), "{e}");
    // Mark follows the oracle through the book's EMAs, so it takes a little time to cross.
    w.set_price(0, usd(106.0));
    w.sol_book(106.0);
    w.tick(1);
    assert!(w.market(SOL).mark_price < usd(105.0));
    let e = w.exec(Who::Keeper, keeper, ix::ExecuteTrigger { market: SOL, slot: 0 }, &[liq_key()]).unwrap_err();
    assert!(e.contains("NotTriggered"), "{e}");
    for _ in 0..12 {
        w.tick(10);
    }
    w.exec(Who::Keeper, keeper, ix::ExecuteTrigger { market: SOL, slot: 0 }, &[liq_key()]).unwrap();
    let p = w.perp(Who::Trader);
    assert_eq!(p.positions[0].base, 0);
    assert!(p.realized_pnl > 25 * ONE as i64);
    assert!(!p.triggers[0].active && p.triggers[1].active);
    let e = w.exec(Who::Keeper, keeper, ix::ExecuteTrigger { market: SOL, slot: 1 }, &[liq_key()]).unwrap_err();
    assert!(e.contains("NotTriggered"), "{e}");
    // The stop fires later with no position left: it is simply removed.
    w.set_price(0, usd(94.0));
    w.sol_book(94.0);
    for _ in 0..12 {
        w.tick(10);
    }
    w.exec(Who::Keeper, keeper, ix::ExecuteTrigger { market: SOL, slot: 1 }, &[liq_key()]).unwrap();
    assert!(!w.perp(Who::Trader).triggers[1].active);
}

#[test]
fn full_loss_is_repaid_from_yield_across_sleeves() {
    let mut w = World::setup();
    for (sleeve, amount) in [(0u8, 10_000), (1, 4_000), (2, 6_000)] {
        w.ok(Who::Admin, ix::FundYieldReserve { sleeve, amount: amount * ONE });
    }
    let mut params = w.params();
    params.time_scale = 43_830;
    w.ok(Who::Admin, ix::SetParams { params });
    w.ok(Who::Keeper, ix::SetSleeveApys { apys: [40_500; 3] });
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, BUY, 100.2, 70.0, TIF_IOC, false).unwrap();
    w.quotes(SOL, &[]);
    w.set_price(0, usd(85.0));
    let at = At { signer: w.pk(Who::Keeper), owner: w.pk(Who::Trader), market: SOL, perp: Some(perp_key(w.pk(Who::Trader))) };
    w.exec(Who::Keeper, at, ix::BackstopLiquidate {}, &[]).unwrap();
    w.ok(Who::Trader, ix::Settle {});
    assert_eq!(w.user(Who::Trader).debt().unwrap(), DEBT);
    let start = w.balance(key("lp_vault"));
    let mut elapsed = 0;
    w.fail(Who::Trader, ix::SweepYield {}, "NothingToSweep");
    while w.user(Who::Trader).debt().unwrap() > 0 {
        let prev = w.user(Who::Trader).debt().unwrap();
        let (lp, treasury, vaults) = (w.balance(key("lp_vault")), w.balance(key("treasury_vault")), w.sleeves());
        w.warp(6);
        elapsed += 6;
        let at = At { signer: w.pk(Who::Keeper), owner: w.pk(Who::Trader), market: SOL, perp: None };
        w.exec(Who::Keeper, at, ix::SweepYield {}, &[]).unwrap();
        let paid = prev - w.user(Who::Trader).debt().unwrap();
        assert_eq!(vaults - w.sleeves(), paid);
        assert_eq!(w.balance(key("lp_vault")) - lp + w.balance(key("treasury_vault")) - treasury, paid);
        let s: Strategy = w.read(key("strategy"));
        assert!(s.total_shares * s.index() <= u128::from(w.sleeves()) * math::WAD);
        assert!(elapsed < 780);
    }
    assert!((750..=762).contains(&elapsed), "recovery took {elapsed} real seconds");
    let pool: Pool = w.read(key("pool"));
    assert_eq!(pool.total_repaid, DEBT);
    assert_eq!(pool.credit_principal_outstanding + pool.premium_outstanding, 0);
    assert_eq!(w.balance(key("lp_vault")) - start, DRAW + pool.total_premium_collected_lp);
    assert_eq!(w.balance(key("treasury_vault")), pool.total_premium_collected_protocol);
    w.ok(Who::Trader, ix::Withdraw {});
    println!("Recovery took {elapsed} real seconds; withdrew {} base units", w.cash(Who::Trader));
    assert!((20_000 * ONE..20_007 * ONE).contains(&w.cash(Who::Trader)));
    assert_eq!(w.user(Who::Trader).shares, 0);
}

#[test]
fn profit_settles_debt_first_and_lp_nav_includes_the_liquidity_account() {
    let mut w = World::setup();
    w.draw(DRAW);
    w.sol_book(100.0);
    w.order(Who::Trader, SOL, BUY, 100.2, 50.0, TIF_IOC, false).unwrap();
    w.set_price(0, usd(110.0));
    w.sol_book(110.0);
    w.order(Who::Trader, SOL, SELL, 109.0, 50.0, TIF_IOC, true).unwrap();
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
    let nav = u128::from(w.balance(key("lp_vault"))) + u128::from(pool.credit_principal_outstanding) + liq_equity;
    let supply = 50_000 * ONE as u128;
    w.ok(Who::Admin, ix::LpDeposit { amount: 1_000 * ONE });
    let minted = w.balance(ata(&w.pk(Who::Admin), &key("lp_mint"))) as u128 - supply;
    assert_eq!(minted, 1_000 * ONE as u128 * supply / nav);
    // The liquidity account lost the trader's profit; LPs see it in NAV.
    assert!(nav < 50_000 * ONE as u128 + DEBT as u128);
}

#[cfg(feature = "phoenix")]
#[path = "phoenix/proof.rs"]
mod phoenix_proof;
