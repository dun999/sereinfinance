use anchor_lang::prelude::*;
use anchor_spl::token;
pub mod contexts;
pub mod engine;
pub mod error;
pub mod math;
pub mod oracle;
mod payments;
#[cfg(feature = "phoenix")]
pub mod phoenix;
#[cfg(kani)]
mod proofs;
#[cfg(feature = "phoenix")]
pub use phoenix::*;
pub mod state;
pub mod vault;
pub use contexts::*;
use engine::*;
use error::ProtocolError as E;
use math::*;
use payments::*;
pub use state::*;

declare_id!("8z3oPgzDjcKxn861FDW9pbb7a8PeHKHhjnJxixEDDdkc");

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct OrderArgs {
    pub market: u8,
    pub side: Side,
    /// Limit price (USD e6). Market orders pass a slippage-bounded IOC price.
    pub price: u64,
    pub base: u64,
    pub tif: Tif,
    pub reduce_only: bool,
    pub client_id: u64,
}
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct Quote {
    pub side: Side,
    pub price: u64,
    pub base: u64,
}
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct MarketArgs {
    pub symbol: String,
    pub feed_id: [u8; 32],
    pub pyth: Pubkey,
    pub tick: u64,
    pub lot: u64,
    pub max_leverage: u8,
    pub impact_notional: u64,
    pub max_oi_notional: u64,
}

macro_rules! markets {
    ($a:expr) => {
        [&mut **$a.market0, &mut **$a.market1, &mut **$a.market2]
    };
}
macro_rules! risk {
    ($a:expr) => {
        Risk::of([&**$a.market0, &**$a.market1, &**$a.market2])
    };
}
macro_rules! sleeves {
    ($a:expr) => {
        [
            $a.sleeve_vault0.amount,
            $a.sleeve_vault1.amount,
            $a.sleeve_vault2.amount,
        ]
    };
}

fn now() -> Result<i64> {
    Ok(Clock::get()?.unix_timestamp)
}
fn checked_tick(m: &Market, price: u64, base: u64) -> Result<()> {
    require!(
        price > 0 && base > 0 && price.is_multiple_of(m.tick) && base.is_multiple_of(m.lot),
        E::Tick
    );
    Ok(())
}
fn round_tick(price: u128, tick: u64, up: bool) -> u64 {
    let t = u128::from(tick);
    let r = if up {
        price.div_ceil(t) * t
    } else {
        price / t * t
    };
    r.max(t) as u64
}
/// LP net asset value: idle cash, margin advanced to traders at face value, and the liquidity account.
fn lp_nav(lp_cash: u64, pool: &Pool, liq: &PerpAccount, r: &Risk) -> Result<u128> {
    let liq_equity = equity(liq, r).max(0) as u128;
    Ok(u128::from(lp_cash) + u128::from(pool.credit_principal_outstanding) + liq_equity)
}
/// Check the account still meets initial margin when its requirement grew.
fn margin_check(a: &PerpAccount, r: &Risk, im_before: i128, resting_cost: i128) -> Result<()> {
    let im = initial_margin(a, r, resting_cost);
    if im > im_before {
        require!(equity(a, r) >= im, E::Margin);
    }
    Ok(())
}
/// Every fill has two sides. Including position transfers, total long and short base must match.
fn balanced_oi(m: &Market) -> Result<()> {
    require!(m.long_oi == m.short_oi, E::Invariant);
    Ok(())
}

fn oi_check(m: &Market, long_before: u64) -> Result<()> {
    if m.long_oi > long_before {
        require!(
            notional(m.long_oi, m.mark_price) <= u128::from(m.max_oi_notional),
            E::OpenInterest
        );
    }
    Ok(())
}
fn fires(t: &Trigger, mark: u64) -> bool {
    engine::trigger_fires(t.side, t.kind, t.trigger_price, mark)
}

/// Record the gross deficit, consume insurance, then debit any uninsured loss to LP collateral.
fn allocate_loss(pool: &mut Pool, liquidity: &mut PerpAccount, deficit: u64) -> Result<()> {
    let covered = deficit.min(pool.insurance_fund);
    pool.insurance_fund -= covered;
    pool.bad_debt_total = add(pool.bad_debt_total, deficit)?;
    liquidity.collateral =
        i64_of(i128::from(liquidity.collateral) - i128::from(deficit - covered))?;
    Ok(())
}

#[inline(always)]
fn settle_flat(a: &mut Settle) -> Result<()> {
    require!(!a.perp.has_exposure(), E::Locked);
    let collateral = a.perp.collateral;
    if collateral < 0 {
        allocate_loss(&mut a.pool, &mut a.liquidity, collateral.unsigned_abs())?;
    }
    let balance = collateral.max(0) as u64;
    let w = Waterfall::allocate(&a.user, balance, &a.config)?;
    let seeds = Some(a.config.authority_bump);
    w.pay(
        &a.clearing_vault,
        &a.lp_vault,
        &a.treasury_vault,
        a.authority.to_account_info(),
        seeds,
    )?;
    let paid = w.book(&mut a.user, &mut a.pool)?;
    transfer(
        &a.clearing_vault,
        &a.usdc_ata,
        a.authority.to_account_info(),
        seeds,
        sub(balance, paid)?,
    )?;
    a.perp.collateral = 0;
    a.perp.triggers = [Trigger::default(); TRIGGERS];
    record("settle", a.user.owner, balance);
    Ok(())
}

#[program]
pub mod serein {
    use super::*;

    // ---------- setup ----------

    pub fn initialize(ctx: Context<Initialize>, params: Params) -> Result<()> {
        let a = ctx.accounts;
        let c = &mut a.config;
        c.admin = a.admin.key();
        c.usdc_mint = a.usdc_mint.key();
        c.lp_mint = a.lp_mint.key();
        c.bump = ctx.bumps.config;
        c.authority_bump = ctx.bumps.authority;
        c.usdc_bump = ctx.bumps.usdc_mint;
        c.lp_mint_bump = ctx.bumps.lp_mint;
        c.lp_hurdle_ppm = 80_000;
        c.haircut_ppm = 800_000;
        c.premium_ppm = 50_000;
        c.lp_premium_share_ppm = 800_000;
        c.ex = ExchangeParams::defaults();
        c.apply(params)?;
        let s = &mut a.strategy;
        // Kamino USDC, Ethena sUSDe, Jupiter Lend USDC. Floors blend to 2.86%.
        for (sl, (w, floor, apy)) in s.sleeves.iter_mut().zip([
            (500_000, 30_000, 41_000),
            (200_000, 23_000, 50_000),
            (300_000, 30_000, 49_000),
        ]) {
            sl.weight_ppm = w;
            sl.floor_apy_ppm = floor;
            sl.apy_ppm = apy;
        }
        s.last_accrual = now()?;
        s.bump = ctx.bumps.strategy;
        a.pool.bump = ctx.bumps.pool;
        record("initialize", c.admin, 0);
        Ok(())
    }
    pub fn init_vaults(ctx: Context<InitVaults>) -> Result<()> {
        let b = &ctx.bumps;
        let c = &mut ctx.accounts.config;
        c.lp_vault_bump = b.lp_vault;
        c.treasury_vault_bump = b.treasury_vault;
        c.clearing_vault_bump = b.clearing_vault;
        c.sleeve_vault_bumps = [b.sleeve_vault0, b.sleeve_vault1, b.sleeve_vault2];
        record("init_vaults", c.admin, 0);
        Ok(())
    }
    pub fn set_params(ctx: Context<Configure>, params: Params) -> Result<()> {
        let a = ctx.accounts;
        require_keys_eq!(a.actor.key(), a.config.admin, E::Unauthorized);
        a.strategy.accrue(&a.config, sleeves!(a))?;
        a.config.apply(params)?;
        record("set_params", a.actor.key(), 0);
        Ok(())
    }
    pub fn set_exchange_params(ctx: Context<AdminConfig>, ex: ExchangeParams) -> Result<()> {
        let a = ctx.accounts;
        require_keys_eq!(a.actor.key(), a.config.admin, E::Unauthorized);
        ex.validate()?;
        a.config.ex = ex;
        record("set_exchange_params", a.actor.key(), 0);
        Ok(())
    }
    pub fn set_sleeves(ctx: Context<Configure>, weights: [u32; 3], floors: [u32; 3]) -> Result<()> {
        let a = ctx.accounts;
        require_keys_eq!(a.actor.key(), a.config.admin, E::Unauthorized);
        require!(
            weights.iter().map(|&w| u64::from(w)).sum::<u64>() == 1_000_000
                && floors.iter().all(|&f| f <= 1_000_000),
            E::Parameter
        );
        a.strategy.accrue(&a.config, sleeves!(a))?;
        for (sl, (w, f)) in a
            .strategy
            .sleeves
            .iter_mut()
            .zip(weights.into_iter().zip(floors))
        {
            sl.weight_ppm = w;
            sl.floor_apy_ppm = f;
        }
        record("set_sleeves", a.actor.key(), 0);
        Ok(())
    }
    /// Keeper-reported live APYs (Kamino API, DefiLlama). Accrues under the old rates first.
    pub fn set_sleeve_apys(ctx: Context<Configure>, apys: [u32; 3]) -> Result<()> {
        let a = ctx.accounts;
        a.config.oracle_signer(a.actor.key())?;
        require!(apys.iter().all(|&x| x <= 1_000_000), E::Parameter);
        a.strategy.accrue(&a.config, sleeves!(a))?;
        for (sl, apy) in a.strategy.sleeves.iter_mut().zip(apys) {
            sl.apy_ppm = apy;
        }
        record("set_sleeve_apys", a.actor.key(), 0);
        Ok(())
    }
    pub fn create_market(ctx: Context<CreateMarket>, index: u8, args: MarketArgs) -> Result<()> {
        require!(
            usize::from(index) < MARKETS
                && !args.symbol.is_empty()
                && args.symbol.len() <= 16
                && args.tick > 0
                && args.lot > 0
                && (1..=50).contains(&args.max_leverage),
            E::Parameter
        );
        let c = &ctx.accounts.config;
        let m = &mut ctx.accounts.market;
        m.index = index;
        m.symbol = args.symbol;
        m.feed_id = args.feed_id;
        m.pyth = args.pyth;
        m.book = ctx.accounts.book.key();
        m.tick = args.tick;
        m.lot = args.lot;
        m.max_leverage = args.max_leverage;
        m.mmr_ppm = 1_000_000 / (2 * u32::from(args.max_leverage));
        m.impact_notional = args.impact_notional;
        m.max_oi_notional = args.max_oi_notional;
        m.active = true;
        let interval = i64::from(c.ex.funding_interval_secs);
        m.next_funding_ts = (now()? / interval + 1) * interval;
        m.bump = ctx.bumps.market;
        ctx.accounts.book.load_init()?.market = m.key();
        record("create_market", m.key(), index.into());
        Ok(())
    }
    pub fn set_market(
        ctx: Context<ConfigureMarket>,
        _index: u8,
        max_leverage: u8,
        impact_notional: u64,
        max_oi_notional: u64,
        active: bool,
    ) -> Result<()> {
        require!((1..=50).contains(&max_leverage), E::Parameter);
        let m = &mut ctx.accounts.market;
        m.max_leverage = max_leverage;
        m.mmr_ppm = 1_000_000 / (2 * u32::from(max_leverage));
        m.impact_notional = impact_notional;
        m.max_oi_notional = max_oi_notional;
        m.active = active;
        record("set_market", m.key(), max_leverage.into());
        Ok(())
    }
    /// Points a market at another Pyth account for the same feed (for example from the
    /// Pro-compatible receiver to Pyth's standard sponsored feed). The account must parse as a
    /// fully verified update for the market's feed id.
    pub fn set_market_oracle(ctx: Context<SetMarketOracle>, index: u8) -> Result<()> {
        let a = ctx.accounts;
        oracle::read_pyth(
            &a.oracle.to_account_info(),
            &a.market.feed_id,
            a.config.ex.max_conf_ppm,
        )?;
        a.market.pyth = a.oracle.key();
        record("set_market_oracle", a.market.key(), index.into());
        Ok(())
    }
    /// The LP-owned trading account (Hyperliquid's HLP model): market-makes through the keeper as
    /// delegate and absorbs backstop liquidations.
    pub fn init_liquidity(ctx: Context<InitLiquidity>) -> Result<()> {
        let a = ctx.accounts;
        let l = &mut a.liquidity;
        l.owner = a.authority.key();
        l.delegate = a.config.keeper;
        l.is_liquidity = true;
        l.bump = ctx.bumps.liquidity;
        record("init_liquidity", l.key(), 0);
        Ok(())
    }

    // ---------- oracle, mark, funding ----------

    /// Permissionless. Reads each market's Pyth account, then updates EMAs, mark and premium samples.
    pub fn refresh_markets(ctx: Context<Refresh>) -> Result<()> {
        let a = ctx.accounts;
        let t = now()?;
        let c = &a.config;
        let pyth = [&a.pyth0, &a.pyth1, &a.pyth2];
        let books = [&a.book0, &a.book1, &a.book2];
        for (i, m) in markets!(a).into_iter().enumerate() {
            // A stale or unverified update leaves the last price; trading checks its age.
            if let Ok(px) =
                oracle::read_pyth(&pyth[i].to_account_info(), &m.feed_id, c.ex.max_conf_ppm)
            {
                let ts = px.publish_time.min(t);
                if ts >= m.oracle_ts {
                    m.oracle_price = px.price_e6;
                    m.oracle_conf = px.conf_e6;
                    m.oracle_ts = ts;
                }
            }
            let book = books[i].load()?;
            refresh_market(m, &book, c, t);
        }
        Ok(())
    }
    pub fn settle_funding(ctx: Context<Markets>) -> Result<()> {
        let a = ctx.accounts;
        let t = now()?;
        let c = &a.config;
        for m in markets!(a) {
            settle_market_funding(m, c, t);
        }
        Ok(())
    }

    // ---------- tokens ----------

    pub fn faucet(ctx: Context<Faucet>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0 && amount <= a.config.faucet_cap, E::Amount);
        mint_to(
            &a.usdc_mint,
            &a.usdc_ata,
            a.authority.to_account_info(),
            a.config.authority_bump,
            amount,
        )?;
        record("faucet", a.owner.key(), amount);
        Ok(())
    }
    pub fn fund_yield_reserve(ctx: Context<FundReserve>, sleeve: u8, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0 && usize::from(sleeve) < SLEEVES, E::Amount);
        a.strategy.accrue(&a.config, sleeves!(a))?;
        let to = [&a.sleeve_vault0, &a.sleeve_vault1, &a.sleeve_vault2][usize::from(sleeve)];
        transfer(&a.usdc_ata, to, a.owner.to_account_info(), None, amount)?;
        a.pool.reserve_funded = add(a.pool.reserve_funded, amount)?;
        record("fund_yield_reserve", a.owner.key(), amount);
        Ok(())
    }
    pub fn accrue(ctx: Context<Accrue>) -> Result<()> {
        let a = ctx.accounts;
        a.strategy.accrue(&a.config, sleeves!(a))
    }

    // ---------- liquidity providers ----------

    pub fn lp_deposit(ctx: Context<Lp>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0, E::Amount);
        let nav = lp_nav(a.lp_vault.amount, &a.pool, &a.liquidity, &risk!(a))?;
        let shares = if a.lp_mint.supply == 0 || nav == 0 {
            amount
        } else {
            units(mul_div(amount.into(), a.lp_mint.supply.into(), nav)?)?
        };
        require!(shares > 0, E::Amount);
        transfer(
            &a.usdc_ata,
            &a.lp_vault,
            a.owner.to_account_info(),
            None,
            amount,
        )?;
        mint_to(
            &a.lp_mint,
            &a.lp_ata,
            a.authority.to_account_info(),
            a.config.authority_bump,
            shares,
        )?;
        a.pool.total_lp_deposited = add(a.pool.total_lp_deposited, amount)?;
        record("lp_deposit", a.owner.key(), amount);
        Ok(())
    }
    pub fn lp_withdraw(ctx: Context<Lp>, shares: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(shares > 0 && shares <= a.lp_ata.amount, E::Amount);
        let nav = lp_nav(a.lp_vault.amount, &a.pool, &a.liquidity, &risk!(a))?;
        let amount = units(mul_div(shares.into(), nav, a.lp_mint.supply.into())?)?;
        require!(amount > 0 && amount <= a.lp_vault.amount, E::Liquidity);
        let burn = token::Burn {
            from: a.lp_ata.to_account_info(),
            mint: a.lp_mint.to_account_info(),
            authority: a.owner.to_account_info(),
        };
        token::burn(CpiContext::new(token::ID, burn), shares)?;
        transfer(
            &a.lp_vault,
            &a.usdc_ata,
            a.authority.to_account_info(),
            Some(a.config.authority_bump),
            amount,
        )?;
        record("lp_withdraw", a.owner.key(), amount);
        Ok(())
    }
    /// Move LP cash to or from the liquidity account's trading collateral.
    /// When returning cash to the LP vault, supply books for markets with resting orders in index order.
    pub fn allocate_liquidity<'info>(
        ctx: Context<'info, AllocateLiquidity<'info>>,
        amount: u64,
        to_market_making: bool,
    ) -> Result<()> {
        let a = ctx.accounts;
        a.config.oracle_signer(a.actor.key())?;
        require!(amount > 0, E::Amount);
        let r = risk!(a);
        let nav = lp_nav(a.lp_vault.amount, &a.pool, &a.liquidity, &r)?;
        let bump = Some(a.config.authority_bump);
        let l = &mut a.liquidity;
        settle_all_funding(l, &r)?;
        if to_market_making {
            let left = sub(a.lp_vault.amount, amount)?;
            require!(
                u128::from(left) * PPM >= nav * u128::from(a.config.ex.min_credit_liquidity_ppm),
                E::Liquidity
            );
            transfer(
                &a.lp_vault,
                &a.clearing_vault,
                a.authority.to_account_info(),
                bump,
                amount,
            )?;
            l.collateral = i64_of(i128::from(l.collateral) + i128::from(amount))?;
            a.pool.liquidity_allocated =
                i64_of(i128::from(a.pool.liquidity_allocated) + i128::from(amount))?;
        } else {
            require!(i128::from(amount) <= i128::from(l.collateral), E::Liquidity);
            let mut remaining = ctx.remaining_accounts;
            let resting = other_book_cost(
                [&a.market0, &a.market1, &a.market2],
                l,
                None,
                a.config.ex.maker_fee_ppm,
                &mut remaining,
            )?;
            l.collateral -= amount as i64;
            require!(equity(l, &r) >= transfer_margin(l, &r, resting), E::Margin);
            transfer(
                &a.clearing_vault,
                &a.lp_vault,
                a.authority.to_account_info(),
                bump,
                amount,
            )?;
            a.pool.liquidity_allocated =
                i64_of(i128::from(a.pool.liquidity_allocated) - i128::from(amount))?;
        }
        record("allocate_liquidity", a.actor.key(), amount);
        Ok(())
    }
    /// Permissionless. Trading fees: 80% to LPs, the rest to the insurance fund.
    pub fn collect_fees(ctx: Context<CollectFees>) -> Result<()> {
        let a = ctx.accounts;
        let mut total = 0u64;
        for m in markets!(a) {
            total = add(total, m.fees_accrued)?;
            m.fees_accrued = 0;
        }
        let lp = portion(total, a.config.ex.lp_fee_share_ppm)?;
        let ins = sub(total, lp)?;
        transfer(
            &a.clearing_vault,
            &a.lp_vault,
            a.authority.to_account_info(),
            Some(a.config.authority_bump),
            lp,
        )?;
        let p = &mut a.pool;
        p.insurance_fund = add(p.insurance_fund, ins)?;
        p.total_fees_to_lp = add(p.total_fees_to_lp, lp)?;
        p.total_fees_to_insurance = add(p.total_fees_to_insurance, ins)?;
        record("collect_fees", a.lp_vault.key(), total);
        Ok(())
    }

    // ---------- collateral and margin advances ----------

    pub fn open_account(ctx: Context<OpenAccount>) -> Result<()> {
        let a = ctx.accounts;
        let owner = a.owner.key();
        if a.user.owner != owner {
            a.user.owner = owner;
            a.user.bump = ctx.bumps.user;
            record("open_account", owner, 0);
        }
        if a.perp.owner != owner {
            a.perp.owner = owner;
            a.perp.bump = ctx.bumps.perp;
        }
        Ok(())
    }
    /// Collateral is split 50/20/30 across the sleeves and issued strategy shares.
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0, E::Amount);
        let s = &mut a.strategy;
        s.accrue(&a.config, sleeves!(a))?;
        let value = s.value_wad();
        let shares = if s.total_shares == 0 || value == 0 {
            u128::from(amount)
        } else {
            mul_div(u128::from(amount) * WAD, s.total_shares, value)?
        };
        require!(shares > 0, E::Amount);
        let parts = vault::split_by_weight(s, amount)?;
        let to = [&a.sleeve_vault0, &a.sleeve_vault1, &a.sleeve_vault2];
        for (i, part) in parts.into_iter().enumerate() {
            transfer(&a.usdc_ata, to[i], a.owner.to_account_info(), None, part)?;
            let sl = &mut s.sleeves[i];
            sl.basis = add(sl.basis, part)?;
            sl.value_wad += u128::from(part) * WAD;
        }
        let u = &mut a.user;
        u.shares = u.shares.checked_add(shares).ok_or(E::Math)?;
        u.principal_basis = add(u.principal_basis, amount)?;
        s.total_shares = s.total_shares.checked_add(shares).ok_or(E::Math)?;
        s.total_principal_basis = add(s.total_principal_basis, amount)?;
        record("deposit", u.owner, amount);
        Ok(())
    }
    pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
        let a = ctx.accounts;
        let u = &mut a.user;
        require!(
            u.debt()? == 0 && !a.perp.has_exposure() && a.perp.collateral == 0,
            E::Locked
        );
        require!(u.shares > 0, E::Amount);
        let s = &mut a.strategy;
        s.accrue(&a.config, sleeves!(a))?;
        let parts = vault::redeem_shares(s, u.shares)?;
        let from = [&a.sleeve_vault0, &a.sleeve_vault1, &a.sleeve_vault2];
        let mut total = 0;
        for (i, part) in parts.into_iter().enumerate() {
            transfer(
                from[i],
                &a.usdc_ata,
                a.authority.to_account_info(),
                Some(a.config.authority_bump),
                part,
            )?;
            s.sleeves[i].value_wad -= u128::from(part) * WAD;
            total += part;
        }
        vault::reduce_basis(s, u.principal_basis)?;
        s.total_shares = s.total_shares.checked_sub(u.shares).ok_or(E::Math)?;
        u.shares = 0;
        u.principal_basis = 0;
        record("withdraw", u.owner, total);
        Ok(())
    }
    /// Advance margin into the perps account, sized from the collateral's blended floor yield.
    pub fn draw_credit(ctx: Context<DrawCredit>, amount: u64, horizon_months: u8) -> Result<()> {
        let a = ctx.accounts;
        let c = &a.config;
        let u = &mut a.user;
        let p = &mut a.pool;
        require!(!c.paused, E::Paused);
        require!(amount > 0, E::Amount);
        require!(amount <= a.lp_vault.amount, E::Liquidity);
        require!(
            (1..=MAX_HORIZON_MONTHS).contains(&horizon_months),
            E::Policy
        );
        let debt = u.debt()?;
        if debt != 0 || a.perp.has_exposure() {
            require!(horizon_months >= u.horizon_months, E::Policy);
        }
        let (budget, _) = quote(
            u.principal_basis,
            horizon_months,
            a.strategy.blended_floor_ppm(),
            c.lp_hurdle_ppm,
            c.haircut_ppm,
            c.premium_ppm,
        )?;
        let premium = portion(amount, c.premium_ppm)?;
        require!(add(add(debt, amount)?, premium)? <= budget, E::Budget);
        transfer(
            &a.lp_vault,
            &a.clearing_vault,
            a.authority.to_account_info(),
            Some(c.authority_bump),
            amount,
        )?;
        a.perp.collateral = i64_of(i128::from(a.perp.collateral) + i128::from(amount))?;
        u.principal_outstanding = add(u.principal_outstanding, amount)?;
        u.premium_outstanding = add(u.premium_outstanding, premium)?;
        u.total_drawn = add(u.total_drawn, amount)?;
        p.credit_principal_outstanding = add(p.credit_principal_outstanding, amount)?;
        p.premium_outstanding = add(p.premium_outstanding, premium)?;
        p.total_drawn = add(p.total_drawn, amount)?;
        u.policy = 2;
        u.horizon_months = horizon_months;
        record("draw_credit", u.owner, amount);
        Ok(())
    }
    /// Flat account: pay what is owed from the perps balance, then release any surplus.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let a = ctx.accounts;
        settle_flat(a)
    }
    #[cfg(feature = "phoenix")]
    pub fn phoenix_open(ctx: Context<PhoenixOpen>) -> Result<()> {
        phoenix::open(ctx)
    }
    #[cfg(feature = "phoenix")]
    pub fn phoenix_fund<'info>(
        ctx: Context<'info, PhoenixFund<'info>>,
        amount: u64,
        index_count: u8,
    ) -> Result<()> {
        phoenix::fund(ctx, amount, index_count)
    }
    #[cfg(feature = "phoenix")]
    pub fn phoenix_order<'info>(
        ctx: Context<'info, PhoenixOrder<'info>>,
        bid: bool,
        lots: u64,
        limit_ticks: u64,
        reduce_only: bool,
        index_count: u8,
    ) -> Result<()> {
        phoenix::order(ctx, bid, lots, limit_ticks, reduce_only, index_count)
    }
    #[cfg(feature = "phoenix")]
    pub fn phoenix_settle<'info>(
        ctx: Context<'info, PhoenixSettle<'info>>,
        index_count: u8,
    ) -> Result<()> {
        phoenix::settle_route(ctx, index_count)
    }
    pub fn repay(ctx: Context<Repay>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0 && a.user.debt()? > 0, E::Amount);
        let w = Waterfall::allocate(&a.user, amount, &a.config)?;
        w.pay(
            &a.usdc_ata,
            &a.lp_vault,
            &a.treasury_vault,
            a.owner.to_account_info(),
            None,
        )?;
        let paid = w.book(&mut a.user, &mut a.pool)?;
        record("repay", a.user.owner, paid);
        Ok(())
    }
    /// Permissionless. Applies yield above the protected basis to what the owner owes.
    pub fn sweep_yield(ctx: Context<Sweep>) -> Result<()> {
        let a = ctx.accounts;
        let s = &mut a.strategy;
        let u = &mut a.user;
        s.accrue(&a.config, sleeves!(a))?;
        let index = s.index();
        // Protect enough whole shares to redeem basis even after rounding the burn up.
        let protected = ceil_mul_div(u.principal_basis.into(), WAD, index)?;
        let eligible = units(mul_div(u.shares.saturating_sub(protected), index, WAD)?)?;
        let amount = u.debt()?.min(eligible);
        require!(amount > 0, E::NothingToSweep);
        let burn = ceil_mul_div(amount.into(), WAD, index)?;
        let parts = vault::take_yield(s, amount)?;
        let from = [&a.sleeve_vault0, &a.sleeve_vault1, &a.sleeve_vault2];
        let bump = Some(a.config.authority_bump);
        for (i, part) in parts.into_iter().enumerate() {
            transfer(
                from[i],
                &a.lp_vault,
                a.authority.to_account_info(),
                bump,
                part,
            )?;
            s.sleeves[i].value_wad -= u128::from(part) * WAD;
        }
        let w = Waterfall::allocate(u, amount, &a.config)?;
        // Every unit already sits in the LP vault; forward the treasury's premium share.
        transfer(
            &a.lp_vault,
            &a.treasury_vault,
            a.authority.to_account_info(),
            bump,
            w.treasury,
        )?;
        w.book(u, &mut a.pool)?;
        u.shares = u.shares.checked_sub(burn).ok_or(E::Math)?;
        s.total_shares = s.total_shares.checked_sub(burn).ok_or(E::Math)?;
        u.yield_swept_total = add(u.yield_swept_total, amount)?;
        u.last_sweep = now()?;
        record("sweep_yield", u.owner, amount);
        Ok(())
    }

    // ---------- perps account ----------

    pub fn perp_deposit(ctx: Context<PerpFunds>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0, E::Amount);
        transfer(
            &a.usdc_ata,
            &a.clearing_vault,
            a.owner.to_account_info(),
            None,
            amount,
        )?;
        a.perp.collateral = i64_of(i128::from(a.perp.collateral) + i128::from(amount))?;
        record("perp_deposit", a.owner.key(), amount);
        Ok(())
    }
    /// Own funds only: blocked while margin advanced by LPs is outstanding (settle instead).
    /// Supply read-only books for markets with resting orders in ascending market-index order.
    pub fn perp_withdraw<'info>(ctx: Context<'info, PerpFunds<'info>>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0, E::Amount);
        if a.user.owner == &crate::ID && !a.user.data_is_empty() {
            let u = UserAccount::try_deserialize(&mut &a.user.try_borrow_data()?[..])?;
            require!(u.debt()? == 0, E::Locked);
        }
        let r = risk!(a);
        let mut remaining = ctx.remaining_accounts;
        let resting = other_book_cost(
            [&a.market0, &a.market1, &a.market2],
            &a.perp,
            None,
            a.config.ex.maker_fee_ppm,
            &mut remaining,
        )?;
        require_fresh(&a.perp, [&a.market0, &a.market1, &a.market2], &a.config)?;
        let p = &mut a.perp;
        settle_all_funding(p, &r)?;
        require!(i128::from(amount) <= i128::from(p.collateral), E::Margin);
        p.collateral -= amount as i64;
        require!(equity(p, &r) >= transfer_margin(p, &r, resting), E::Margin);
        transfer(
            &a.clearing_vault,
            &a.usdc_ata,
            a.authority.to_account_info(),
            Some(a.config.authority_bump),
            amount,
        )?;
        record("perp_withdraw", a.owner.key(), amount);
        Ok(())
    }
    /// Supply read-only books for markets with resting orders in ascending market-index order.
    pub fn set_leverage<'info>(
        ctx: Context<'info, Manage<'info>>,
        market: u8,
        leverage: u8,
    ) -> Result<()> {
        let a = ctx.accounts;
        a.perp.can_trade(a.signer.key())?;
        let ms = [&a.market0, &a.market1, &a.market2];
        let i = usize::from(market);
        require!(
            i < MARKETS && leverage >= 1 && leverage <= ms[i].max_leverage,
            E::Parameter
        );
        let r = risk!(a);
        let mut remaining = ctx.remaining_accounts;
        let resting = other_book_cost(
            [&a.market0, &a.market1, &a.market2],
            &a.perp,
            None,
            a.config.ex.maker_fee_ppm,
            &mut remaining,
        )?;
        let before = initial_margin(&a.perp, &r, resting);
        a.perp.positions[i].leverage = leverage;
        if initial_margin(&a.perp, &r, resting) > before {
            require_fresh(&a.perp, [&a.market0, &a.market1, &a.market2], &a.config)?;
        }
        margin_check(&a.perp, &r, before, resting)?;
        record("set_leverage", a.perp.key(), leverage.into());
        Ok(())
    }
    pub fn set_delegate(ctx: Context<Manage>, delegate: Pubkey) -> Result<()> {
        let a = ctx.accounts;
        require_keys_eq!(a.signer.key(), a.perp.owner, E::Unauthorized);
        a.perp.delegate = delegate;
        record("set_delegate", a.perp.key(), 0);
        Ok(())
    }

    // ---------- order book ----------

    /// Supply read-only books for markets with resting orders in ascending market-index order.
    /// Omit the named trade book from this list. Any maker accounts follow these books.
    pub fn place_order<'info>(ctx: Context<'info, Trade<'info>>, args: OrderArgs) -> Result<()> {
        let a = ctx.accounts;
        let c = &a.config;
        let i = usize::from(args.market);
        require!(i < MARKETS, E::Parameter);
        a.perp.can_trade(a.signer.key())?;
        let t = now()?;
        let r = risk!(a);
        let key = a.perp.key();
        {
            let ms = [&**a.market0, &**a.market1, &**a.market2];
            let m = ms[i];
            require_keys_eq!(a.book.key(), m.book, E::Parameter);
            checked_tick(m, args.price, args.base)?;
            if !args.reduce_only {
                require!(!c.paused && m.active, E::Paused);
                m.fresh(c)?;
                require_fresh(&a.perp, ms, c)?;
                require!(
                    notional(args.base, m.mark_price) >= u128::from(c.ex.min_order_notional),
                    E::MinNotional
                );
            }
        }
        settle_all_funding(&mut a.perp, &r)?;
        let mut remaining = ctx.remaining_accounts;
        let cross_market_cost = other_book_cost(
            [&a.market0, &a.market1, &a.market2],
            &a.perp,
            Some(i),
            c.ex.maker_fee_ppm,
            &mut remaining,
        )?;
        let mut makers = load_makers(remaining, key)?;
        let m = markets!(a).into_iter().nth(i).unwrap();
        let long_before = m.long_oi;
        let mut book = a.book.load_mut()?;
        let cost = |book: &OrderBook| {
            cross_market_cost + book_cost(book, key, r.mark[i], c.ex.maker_fee_ppm)
        };
        let im_before = initial_margin(&a.perp, &r, cost(&book));
        let spec = Spec {
            side: args.side,
            price: args.price,
            base: args.base,
            tif: args.tif,
            reduce_only: args.reduce_only,
            client_id: args.client_id,
        };
        execute(&mut book, m, c, &r, key, &mut a.perp, &mut makers, spec, t)?;
        oi_check(m, long_before)?;
        let after_cost = cost(&book);
        drop(book);
        save_makers(&makers)?;
        margin_check(&a.perp, &r, im_before, after_cost)?;
        balanced_oi(m)
    }
    pub fn cancel_order(ctx: Context<Trade>, market: u8, order_id: u64) -> Result<()> {
        let a = ctx.accounts;
        a.perp.can_trade(a.signer.key())?;
        let i = usize::from(market);
        require!(i < MARKETS, E::Parameter);
        let key = a.perp.key();
        let m = markets!(a).into_iter().nth(i).unwrap();
        require_keys_eq!(a.book.key(), m.book, E::Parameter);
        let mut book = a.book.load_mut()?;
        let (bids, j) = book.find(order_id).ok_or(E::NoOrder)?;
        let o = book.order(bids, j);
        require_keys_eq!(o.owner, key, E::NoOrder);
        book.remove(bids, j);
        release(&mut a.perp, i, bids, o.base, true);
        m.best_bid = book.best_price(true);
        m.best_ask = book.best_price(false);
        emit!(OrderEvent {
            market,
            owner: key,
            id: o.id,
            side: Side::from_bid(bids),
            price: o.price,
            base: o.base,
            kind: OrderEventKind::Cancelled
        });
        Ok(())
    }
    pub fn cancel_all(ctx: Context<Trade>, market: u8) -> Result<()> {
        let a = ctx.accounts;
        a.perp.can_trade(a.signer.key())?;
        let i = usize::from(market);
        require!(i < MARKETS, E::Parameter);
        let key = a.perp.key();
        let m = markets!(a).into_iter().nth(i).unwrap();
        require_keys_eq!(a.book.key(), m.book, E::Parameter);
        let mut book = a.book.load_mut()?;
        engine::cancel_all(&mut book, m, key, &mut a.perp);
        Ok(())
    }
    /// Market-maker batch: cancel own orders in one book, then post-only quotes. Crossing quotes are skipped.
    /// Supply read-only books for markets with resting orders in ascending market-index order.
    /// Omit the named trade book from this list. Any maker accounts follow these books.
    pub fn replace_quotes<'info>(
        ctx: Context<'info, Trade<'info>>,
        market: u8,
        quotes: Vec<Quote>,
    ) -> Result<()> {
        let a = ctx.accounts;
        let c = &a.config;
        a.perp.can_trade(a.signer.key())?;
        let i = usize::from(market);
        require!(
            i < MARKETS && quotes.len() <= usize::from(MAX_QUOTES),
            E::Parameter
        );
        let t = now()?;
        let r = risk!(a);
        let key = a.perp.key();
        require!(!c.paused, E::Paused);
        settle_all_funding(&mut a.perp, &r)?;
        let mut remaining = ctx.remaining_accounts;
        let cross_market_cost = other_book_cost(
            [&a.market0, &a.market1, &a.market2],
            &a.perp,
            Some(i),
            c.ex.maker_fee_ppm,
            &mut remaining,
        )?;
        let m = markets!(a).into_iter().nth(i).unwrap();
        require_keys_eq!(a.book.key(), m.book, E::Parameter);
        require!(m.active, E::Paused);
        m.fresh(c)?;
        let mut book = a.book.load_mut()?;
        let cost = |book: &OrderBook| {
            cross_market_cost + book_cost(book, key, r.mark[i], c.ex.maker_fee_ppm)
        };
        let im_before = initial_margin(&a.perp, &r, cost(&book));
        engine::cancel_all(&mut book, m, key, &mut a.perp);
        for q in quotes {
            checked_tick(m, q.price, q.base)?;
            require!(
                notional(q.base, q.price) >= u128::from(c.ex.min_order_notional),
                E::MinNotional
            );
            let buy = q.side == Side::Buy;
            let opposite = book.best_price(!buy);
            if opposite > 0
                && (if buy {
                    q.price >= opposite
                } else {
                    q.price <= opposite
                })
            {
                continue;
            }
            let spec = Spec {
                side: q.side,
                price: q.price,
                base: q.base,
                tif: Tif::Alo,
                reduce_only: false,
                client_id: 0,
            };
            execute(&mut book, m, c, &r, key, &mut a.perp, &mut [], spec, t)?;
        }
        let after_cost = cost(&book);
        drop(book);
        margin_check(&a.perp, &r, im_before, after_cost)?;
        balanced_oi(m)
    }

    // ---------- trigger orders (TP/SL) ----------

    #[allow(clippy::too_many_arguments)]
    pub fn place_trigger(
        ctx: Context<Manage>,
        market: u8,
        side: Side,
        kind: TriggerKind,
        trigger_price: u64,
        size: u64,
        limit_price: u64,
    ) -> Result<()> {
        let a = ctx.accounts;
        a.perp.can_trade(a.signer.key())?;
        let i = usize::from(market);
        require!(i < MARKETS && trigger_price > 0, E::Parameter);
        let m = [&a.market0, &a.market1, &a.market2][i];
        require!(
            size.is_multiple_of(m.lot) && limit_price.is_multiple_of(m.tick),
            E::Tick
        );
        let t = Trigger {
            active: true,
            market,
            kind,
            side,
            trigger_price,
            limit_price,
            size,
        };
        require!(
            m.mark_price > 0 && !fires(&t, m.mark_price),
            E::TriggerImmediate
        );
        let slot = a
            .perp
            .triggers
            .iter()
            .position(|x| !x.active)
            .ok_or(E::TriggerFull)?;
        a.perp.triggers[slot] = t;
        record("place_trigger", a.perp.key(), slot as u64);
        Ok(())
    }
    pub fn cancel_trigger(ctx: Context<Manage>, slot: u8) -> Result<()> {
        let a = ctx.accounts;
        a.perp.can_trade(a.signer.key())?;
        require!(usize::from(slot) < TRIGGERS, E::Parameter);
        a.perp.triggers[usize::from(slot)].active = false;
        Ok(())
    }
    /// Permissionless (keeper). Fires on mark price, then trades reduce-only.
    pub fn execute_trigger<'info>(
        ctx: Context<'info, Trade<'info>>,
        market: u8,
        slot: u8,
    ) -> Result<()> {
        let a = ctx.accounts;
        let c = &a.config;
        let s = usize::from(slot);
        require!(s < TRIGGERS, E::Parameter);
        let tr = a.perp.triggers[s];
        require!(tr.active && tr.market == market, E::NotTriggered);
        let i = usize::from(market);
        let t = now()?;
        let r = risk!(a);
        let key = a.perp.key();
        let mut makers = load_makers(ctx.remaining_accounts, key)?;
        let m = markets!(a).into_iter().nth(i).unwrap();
        require_keys_eq!(a.book.key(), m.book, E::Parameter);
        m.fresh(c)?;
        require!(fires(&tr, m.mark_price), E::NotTriggered);
        a.perp.triggers[s].active = false;
        let buy = tr.side == Side::Buy;
        let open = reducible(&a.perp, i, buy);
        if open == 0 {
            return balanced_oi(m);
        }
        let size = if tr.size == 0 {
            open
        } else {
            tr.size.min(open)
        };
        settle_all_funding(&mut a.perp, &r)?;
        let (price, tif) = if tr.limit_price > 0 {
            (tr.limit_price, Tif::Gtc)
        } else {
            let band = u128::from(m.mark_price) * u128::from(c.ex.trigger_slippage_ppm) / PPM;
            let p = if buy {
                u128::from(m.mark_price) + band
            } else {
                u128::from(m.mark_price) - band
            };
            (round_tick(p, m.tick, buy), Tif::Ioc)
        };
        let mut book = a.book.load_mut()?;
        let spec = Spec {
            side: tr.side,
            price,
            base: size,
            tif,
            reduce_only: true,
            client_id: 0,
        };
        execute(&mut book, m, c, &r, key, &mut a.perp, &mut makers, spec, t)?;
        drop(book);
        save_makers(&makers)?;
        record("execute_trigger", key, size);
        balanced_oi(m)
    }

    // ---------- liquidation ----------

    /// Permissionless. Below maintenance margin: cancel the account's orders in this market and send
    /// a reduce-only market order into the book (20% at a time for large positions).
    pub fn liquidate<'info>(ctx: Context<'info, Trade<'info>>, market: u8) -> Result<()> {
        let a = ctx.accounts;
        let c = &a.config;
        let i = usize::from(market);
        require!(i < MARKETS, E::Parameter);
        let t = now()?;
        let r = risk!(a);
        let key = a.perp.key();
        require_fresh(&a.perp, [&a.market0, &a.market1, &a.market2], c)?;
        settle_all_funding(&mut a.perp, &r)?;
        let eq = equity(&a.perp, &r);
        let mm = maintenance_margin(&a.perp, &r);
        require!(eq < mm, E::Healthy);
        let mut makers = load_makers(ctx.remaining_accounts, key)?;
        let m = markets!(a).into_iter().nth(i).unwrap();
        require_keys_eq!(a.book.key(), m.book, E::Parameter);
        m.fresh(c)?;
        let mut book = a.book.load_mut()?;
        engine::cancel_all(&mut book, m, key, &mut a.perp);
        let pos = a.perp.positions[i].base;
        if pos != 0 {
            let open = pos.unsigned_abs();
            let mut size = open;
            if notional(open, m.mark_price) > u128::from(c.ex.partial_liq_notional)
                && t - a.perp.last_partial_liq >= i64::from(c.ex.partial_liq_cooldown_secs)
            {
                size = (portion(open, c.ex.partial_liq_ppm)? / m.lot * m.lot).clamp(m.lot, open);
                a.perp.last_partial_liq = t;
            }
            let buy = pos < 0;
            let band = u128::from(m.mark_price) * u128::from(c.ex.liq_slippage_ppm) / PPM;
            let p = if buy {
                u128::from(m.mark_price) + band
            } else {
                u128::from(m.mark_price) - band
            };
            let spec = Spec {
                side: Side::from_bid(buy),
                price: round_tick(p, m.tick, buy),
                base: size,
                tif: Tif::Ioc,
                reduce_only: true,
                client_id: 0,
            };
            let out = execute(&mut book, m, c, &r, key, &mut a.perp, &mut makers, spec, t)?;
            emit!(LiquidationEvent {
                account: key,
                market,
                base: out.filled,
                backstop: false,
                equity: eq as i64,
                maintenance: mm as i64
            });
        }
        drop(book);
        save_makers(&makers)?;
        balanced_oi(m)
    }
    /// Permissionless. Below 2/3 of maintenance margin with no resting orders, every position and the
    /// remaining collateral move to the LP liquidity account at mark. Bad debt is covered by the
    /// insurance fund first, then by the liquidity account.
    pub fn backstop_liquidate(ctx: Context<Backstop>) -> Result<()> {
        let a = ctx.accounts;
        let c = &a.config;
        require!(!a.perp.is_liquidity && a.perp.open_orders == 0, E::Locked);
        require_fresh(&a.perp, [&a.market0, &a.market1, &a.market2], c)?;
        let r = risk!(a);
        settle_all_funding(&mut a.perp, &r)?;
        settle_all_funding(&mut a.liquidity, &r)?;
        let eq = equity(&a.perp, &r);
        let mm = maintenance_margin(&a.perp, &r);
        require!(
            eq * 1_000_000 < mm * i128::from(c.ex.backstop_ppm),
            E::Healthy
        );
        let key = a.perp.key();
        for m in markets!(a) {
            let i = m.index as usize;
            let pos = a.perp.positions[i].base;
            if pos == 0 {
                continue;
            }
            let size = pos.unsigned_abs();
            let mark = m.mark_price;
            fill_account(&mut a.perp, m, pos < 0, size, mark, 0)?;
            fill_account(&mut a.liquidity, m, pos > 0, size, mark, 0)?;
            emit!(LiquidationEvent {
                account: key,
                market: m.index,
                base: size,
                backstop: true,
                equity: eq as i64,
                maintenance: mm as i64
            });
        }
        let left = i128::from(a.perp.collateral);
        let l = &mut a.liquidity;
        if left >= 0 {
            l.collateral = i64_of(i128::from(l.collateral) + left)?;
        } else {
            allocate_loss(&mut a.pool, l, a.perp.collateral.unsigned_abs())?;
        }
        a.perp.collateral = 0;
        a.perp.triggers = [Trigger::default(); TRIGGERS];
        for market in markets!(a) {
            balanced_oi(market)?;
        }
        Ok(())
    }
}
