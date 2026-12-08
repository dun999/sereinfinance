//! Replay Ellipsis Labs' MIT-licensed Rise fixture with Serein's test USDC as
//! Ember input. Fixture authorities sign local transactions, including oracle
//! updates and capability activation. No Phoenix account bytes are fabricated.
use super::*;
use anchor_lang::ToAccountMetas;
use base64::{engine::general_purpose::STANDARD, Engine};
use phoenix_rise_ix::{constants::*, hawkeye::HAWKEYE_PROGRAM_ID, limit_order::*, types::Side};
use serein::{accounts, PhoenixSeat};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::PathBuf};

fn path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/phoenix")
        .join(name)
}
fn pk(v: &Value) -> Pubkey {
    v.as_str().unwrap().parse().unwrap()
}

struct Exchange {
    fixture: Value,
    signers: HashMap<Pubkey, Keypair>,
    payer: Pubkey,
    maker: Pubkey,
    maker_trader: Pubkey,
    wrapped: Pubkey,
    owner: Pubkey,
    seat: Pubkey,
    trader: Pubkey,
}

impl Exchange {
    fn setup(w: &mut World) -> Self {
        w.vm.warp_to_slot(0);
        for (id, file) in [
            (PROD_PHOENIX_PROGRAM_ID, "eternal.so"),
            (EMBER_PROGRAM_ID, "ember.so"),
            (HAWKEYE_PROGRAM_ID, "hawkeye.so"),
        ] {
            w.vm.add_program(
                id,
                &std::fs::read(path(file)).expect("run scripts/phoenix-demo.sh"),
            )
            .unwrap();
        }
        let fixture: Value =
            serde_json::from_slice(&std::fs::read(path("default-localnet.json")).unwrap()).unwrap();
        let mut signers = HashMap::new();
        for s in fixture["signers"].as_array().unwrap() {
            let seed = format!(
                "{}-{}",
                fixture["keypairBaseSeed"].as_str().unwrap(),
                s["seed"].as_str().unwrap()
            );
            let k = Keypair::new_from_array(Sha256::digest(seed).into());
            assert_eq!(k.pubkey(), pk(&s["pubkey"]));
            let lamports = s["initialLamports"].as_u64().unwrap();
            if lamports > 0 {
                fund_signer(&mut w.vm, k.pubkey(), lamports);
            }
            signers.insert(k.pubkey(), k);
        }
        let payer = pk(&fixture["signers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["seed"] == "payer")
            .unwrap()["pubkey"]);
        let maker = &fixture["actors"][0];
        let owner = w.pk(Who::Trader);
        let user = pda(&[b"user", owner.as_ref()]);
        let seat = pda(&[b"phx", user.as_ref()]);
        let e = Self {
            payer,
            maker: pk(&maker["pubkey"]),
            maker_trader: pk(&maker["traderAccount"]),
            wrapped: pk(&fixture["mints"][1]["pubkey"]),
            owner,
            seat,
            trader: Pubkey::find_program_address(
                &[b"trader", seat.as_ref(), &[0, 0]],
                &PROD_PHOENIX_PROGRAM_ID,
            )
            .0,
            fixture,
            signers,
        };
        for name in [
            "initializeExchange",
            "initializeMarkets",
            "oracleSetPrices",
            "seedOrderbookTraderCollateral",
            "seedSplineTraderCollateral",
            "registerSplines",
        ] {
            let group = e.group("setupTransactions", name);
            for raw in group["instructions"].as_array().unwrap() {
                let label = raw["name"].as_str().unwrap();
                let mut ix = e.decode(raw);
                // Use Serein's existing faucet for market-maker inventory. The
                // wrapped collateral and Phoenix deposits are real instructions.
                if label.starts_with("mint") {
                    let actor = e.actor_from_ata(ix.accounts[1].pubkey);
                    ix = w.instruction(
                        At {
                            signer: actor,
                            owner: actor,
                            ..w.at(Who::Trader)
                        },
                        ix::Faucet {
                            amount: 25_000 * ONE,
                        },
                        &[],
                    );
                } else if label.starts_with("emberDeposit") || label.starts_with("deposit") {
                    ix.data[8..16].copy_from_slice(&(20_000 * ONE).to_le_bytes());
                }
                e.send_fixture(w, ix, label);
            }
        }
        let mut ixs = vec![];
        for mint in [key("usdc"), e.wrapped] {
            ixs.push(create_associated_token_account(
                &owner,
                &seat,
                &mint,
                &token::ID,
            ));
        }
        w.send(Who::Trader, ixs).unwrap();
        let open = e.ix(
            accounts::PhoenixOpen {
                owner,
                user,
                seat,
                trader: e.trader,
                venue: e.venue(),
                system_program: system_program::ID,
            },
            ix::PhoenixOpen {},
            false,
        );
        w.send(Who::Trader, vec![open]).unwrap();
        assert_eq!(
            w.vm.get_account(&e.trader).unwrap().owner,
            PROD_PHOENIX_PROGRAM_ID
        );
        let data = w.vm.get_account(&e.trader).unwrap().data;
        assert_eq!(&data[56..88], seat.as_ref()); // Rise TraderHeader.authority
        let group = e.group("setupTransactions", "seedOrderbookTraderCollateral");
        let raw = group["instructions"].as_array().unwrap().last().unwrap();
        let mut enable = e.decode(raw);
        assert_eq!(enable.accounts[5].pubkey, e.maker_trader);
        enable.accounts[5].pubkey = e.trader;
        e.send_fixture(w, enable, "activate Serein PDA trader");
        e
    }

    fn group(&self, list: &str, name: &str) -> &Value {
        self.fixture[list]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["name"] == name)
            .unwrap()
    }
    fn addr(&self, name: &str) -> Pubkey {
        pk(&self.fixture["addresses"][name])
    }
    fn index(&self) -> Pubkey {
        pk(&self.fixture["addresses"]["globalTraderIndex"][0])
    }
    fn active(&self) -> Pubkey {
        pk(&self.fixture["addresses"]["activeTraderBuffer"][0])
    }
    fn market(&self, key: &str) -> Pubkey {
        pk(&self.fixture["markets"][2][key])
    }
    fn actor_from_ata(&self, address: Pubkey) -> Pubkey {
        self.fixture["actors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| pk(&a["pubkey"]))
            .find(|actor| ata(actor, &key("usdc")) == address)
            .unwrap()
    }
    fn decode(&self, raw: &Value) -> Instruction {
        let mint = pk(&self.fixture["mints"][0]["pubkey"]);
        let accounts = raw["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| {
                let mut pubkey = pk(&m["pubkey"]);
                if pubkey == mint {
                    pubkey = key("usdc");
                }
                for actor in self.fixture["actors"].as_array().unwrap() {
                    if pubkey == pk(&actor["fakeUsdcTokenAccount"]) {
                        pubkey = ata(&pk(&actor["pubkey"]), &key("usdc"));
                    }
                }
                AccountMeta {
                    pubkey,
                    is_signer: m["isSigner"] == true,
                    is_writable: m["isWritable"] == true,
                }
            })
            .collect();
        Instruction {
            program_id: pk(&raw["programId"]),
            accounts,
            data: STANDARD
                .decode(raw["dataBase64"].as_str().unwrap())
                .unwrap(),
        }
    }
    fn send_fixture(&self, w: &mut World, ix: Instruction, label: &str) {
        w.vm.expire_blockhash();
        let msg = Message::new_with_blockhash(&[ix], Some(&self.payer), &w.vm.latest_blockhash());
        let signers: Vec<_> = msg.account_keys[..msg.header.num_required_signatures as usize]
            .iter()
            .map(|k| &self.signers[k])
            .collect();
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &signers).unwrap();
        w.vm.send_transaction(tx)
            .unwrap_or_else(|e| panic!("{label}: {:?}\n{}", e.err, e.meta.logs.join("\n")));
    }
    fn venue(&self) -> accounts::PhoenixVenue {
        accounts::PhoenixVenue {
            phoenix_program: PROD_PHOENIX_PROGRAM_ID,
            log_authority: PROD_PHOENIX_LOG_AUTHORITY,
            global_config: PROD_PHOENIX_GLOBAL_CONFIGURATION,
        }
    }
    fn route(&self) -> accounts::PhoenixRoute {
        accounts::PhoenixRoute {
            seat: self.seat,
            trader: self.trader,
            venue: self.venue(),
        }
    }
    fn tokens(&self) -> accounts::PhoenixTokens {
        accounts::PhoenixTokens {
            ember_program: EMBER_PROGRAM_ID,
            ember_state: self.addr("emberState"),
            ember_vault: self.addr("emberVault"),
            usdc_mint: key("usdc"),
            wrapped_mint: self.wrapped,
            seat_usdc: ata(&self.seat, &key("usdc")),
            seat_wrapped: ata(&self.seat, &self.wrapped),
            global_vault: self.addr("globalVault"),
        }
    }
    fn ix(&self, a: impl ToAccountMetas, data: impl InstructionData, arenas: bool) -> Instruction {
        let mut accounts = a.to_account_metas(None);
        if arenas {
            accounts.extend([self.index(), self.active()].map(|k| AccountMeta::new(k, false)));
        }
        Instruction {
            program_id: serein::ID,
            accounts,
            data: data.data(),
        }
    }
    fn fund(&self, amount: u64) -> Instruction {
        self.ix(
            accounts::PhoenixFund {
                owner: self.owner,
                route: self.route(),
                tokens: self.tokens(),
                config: key("config"),
                perp: perp_key(self.owner),
                authority: key("authority"),
                clearing_vault: key("clearing_vault"),
                instructions: solana_instructions_sysvar::ID,
                token_program: token::ID,
            },
            ix::PhoenixFund {
                amount,
                index_count: 1,
            },
            true,
        )
    }
    fn order(&self, owner: Pubkey, bid: bool, price: u64) -> Instruction {
        self.ix(
            accounts::PhoenixOrder {
                owner,
                route: self.route(),
                config: key("config"),
                asset_map: self.addr("perpAssetMap"),
                orderbook: self.market("orderbook"),
                spline: self.market("spline"),
            },
            ix::PhoenixOrder {
                bid,
                lots: 1_000,
                limit_ticks: price * 1000,
                reduce_only: !bid,
                index_count: 1,
            },
            true,
        )
    }
    fn settle(&self, owner: Pubkey) -> Instruction {
        self.ix(
            accounts::PhoenixSettle {
                settlement: accounts::Settle {
                    owner,
                    config: key("config"),
                    user: pda(&[b"user", owner.as_ref()]),
                    perp: perp_key(owner),
                    liquidity: liq_key(),
                    pool: key("pool"),
                    authority: key("authority"),
                    clearing_vault: key("clearing_vault"),
                    lp_vault: key("lp_vault"),
                    treasury_vault: key("treasury_vault"),
                    usdc_ata: ata(&owner, &key("usdc")),
                    token_program: token::ID,
                },
                route: self.route(),
                tokens: self.tokens(),
                hawkeye: HAWKEYE_PROGRAM_ID,
                asset_map: self.addr("perpAssetMap"),
                withdraw_queue: self.addr("withdrawQueue"),
            },
            ix::PhoenixSettle { index_count: 1 },
            true,
        )
    }
    fn price(&self, w: &mut World, price: u64, timestamp: u64) {
        let raw = &self.group("actionTemplates", "oracleSetPrices")["instructions"][0];
        let mut ix = self.decode(raw);
        // Rise's UpdateOraclePricesWithOrdering Borsh payload for one SOL mark/spot.
        ix.data.truncate(8);
        ix.data.extend(timestamp.to_le_bytes());
        ix.data.extend(1u32.to_le_bytes());
        let mut symbol = [0u8; 16];
        symbol[..3].copy_from_slice(b"SOL");
        ix.data.extend(symbol);
        ix.data.push(1);
        for _ in 0..2 {
            ix.data.extend((price * 1000).to_le_bytes());
            ix.data.push(3);
        }
        ix.data.push(0);
        self.send_fixture(w, ix, "oracle price");
    }
    fn quote(&self, w: &mut World, side: Side, price: u64) {
        let p = LimitOrderParams::builder()
            .trader(self.maker)
            .trader_account(self.maker_trader)
            .perp_asset_map(self.addr("perpAssetMap"))
            .orderbook(self.market("orderbook"))
            .spline_collection(self.market("spline"))
            .global_trader_index(vec![self.index()])
            .active_trader_buffer(vec![self.active()])
            .side(side)
            .num_base_lots(1_000)
            .price_in_ticks(price * 1000)
            .build()
            .unwrap();
        self.send_fixture(
            w,
            create_place_limit_order_ix(p).unwrap().into(),
            "maker quote",
        );
    }
}

const MARGIN: u64 = 500 * ONE;
fn draw_fund(w: &mut World, e: &Exchange) {
    let draw = w.instruction(
        w.at(Who::Trader),
        ix::DrawCredit {
            amount: MARGIN,
            horizon_months: 24,
        },
        &[],
    );
    let sleeves = w.sleeves();
    let clearing = w.balance(key("clearing_vault"));
    let lp = w.balance(key("lp_vault"));
    let phoenix = w.balance(e.addr("globalVault"));
    w.send(Who::Trader, vec![draw, e.fund(MARGIN)]).unwrap();
    assert_eq!(w.perp(Who::Trader).collateral, 0);
    assert_eq!(w.balance(key("clearing_vault")), clearing);
    assert_eq!(w.balance(key("lp_vault")), lp - MARGIN);
    assert_eq!(w.balance(e.addr("globalVault")), phoenix + MARGIN);
    assert_eq!(w.sleeves(), sleeves);
    assert_eq!(w.read::<PhoenixSeat>(e.seat).funded, MARGIN);
    println!("Deposited 20,000 USDC across the three sleeves. Drew 500 USDC and funded Phoenix.");
}
fn round_trip(exit: u64) {
    let mut w = World::setup();
    let e = Exchange::setup(&mut w);
    draw_fund(&mut w, &e);
    e.quote(&mut w, Side::Ask, 150);
    w.send(Who::Trader, vec![e.order(e.owner, true, 150)])
        .unwrap();
    println!("Bought 10 SOL-PERP at $150 on Phoenix.");
    assert!(w
        .send(Who::Trader, vec![e.settle(e.owner)])
        .unwrap_err()
        .contains("Locked"));
    w.vm.warp_to_slot(160);
    e.price(&mut w, exit, 1_900_000_002);
    e.quote(&mut w, Side::Bid, exit);
    w.send(Who::Trader, vec![e.order(e.owner, false, exit)])
        .unwrap();
    let lp = w.balance(key("lp_vault"));
    let treasury = w.balance(key("treasury_vault"));
    let wallet = w.cash(Who::Trader);
    let venue = w.balance(e.addr("globalVault"));
    w.send(Who::Trader, vec![e.settle(e.owner)]).unwrap();
    let recovered = venue - w.balance(e.addr("globalVault"));
    let surplus = w.cash(Who::Trader) - wallet;
    let debt = w.user(Who::Trader).debt().unwrap();
    let clearing = w.balance(key("clearing_vault"));
    assert_eq!(clearing, 20_000 * ONE);
    assert_eq!(w.read::<PhoenixSeat>(e.seat).funded, 0);
    assert_eq!(w.balance(e.tokens().seat_usdc), 0);
    assert_eq!(w.balance(e.tokens().seat_wrapped), 0);
    assert_eq!(w.sleeves(), 20_000 * ONE);
    assert_eq!(
        w.balance(key("lp_vault")) - lp + w.balance(key("treasury_vault")) - treasury + surplus,
        recovered
    );
    println!(
        "Closed at ${exit}. Net P&L ${:+.4}. Returned ${:.4} to Serein.",
        (recovered as f64 - MARGIN as f64) / 1e6,
        recovered as f64 / 1e6
    );
    if exit > 150 {
        assert_eq!(debt, 0);
        assert_eq!(w.balance(key("lp_vault")) - lp, 520 * ONE);
        assert_eq!(w.balance(key("treasury_vault")) - treasury, 5 * ONE);
        assert_eq!(surplus, recovered - 525 * ONE);
        assert!(surplus > 0);
        println!(
            "Repaid $500 principal, $20 LP fee and $5 treasury fee. Wallet received ${:.4}.",
            surplus as f64 / 1e6
        );
    } else {
        assert!(debt > 25 * ONE && recovered < MARGIN);
        assert_eq!(surplus, 0);
        assert_eq!(debt, 525 * ONE - recovered);
        assert_eq!(w.balance(key("treasury_vault")), treasury);
        w.fail(Who::Trader, ix::Withdraw {}, "Locked");
        w.ok(
            Who::Admin,
            ix::FundYieldReserve {
                sleeve: 0,
                amount: 1_000 * ONE,
            },
        );
        w.warp(365 * 86_400);
        let sweep = At {
            signer: w.pk(Who::Keeper),
            ..w.at(Who::Trader)
        };
        w.exec(Who::Keeper, sweep, ix::SweepYield {}, &[]).unwrap();
        assert_eq!(w.user(Who::Trader).debt().unwrap(), 0);
        assert_eq!(w.user(Who::Trader).yield_swept_total, debt);
        w.ok(Who::Trader, ix::Withdraw {});
        assert!(w.cash(Who::Trader) >= 20_000 * ONE);
        println!(
            "Remaining debt ${:.4}. Yield sweep repaid it. Withdrew the collateral.",
            debt as f64 / 1e6
        );
    }
}

#[test]
fn phoenix_profit() {
    round_trip(155);
}
#[test]
fn phoenix_loss() {
    round_trip(145);
}

#[test]
fn phoenix_custody() {
    let mut w = World::setup();
    let e = Exchange::setup(&mut w);
    let other = w.pk(Who::Other);
    w.ok(Who::Other, ix::OpenAccount {});
    let sleeves = w.sleeves();
    w.ok(Who::Trader, ix::Faucet { amount: MARGIN });
    w.ok(Who::Trader, ix::PerpDeposit { amount: MARGIN });
    assert!(w.send(Who::Trader, vec![e.fund(MARGIN)]).is_err());
    let draw = w.instruction(
        w.at(Who::Trader),
        ix::DrawCredit {
            amount: MARGIN,
            horizon_months: 24,
        },
        &[],
    );
    let mut wrong_source = e.fund(MARGIN);
    wrong_source
        .accounts
        .iter_mut()
        .find(|m| m.pubkey == key("clearing_vault"))
        .unwrap()
        .pubkey = pda(&[b"sleeve_vault", &[0]]);
    assert!(w
        .send(Who::Trader, vec![draw.clone(), wrong_source])
        .is_err());
    assert!(w
        .send(Who::Trader, vec![draw, e.fund(MARGIN + ONE)])
        .is_err());
    assert_eq!(w.user(Who::Trader).debt().unwrap(), 0);
    w.ok(Who::Trader, ix::PerpWithdraw { amount: MARGIN });
    draw_fund(&mut w, &e);
    assert!(w
        .send(Who::Other, vec![e.order(other, true, 150)])
        .unwrap_err()
        .contains("Unauthorized"));
    assert!(w
        .send(Who::Other, vec![e.settle(other)])
        .unwrap_err()
        .contains("Unauthorized"));
    w.vm.warp_to_slot(160);
    let wallet = w.cash(Who::Trader);
    let venue = w.balance(e.addr("globalVault"));
    for from in [
        e.tokens().seat_usdc,
        e.tokens().seat_wrapped,
        key("clearing_vault"),
    ] {
        let mut redirected = e.settle(e.owner);
        redirected
            .accounts
            .iter_mut()
            .find(|m| m.pubkey == from)
            .unwrap()
            .pubkey = ata(&e.owner, &key("usdc"));
        assert!(w.send(Who::Trader, vec![redirected]).is_err());
    }
    assert_eq!(w.cash(Who::Trader), wallet);
    assert_eq!(w.balance(e.addr("globalVault")), venue);
    assert_eq!(w.sleeves(), sleeves);
}
