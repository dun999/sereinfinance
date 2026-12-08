use crate::{error::ProtocolError as E, math::*};
use anchor_lang::prelude::*;

// Anchor IDLs require fixed-width integer types. Keep usize dimensions for Rust arrays.
pub mod dimensions {
    use super::*;
    #[constant]
    pub const MARKETS: u8 = 3;
    #[constant]
    pub const SLEEVES: u8 = 3;
    #[constant]
    pub const BOOK_DEPTH: u8 = 48;
    #[constant]
    pub const FILL_LOG: u8 = 24;
    #[constant]
    pub const TRIGGERS: u8 = 8;
}
pub const MARKETS: usize = dimensions::MARKETS as usize;
pub const SLEEVES: usize = dimensions::SLEEVES as usize;
pub const BOOK_DEPTH: usize = dimensions::BOOK_DEPTH as usize;
pub const FILL_LOG: usize = dimensions::FILL_LOG as usize;
pub const TRIGGERS: usize = dimensions::TRIGGERS as usize;
#[constant]
pub const MAX_QUOTES: u8 = 24;
#[constant]
pub const MAX_FILLS: u8 = 16;
#[constant]
pub const MAX_OPEN_ORDERS: u16 = 40;
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Default, InitSpace)]
pub enum Side {
    #[default]
    Buy,
    Sell,
}

impl Side {
    pub fn from_bid(bid: bool) -> Self {
        if bid {
            Self::Buy
        } else {
            Self::Sell
        }
    }
    pub fn opposite(self) -> Self {
        match self {
            Self::Buy => Self::Sell,
            Self::Sell => Self::Buy,
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum Tif {
    Gtc,
    Ioc,
    Alo,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Default, InitSpace)]
pub enum TriggerKind {
    #[default]
    TakeProfit,
    StopLoss,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum OrderEventKind {
    Placed,
    Cancelled,
    Expired,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct Params {
    pub keeper: Pubkey,
    pub time_scale: u32,
    pub faucet_cap: u64,
    pub max_oracle_age_secs: u32,
    pub paused: bool,
}
impl Params {
    pub fn defaults(keeper: Pubkey) -> Self {
        Self {
            keeper,
            time_scale: 1,
            faucet_cap: 25_000_000_000,
            max_oracle_age_secs: 120,
            paused: false,
        }
    }
}

/// Exchange parameters. Defaults follow Hyperliquid where it publishes a number.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace)]
pub struct ExchangeParams {
    pub taker_fee_ppm: u32,
    pub maker_fee_ppm: u32,
    pub lp_fee_share_ppm: u32,
    pub max_conf_ppm: u32,
    pub max_mark_deviation_ppm: u32,
    pub funding_interval_secs: u32,
    pub funding_cap_ppb_hour: u32,
    pub interest_ppb_8h: u32,
    pub premium_clamp_ppb: u32,
    pub min_sample_secs: u32,
    pub liq_slippage_ppm: u32,
    pub partial_liq_notional: u64,
    pub partial_liq_ppm: u32,
    pub partial_liq_cooldown_secs: u32,
    pub backstop_ppm: u32,
    pub min_order_notional: u64,
    pub trigger_slippage_ppm: u32,
    pub min_credit_liquidity_ppm: u32,
}
impl ExchangeParams {
    pub fn defaults() -> Self {
        Self {
            taker_fee_ppm: 450,
            maker_fee_ppm: 150,
            lp_fee_share_ppm: 800_000,
            max_conf_ppm: 20_000,
            max_mark_deviation_ppm: 20_000,
            funding_interval_secs: 3_600,
            funding_cap_ppb_hour: 5_000_000,
            interest_ppb_8h: 100_000,
            premium_clamp_ppb: 500_000,
            min_sample_secs: 5,
            liq_slippage_ppm: 50_000,
            partial_liq_notional: 100_000_000_000,
            partial_liq_ppm: 200_000,
            partial_liq_cooldown_secs: 30,
            backstop_ppm: 666_667,
            min_order_notional: 10_000_000,
            trigger_slippage_ppm: 100_000,
            min_credit_liquidity_ppm: 500_000,
        }
    }
    pub fn validate(&self) -> Result<()> {
        let ppm = [
            self.taker_fee_ppm,
            self.maker_fee_ppm,
            self.lp_fee_share_ppm,
            self.max_conf_ppm,
            self.max_mark_deviation_ppm,
            self.liq_slippage_ppm,
            self.partial_liq_ppm,
            self.backstop_ppm,
            self.trigger_slippage_ppm,
            self.min_credit_liquidity_ppm,
        ];
        require!(
            ppm.iter().all(|&v| v <= 1_000_000)
                && self.taker_fee_ppm <= 10_000
                && self.maker_fee_ppm <= self.taker_fee_ppm
                && self.funding_interval_secs >= 60
                && self.partial_liq_ppm > 0
                && self.liq_slippage_ppm < 1_000_000
                && self.trigger_slippage_ppm < 1_000_000,
            E::Parameter
        );
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub usdc_mint: Pubkey,
    pub lp_mint: Pubkey,
    pub haircut_ppm: u32,
    pub lp_hurdle_ppm: u32,
    pub premium_ppm: u32,
    pub lp_premium_share_ppm: u32,
    pub time_scale: u32,
    pub faucet_cap: u64,
    pub max_oracle_age_secs: u32,
    pub paused: bool,
    pub ex: ExchangeParams,
    pub bump: u8,
    pub authority_bump: u8,
    pub usdc_bump: u8,
    pub lp_mint_bump: u8,
    pub lp_vault_bump: u8,
    pub treasury_vault_bump: u8,
    pub clearing_vault_bump: u8,
    pub sleeve_vault_bumps: [u8; SLEEVES],
}
impl Config {
    pub fn apply(&mut self, p: Params) -> Result<()> {
        require!(
            p.keeper != Pubkey::default() && p.time_scale > 0 && p.max_oracle_age_secs > 0,
            E::Parameter
        );
        self.keeper = p.keeper;
        self.time_scale = p.time_scale;
        self.faucet_cap = p.faucet_cap;
        self.max_oracle_age_secs = p.max_oracle_age_secs;
        self.paused = p.paused;
        Ok(())
    }
    pub fn oracle_signer(&self, who: Pubkey) -> Result<()> {
        require!(who == self.admin || who == self.keeper, E::Unauthorized);
        Ok(())
    }
}

/// One yield source. On devnet each sleeve is a stand-in vault that accrues simple cash yield at the
/// sleeve's live APY from a funded reserve in the same vault. `value_wad` never exceeds the vault balance.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct Sleeve {
    pub weight_ppm: u32,
    pub apy_ppm: u32,
    pub floor_apy_ppm: u32,
    pub basis: u64,
    pub value_wad: u128,
}

#[account]
#[derive(InitSpace)]
pub struct Strategy {
    pub sleeves: [Sleeve; SLEEVES],
    pub total_shares: u128,
    pub total_principal_basis: u64,
    pub last_accrual: i64,
    pub bump: u8,
}
impl Strategy {
    pub fn accrue(&mut self, c: &Config, balances: [u64; SLEEVES]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        if now <= self.last_accrual {
            return Ok(());
        }
        let elapsed = u128::try_from(now - self.last_accrual).map_err(|_| error!(E::Math))?;
        let scaled = elapsed.checked_mul(c.time_scale.into()).ok_or(E::Math)?;
        for (s, balance) in self.sleeves.iter_mut().zip(balances) {
            let per_year = u128::from(s.basis)
                .checked_mul(cash_rate(s.apy_ppm)?)
                .ok_or(E::Math)?;
            let delta = mul_div(per_year, scaled, YEAR)?;
            let cap = u128::from(balance) * WAD;
            s.value_wad = s
                .value_wad
                .max(s.value_wad.checked_add(delta).ok_or(E::Math)?.min(cap));
        }
        self.last_accrual = now;
        emit!(Accrued {
            index: self.index(),
            timestamp: now
        });
        Ok(())
    }
    pub fn value_wad(&self) -> u128 {
        self.sleeves.iter().map(|s| s.value_wad).sum()
    }
    /// Value per share in WAD. Shares are issued 1:1 with base units at an index of WAD.
    pub fn index(&self) -> u128 {
        self.value_wad()
            .checked_div(self.total_shares)
            .unwrap_or(WAD)
    }
    pub fn blended_floor_ppm(&self) -> u32 {
        let w: u128 = self
            .sleeves
            .iter()
            .map(|s| u128::from(s.weight_ppm) * u128::from(s.floor_apy_ppm))
            .sum();
        (w / PPM) as u32
    }
}

#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub credit_principal_outstanding: u64,
    pub premium_outstanding: u64,
    pub total_premium_collected_lp: u64,
    pub total_premium_collected_protocol: u64,
    pub total_drawn: u64,
    pub total_repaid: u64,
    pub total_lp_deposited: u64,
    pub reserve_funded: u64,
    /// Net USDC moved from the LP vault to the LP-owned liquidity account.
    pub liquidity_allocated: i64,
    /// Bad-debt buffer, held in the clearing vault.
    pub insurance_fund: u64,
    pub total_fees_to_lp: u64,
    pub total_fees_to_insurance: u64,
    pub bad_debt_total: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct UserAccount {
    pub owner: Pubkey,
    pub principal_basis: u64,
    pub shares: u128,
    /// Deprecated. Retained for account layout compatibility. New draws write 2.
    pub policy: u8,
    pub horizon_months: u8,
    pub principal_outstanding: u64,
    pub premium_outstanding: u64,
    pub total_drawn: u64,
    pub yield_swept_total: u64,
    pub repaid_total: u64,
    pub last_sweep: i64,
    pub bump: u8,
}
impl UserAccount {
    pub fn debt(&self) -> Result<u64> {
        add(self.principal_outstanding, self.premium_outstanding)
    }
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub index: u8,
    #[max_len(16)]
    pub symbol: String,
    pub feed_id: [u8; 32],
    pub pyth: Pubkey,
    pub book: Pubkey,
    pub tick: u64,
    pub lot: u64,
    pub max_leverage: u8,
    pub mmr_ppm: u32,
    pub impact_notional: u64,
    pub max_oi_notional: u64,
    pub active: bool,
    pub oracle_price: u64,
    pub oracle_conf: u64,
    pub oracle_ts: i64,
    pub mark_price: u64,
    pub mark_ts: i64,
    pub ema_basis_num: i128,
    pub ema_basis_den: u128,
    pub ema_book_num: i128,
    pub ema_book_den: u128,
    pub ema_ts: i64,
    pub best_bid: u64,
    pub best_ask: u64,
    pub last_trade_price: u64,
    pub last_trade_ts: i64,
    pub long_oi: u64,
    pub short_oi: u64,
    pub cum_funding: i128,
    pub premium_sum: i64,
    pub premium_samples: u32,
    pub last_sample_ts: i64,
    pub last_funding_rate_ppb: i64,
    pub next_funding_ts: i64,
    pub fees_accrued: u64,
    pub volume: u64,
    pub bump: u8,
}
impl Market {
    pub fn fresh(&self, c: &Config) -> Result<()> {
        let age = Clock::get()?.unix_timestamp - self.oracle_ts;
        require!(
            self.oracle_price > 0 && self.mark_price > 0 && age <= i64::from(c.max_oracle_age_secs),
            E::Stale
        );
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct PerpPosition {
    /// Signed base size (e6). Positive is long.
    pub base: i64,
    /// Signed cost basis (USDC e6), same sign as base. Average entry = entry_quote / base.
    pub entry_quote: i64,
    pub funding_snapshot: i128,
    pub leverage: u8,
    pub open_bids: u64,
    pub open_asks: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct Trigger {
    pub active: bool,
    pub market: u8,
    pub kind: TriggerKind,
    /// Side of the closing order: SELL closes a long, BUY closes a short.
    pub side: Side,
    pub trigger_price: u64,
    /// Zero executes as a market order, otherwise a reduce-only limit order at this price.
    pub limit_price: u64,
    /// Zero closes the whole position at trigger time.
    pub size: u64,
}

#[account]
#[derive(InitSpace)]
pub struct PerpAccount {
    pub owner: Pubkey,
    pub delegate: Pubkey,
    /// Ledger balance in the clearing vault (USDC e6). Realized P&L, fees and funding settle here.
    pub collateral: i64,
    pub positions: [PerpPosition; MARKETS],
    pub triggers: [Trigger; TRIGGERS],
    pub open_orders: u16,
    pub realized_pnl: i64,
    pub fees_paid: i64,
    pub funding_paid: i64,
    pub volume: u64,
    pub last_partial_liq: i64,
    pub is_liquidity: bool,
    pub bump: u8,
}
impl PerpAccount {
    pub fn has_exposure(&self) -> bool {
        self.open_orders > 0 || self.positions.iter().any(|p| p.base != 0)
    }
    pub fn can_trade(&self, signer: Pubkey) -> Result<()> {
        require!(
            signer == self.owner || (self.delegate != Pubkey::default() && signer == self.delegate),
            E::Unauthorized
        );
        Ok(())
    }
}

#[zero_copy]
#[derive(Default)]
pub struct Order {
    /// The owner's PerpAccount address.
    pub owner: Pubkey,
    pub id: u64,
    pub price: u64,
    pub base: u64,
    pub client_id: u64,
    pub ts: i64,
    pub reduce_only: u8,
    pub _pad: [u8; 7],
}

#[zero_copy]
#[derive(Default)]
pub struct Fill {
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub price: u64,
    pub base: u64,
    pub ts: i64,
    pub taker_side: u8,
    pub _pad: [u8; 7],
}

/// Central limit order book for one market. Both sides are sorted best first, then by time.
#[account(zero_copy)]
pub struct OrderBook {
    pub market: Pubkey,
    pub seq: u64,
    pub bid_count: u32,
    pub ask_count: u32,
    pub fill_head: u32,
    pub fill_count: u32,
    pub bids: [Order; BOOK_DEPTH],
    pub asks: [Order; BOOK_DEPTH],
    pub fills: [Fill; FILL_LOG],
}
impl OrderBook {
    pub fn count(&self, bids: bool) -> usize {
        (if bids { self.bid_count } else { self.ask_count }) as usize
    }
    pub fn order(&self, bids: bool, i: usize) -> Order {
        if bids {
            self.bids[i]
        } else {
            self.asks[i]
        }
    }
    pub fn best(&self, bids: bool) -> Option<Order> {
        (self.count(bids) > 0).then(|| self.order(bids, 0))
    }
    pub fn best_price(&self, bids: bool) -> u64 {
        self.best(bids).map_or(0, |o| o.price)
    }
    pub fn set_base(&mut self, bids: bool, i: usize, base: u64) {
        if bids {
            self.bids[i].base = base
        } else {
            self.asks[i].base = base
        }
    }
    pub fn remove(&mut self, bids: bool, i: usize) -> Order {
        let n = self.count(bids);
        let side = if bids { &mut self.bids } else { &mut self.asks };
        let o = side[i];
        side.copy_within(i + 1..n, i);
        side[n - 1] = Order::default();
        if bids {
            self.bid_count -= 1
        } else {
            self.ask_count -= 1
        }
        o
    }
    pub fn insert(&mut self, bids: bool, o: Order) -> Result<()> {
        let n = self.count(bids);
        require!(n < BOOK_DEPTH, E::BookFull);
        let side = if bids { &mut self.bids } else { &mut self.asks };
        // Price priority, then time: insert after every order at an equal or better price.
        let at = side[..n]
            .iter()
            .position(|x| {
                if bids {
                    x.price < o.price
                } else {
                    x.price > o.price
                }
            })
            .unwrap_or(n);
        side.copy_within(at..n, at + 1);
        side[at] = o;
        if bids {
            self.bid_count += 1
        } else {
            self.ask_count += 1
        }
        Ok(())
    }
    pub fn find(&self, id: u64) -> Option<(bool, usize)> {
        for bids in [true, false] {
            if let Some(i) = (0..self.count(bids)).find(|&i| self.order(bids, i).id == id) {
                return Some((bids, i));
            }
        }
        None
    }
    pub fn log(&mut self, f: Fill) {
        self.fills[self.fill_head as usize] = f;
        self.fill_head = (self.fill_head + 1) % FILL_LOG as u32;
        self.fill_count = (self.fill_count + 1).min(FILL_LOG as u32);
    }
}

#[event]
pub struct Accrued {
    pub index: u128,
    pub timestamp: i64,
}
#[event]
pub struct Action {
    pub action: String,
    pub subject: Pubkey,
    pub amount: u64,
}
pub fn record(action: &str, subject: Pubkey, amount: u64) {
    emit!(Action {
        action: action.to_string(),
        subject,
        amount
    });
}
#[event]
pub struct Repayment {
    pub owner: Pubkey,
    pub principal: u64,
    pub lp_premium: u64,
    pub treasury_premium: u64,
    pub remaining: u64,
}
#[event]
pub struct FillEvent {
    pub market: u8,
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub maker_order: u64,
    pub taker_side: Side,
    pub price: u64,
    pub base: u64,
    pub maker_fee: u64,
    pub taker_fee: u64,
    pub ts: i64,
}
#[event]
pub struct OrderEvent {
    pub market: u8,
    pub owner: Pubkey,
    pub id: u64,
    pub side: Side,
    pub price: u64,
    pub base: u64,
    pub kind: OrderEventKind,
}
#[event]
pub struct FundingEvent {
    pub market: u8,
    pub rate_ppb: i64,
    pub oracle_price: u64,
    pub cum_funding: i128,
    pub ts: i64,
}
#[event]
pub struct LiquidationEvent {
    pub account: Pubkey,
    pub market: u8,
    pub base: u64,
    pub backstop: bool,
    pub equity: i64,
    pub maintenance: i64,
}

#[cfg(test)]
mod layout_tests {
    use super::*;

    #[test]
    fn deployed_account_sizes() {
        // Changing these sizes breaks deployed devnet accounts and requires a migration.
        assert_eq!(8 + Config::INIT_SPACE, 259);
        assert_eq!(8 + Market::INIT_SPACE, 392);
        assert_eq!(8 + std::mem::size_of::<OrderBook>(), 10_048);
        assert_eq!(8 + PerpAccount::INIT_SPACE, 495);
        assert_eq!(8 + Pool::INIT_SPACE, 113);
        assert_eq!(8 + Strategy::INIT_SPACE, 149);
        assert_eq!(8 + UserAccount::INIT_SPACE, 115);
        #[cfg(feature = "phoenix")]
        assert_eq!(8 + crate::PhoenixSeat::INIT_SPACE, 81);
    }
}
