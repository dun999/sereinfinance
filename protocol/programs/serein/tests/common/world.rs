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
    engine, instruction as ix, math,
    oracle::{PYTH_RECEIVER, PYTH_RECEIVER_PRO},
    ExchangeParams, Market, MarketArgs, OrderArgs, OrderBook, Params, PerpAccount, Pool, Quote,
    Side,
    Side::{Buy, Sell},
    Strategy, Tif,
    Tif::{Alo, Gtc, Ioc},
    TriggerKind, UserAccount,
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
fn fund_signer(vm: &mut LiteSVM, signer: Pubkey, lamports: u64) {
    vm.set_account(
        signer,
        Account {
            lamports,
            owner: system_program::ID,
            ..Account::default()
        },
    )
    .unwrap();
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
        At {
            signer: k,
            owner: k,
            market: SOL,
            perp: None,
        }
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
        let name = d["name"].as_str().unwrap();
        let selected = match name {
            "place_order" | "replace_quotes" => Some(at.market as usize),
            _ => None,
        };
        let returning_lp_cash = name == "allocate_liquidity" && encoded.last() == Some(&0);
        if selected.is_some()
            || matches!(name, "perp_withdraw" | "set_leverage")
            || returning_lp_cash
        {
            let account: PerpAccount = self.read(if returning_lp_cash {
                liq_key()
            } else {
                at.perp.unwrap_or(perp_key(o))
            });
            for (index, p) in account.positions.iter().enumerate() {
                if selected != Some(index) && (p.open_bids != 0 || p.open_asks != 0) {
                    accounts.push(AccountMeta::new_readonly(book_key(index as u8), false));
                }
            }
        }
        accounts.extend(extra.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction {
            program_id: serein::ID,
            accounts,
            data: encoded,
        }
    }
    fn send(&mut self, who: Who, ixs: Vec<Instruction>) -> Result<(), String> {
        self.vm.expire_blockhash();
        let payer = &self.keys[who as usize];
        let mut cu = vec![0x02];
        cu.extend_from_slice(&1_400_000u32.to_le_bytes());
        let budget = Instruction {
            program_id: "ComputeBudget111111111111111111111111111111"
                .parse()
                .unwrap(),
            accounts: vec![],
            data: cu,
        };
        let all: Vec<Instruction> = std::iter::once(budget).chain(ixs).collect();
        let msg =
            Message::new_with_blockhash(&all, Some(&payer.pubkey()), &self.vm.latest_blockhash());
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[payer]).unwrap();
        self.vm
            .send_transaction(tx)
            .map(|m| {
                if std::env::var("SEREIN_CU").is_ok() {
                    let name = m
                        .logs
                        .iter()
                        .find_map(|l| l.strip_prefix("Program log: Instruction: "))
                        .unwrap_or("?");
                    println!("CU {name} {}", m.compute_units_consumed);
                }
            })
            .map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
    }
    fn exec(
        &mut self,
        who: Who,
        at: At,
        data: impl InstructionData,
        extra: &[Pubkey],
    ) -> Result<(), String> {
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
        spl_token::state::Account::unpack(&self.vm.get_account(&k).unwrap().data)
            .unwrap()
            .amount
    }
    fn cash(&self, who: Who) -> u64 {
        self.balance(ata(&self.pk(who), &key("usdc")))
    }
    fn sleeves(&self) -> u64 {
        (0u8..3)
            .map(|i| self.balance(pda(&[b"sleeve_vault", &[i]])))
            .sum()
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
            self.write_pyth(
                i,
                self.prices[i],
                self.prices[i] / 2_000,
                t,
                true,
                PYTH_RECEIVER,
            );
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
    fn quotes(&mut self, m: u8, q: &[(Side, f64, f64)]) {
        let at = At {
            signer: self.pk(Who::Keeper),
            owner: key("authority"),
            market: m,
            perp: Some(liq_key()),
        };
        let quotes = q
            .iter()
            .map(|&(side, price, size)| Quote {
                side,
                price: usd(price),
                base: usd(size),
            })
            .collect();
        self.exec(
            Who::Keeper,
            at,
            ix::ReplaceQuotes { market: m, quotes },
            &[],
        )
        .unwrap();
    }
    #[allow(clippy::too_many_arguments)]
    fn order(
        &mut self,
        who: Who,
        m: u8,
        side: Side,
        price: f64,
        size: f64,
        tif: Tif,
        reduce_only: bool,
    ) -> Result<(), String> {
        let mut at = self.at(who);
        at.market = m;
        let args = OrderArgs {
            market: m,
            side,
            price: usd(price),
            base: usd(size),
            tif,
            reduce_only,
            client_id: 7,
        };
        self.exec(who, at, ix::PlaceOrder { args }, &[liq_key()])
    }
    fn draw(&mut self, amount: u64) {
        self.ok(
            Who::Trader,
            ix::DrawCredit {
                amount,
                horizon_months: 24,
            },
        )
    }

    fn setup() -> Self {
        let mut vm = LiteSVM::new();
        #[cfg(not(feature = "phoenix"))]
        let binary = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../target/deploy/serein.so"
        ));
        #[cfg(feature = "phoenix")]
        let binary = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../target/phoenix/serein.so"
        ));
        vm.add_program(serein::ID, binary).unwrap();
        let keys = [1, 2, 3, 4].map(|seed| Keypair::new_from_array([seed; 32]));
        // LiteSVM installs immutable bytecode. Give its loader metadata a local deployer.
        let mut loader = vm.get_account(&program_data()).unwrap();
        loader.data[12] = 1;
        loader.data[13..45].copy_from_slice(keys[0].pubkey().as_ref());
        vm.set_account(program_data(), loader).unwrap();
        for signer in &keys {
            fund_signer(&mut vm, signer.pubkey(), 10_000_000_000);
        }
        let mut clock = vm.get_sysvar::<Clock>();
        clock.unix_timestamp = START;
        vm.set_sysvar(&clock);
        let mut w = Self {
            vm,
            keys,
            idl: serde_json::from_str(include_str!("../../../../sdk/src/idl/serein.json")).unwrap(),
            pyth: [11, 12, 13].map(|seed| Pubkey::new_from_array([seed; 32])),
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
            w.exec(
                Who::Admin,
                at,
                ix::CreateMarket {
                    index: i as u8,
                    args,
                },
                &[],
            )
            .unwrap();
        }
        w.ok(Who::Admin, ix::InitLiquidity {});
        for who in [Who::Admin, Who::Trader, Who::Other, Who::Keeper] {
            let owner = w.pk(who);
            let mut ixs = vec![create_associated_token_account(
                &owner,
                &owner,
                &key("usdc"),
                &token::ID,
            )];
            if who == Who::Admin {
                ixs.push(create_associated_token_account(
                    &owner,
                    &owner,
                    &key("lp_mint"),
                    &token::ID,
                ));
            }
            w.send(who, ixs).unwrap();
        }
        for _ in 0..3 {
            w.ok(
                Who::Admin,
                ix::Faucet {
                    amount: 25_000 * ONE,
                },
            );
        }
        w.ok(
            Who::Admin,
            ix::LpDeposit {
                amount: 50_000 * ONE,
            },
        );
        w.ok(
            Who::Keeper,
            ix::AllocateLiquidity {
                amount: 20_000 * ONE,
                to_market_making: true,
            },
        );
        w.publish();
        w.ok(
            Who::Trader,
            ix::Faucet {
                amount: 20_000 * ONE,
            },
        );
        w.ok(Who::Trader, ix::OpenAccount {});
        w.ok(
            Who::Trader,
            ix::Deposit {
                amount: 20_000 * ONE,
            },
        );
        w
    }
    /// A two-sided SOL book around $100: 40 SOL a level.
    fn sol_book(&mut self, mid: f64) {
        self.quotes(
            SOL,
            &[
                (Buy, mid - 0.05, 40.0),
                (Buy, mid - 0.10, 40.0),
                (Sell, mid + 0.05, 40.0),
                (Sell, mid + 0.10, 40.0),
            ],
        );
    }
}
