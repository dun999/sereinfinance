//! Exchange core: cross-margin math, fills, order matching, mark price and funding.
//! Mechanics follow Hyperliquid's published rules (see README).
use crate::{error::ProtocolError as E, math::*, state::*};
use anchor_lang::prelude::*;

/// Mark, maintenance rate, leverage cap and cumulative funding of every market.
#[derive(Clone, Copy)]
pub struct Risk {
    pub mark: [u64; MARKETS],
    pub mmr: [u32; MARKETS],
    pub max_lev: [u8; MARKETS],
    pub cum: [i128; MARKETS],
}
impl Risk {
    pub fn of(ms: [&Market; MARKETS]) -> Self {
        Self {
            mark: ms.map(|m| m.mark_price),
            mmr: ms.map(|m| m.mmr_ppm),
            max_lev: ms.map(|m| m.max_leverage),
            cum: ms.map(|m| m.cum_funding),
        }
    }
}

pub fn leverage(p: &PerpPosition, max: u8) -> i128 {
    i128::from(if p.leverage == 0 { max } else { p.leverage.min(max) }.max(1))
}
pub fn pending_funding(p: &PerpPosition, cum: i128) -> i128 {
    i128::from(p.base) * (cum - p.funding_snapshot) / FUNDING_SCALE
}
pub fn upnl(p: &PerpPosition, mark: u64) -> i128 {
    i128::from(p.base) * i128::from(mark) / E6 - i128::from(p.entry_quote)
}
pub fn equity(a: &PerpAccount, r: &Risk) -> i128 {
    let mut e = i128::from(a.collateral);
    for (i, p) in a.positions.iter().enumerate() {
        e += upnl(p, r.mark[i]) - pending_funding(p, r.cum[i]);
    }
    e
}
/// Initial margin covering positions plus resting orders on their worse side.
pub fn initial_margin(a: &PerpAccount, r: &Risk) -> i128 {
    let mut im = 0;
    for (i, p) in a.positions.iter().enumerate() {
        let b = i128::from(p.base);
        let worst = (b + i128::from(p.open_bids))
            .abs()
            .max((b - i128::from(p.open_asks)).abs());
        im += worst * i128::from(r.mark[i]) / E6 / leverage(p, r.max_lev[i]);
    }
    im
}
pub fn maintenance_margin(a: &PerpAccount, r: &Risk) -> i128 {
    a.positions
        .iter()
        .enumerate()
        .map(|(i, p)| {
            i128::from(p.base).abs() * i128::from(r.mark[i]) / E6 * i128::from(r.mmr[i]) / 1_000_000
        })
        .sum()
}
pub fn position_notional(a: &PerpAccount, r: &Risk) -> i128 {
    a.positions
        .iter()
        .enumerate()
        .map(|(i, p)| i128::from(p.base).abs() * i128::from(r.mark[i]) / E6)
        .sum()
}
/// Hyperliquid's transfer rule: keep max(initial margin, 10% of position value).
pub fn transfer_margin(a: &PerpAccount, r: &Risk) -> i128 {
    initial_margin(a, r).max(position_notional(a, r) / 10)
}

pub fn settle_funding(a: &mut PerpAccount, i: usize, cum: i128) -> Result<()> {
    let owed = pending_funding(&a.positions[i], cum);
    a.collateral = i64_of(i128::from(a.collateral) - owed)?;
    a.funding_paid = i64_of(i128::from(a.funding_paid) + owed)?;
    a.positions[i].funding_snapshot = cum;
    Ok(())
}
pub fn settle_all_funding(a: &mut PerpAccount, r: &Risk) -> Result<()> {
    for i in 0..MARKETS {
        settle_funding(a, i, r.cum[i])?;
    }
    Ok(())
}

/// Every market where the account holds a position must have a fresh oracle.
pub fn require_fresh(a: &PerpAccount, ms: [&Market; MARKETS], c: &Config) -> Result<()> {
    for (i, m) in ms.iter().enumerate() {
        if a.positions[i].base != 0 {
            m.fresh(c)?;
        }
    }
    Ok(())
}

/// Base that an order on `buy` side can close without flipping.
pub fn reducible(a: &PerpAccount, i: usize, buy: bool) -> u64 {
    let b = a.positions[i].base;
    if buy {
        if b < 0 { b.unsigned_abs() } else { 0 }
    } else if b > 0 {
        b.unsigned_abs()
    } else {
        0
    }
}

/// Apply one side of a trade at `price`. Realizes P&L on reductions, charges the fee to collateral
/// and books it to the market, keeps open interest in sync. Returns the fee.
pub fn fill_account(
    a: &mut PerpAccount,
    m: &mut Market,
    buy: bool,
    base: u64,
    price: u64,
    fee_ppm: u32,
) -> Result<u64> {
    let i = m.index as usize;
    settle_funding(a, i, m.cum_funding)?;
    let before = a.positions[i].base;
    let size = i128::from(base);
    let quote = size * i128::from(price) / E6;
    let dir: i128 = if buy { 1 } else { -1 };
    {
        let p = &mut a.positions[i];
        let b = i128::from(p.base);
        if b == 0 || (b > 0) == buy {
            p.base = i64_of(b + dir * size)?;
            p.entry_quote = i64_of(i128::from(p.entry_quote) + dir * quote)?;
        } else {
            let open = b.abs();
            let closing = size.min(open);
            let entry_close = i128::from(p.entry_quote) * closing / open;
            let exit = closing * i128::from(price) / E6;
            let realized = if b > 0 { exit - entry_close } else { -exit - entry_close };
            a.collateral = i64_of(i128::from(a.collateral) + realized)?;
            a.realized_pnl = i64_of(i128::from(a.realized_pnl) + realized)?;
            let p = &mut a.positions[i];
            p.entry_quote = i64_of(i128::from(p.entry_quote) - entry_close)?;
            p.base = i64_of(b - b.signum() * closing)?;
            if size > closing {
                let rest = size - closing;
                p.base = i64_of(dir * rest)?;
                p.entry_quote = i64_of(dir * rest * i128::from(price) / E6)?;
            }
            if p.base == 0 {
                p.entry_quote = 0;
            }
        }
    }
    let fee = units(ceil_mul_div(quote as u128, fee_ppm.into(), PPM)?)?;
    a.collateral = i64_of(i128::from(a.collateral) - i128::from(fee))?;
    a.fees_paid = i64_of(i128::from(a.fees_paid) + i128::from(fee))?;
    a.volume = add(a.volume, quote as u64)?;
    m.fees_accrued = add(m.fees_accrued, fee)?;
    let after = a.positions[i].base;
    let long = |x: i64| x.max(0).unsigned_abs();
    let short = |x: i64| x.min(0).unsigned_abs();
    m.long_oi = add(sub(m.long_oi, long(before))?, long(after))?;
    m.short_oi = add(sub(m.short_oi, short(before))?, short(after))?;
    Ok(fee)
}

fn reserve(a: &mut PerpAccount, i: usize, bids: bool, base: u64) -> Result<()> {
    let p = &mut a.positions[i];
    if bids {
        p.open_bids = add(p.open_bids, base)?
    } else {
        p.open_asks = add(p.open_asks, base)?
    }
    Ok(())
}
/// Release reserved size. `closed` also drops the open order count.
pub fn release(a: &mut PerpAccount, i: usize, bids: bool, base: u64, closed: bool) {
    let p = &mut a.positions[i];
    if bids {
        p.open_bids = p.open_bids.saturating_sub(base)
    } else {
        p.open_asks = p.open_asks.saturating_sub(base)
    }
    if closed {
        a.open_orders = a.open_orders.saturating_sub(1);
    }
}

pub struct Spec {
    pub buy: bool,
    pub price: u64,
    pub base: u64,
    pub tif: u8,
    pub reduce_only: bool,
    pub client_id: u64,
}
#[derive(Default)]
pub struct Outcome {
    pub filled: u64,
    pub rested: u64,
    pub id: u64,
}

fn crosses(book: &OrderBook, s: &Spec) -> bool {
    book.best(!s.buy)
        .is_some_and(|o| if s.buy { o.price <= s.price } else { o.price >= s.price })
}

/// Load maker accounts from `remaining_accounts`, in order. Rejects the taker and repeats.
pub fn load_makers<'info>(
    infos: &'info [AccountInfo<'info>],
    taker: Pubkey,
) -> Result<Vec<Box<Account<'info, PerpAccount>>>> {
    let mut v: Vec<Box<Account<'info, PerpAccount>>> = Vec::with_capacity(infos.len());
    for info in infos {
        require!(
            info.is_writable && info.key() != taker && v.iter().all(|a| a.key() != info.key()),
            E::Maker
        );
        v.push(Box::new(Account::try_from(info)?));
    }
    Ok(v)
}
pub fn save_makers(makers: &[Box<Account<PerpAccount>>]) -> Result<()> {
    for m in makers {
        m.exit(&crate::ID)?;
    }
    Ok(())
}

/// Match a taker order against the book with price-time priority, then rest, cancel or reject
/// the remainder by time in force. Matching stops at the first maker whose account is missing.
#[allow(clippy::too_many_arguments)]
pub fn execute(
    book: &mut OrderBook,
    m: &mut Market,
    c: &Config,
    taker_key: Pubkey,
    taker: &mut PerpAccount,
    makers: &mut [Box<Account<PerpAccount>>],
    s: Spec,
    now: i64,
) -> Result<Outcome> {
    let i = m.index as usize;
    require!(s.tif <= TIF_ALO && s.price > 0, E::Parameter);
    let mut remaining = s.base;
    if s.reduce_only {
        remaining = remaining.min(reducible(taker, i, s.buy));
        require!(remaining > 0, E::ReduceOnly);
    }
    if s.tif == TIF_ALO {
        require!(!crosses(book, &s), E::WouldCross);
    }
    let maker_bids = !s.buy;
    let mut out = Outcome::default();
    let mut fills = 0;
    while remaining > 0 && fills < MAX_FILLS {
        let Some(o) = book.best(maker_bids) else { break };
        if !(if s.buy { o.price <= s.price } else { o.price >= s.price }) {
            break;
        }
        if o.owner == taker_key {
            // Self-trade prevention: expire the resting order and keep matching.
            book.remove(maker_bids, 0);
            release(taker, i, maker_bids, o.base, true);
            emit!(OrderEvent { market: m.index, owner: o.owner, id: o.id, side: if maker_bids { BUY } else { SELL }, price: o.price, base: o.base, kind: 2 });
            continue;
        }
        let Some(k) = makers.iter().position(|a| a.key() == o.owner) else { break };
        let maker = &mut makers[k];
        let mut size = remaining.min(o.base);
        if o.reduce_only != 0 {
            let can = reducible(maker, i, maker_bids);
            if can == 0 {
                book.remove(maker_bids, 0);
                release(maker, i, maker_bids, o.base, true);
                emit!(OrderEvent { market: m.index, owner: o.owner, id: o.id, side: if maker_bids { BUY } else { SELL }, price: o.price, base: o.base, kind: 1 });
                continue;
            }
            size = size.min(can);
        }
        let maker_fee = fill_account(maker, m, maker_bids, size, o.price, c.ex.maker_fee_ppm)?;
        let taker_fee = fill_account(taker, m, s.buy, size, o.price, c.ex.taker_fee_ppm)?;
        if size == o.base {
            book.remove(maker_bids, 0);
            release(maker, i, maker_bids, size, true);
        } else {
            book.set_base(maker_bids, 0, o.base - size);
            release(maker, i, maker_bids, size, false);
        }
        m.last_trade_price = o.price;
        m.last_trade_ts = now;
        m.volume = m.volume.saturating_add(notional(size, o.price) as u64);
        book.log(Fill {
            maker: o.owner,
            taker: taker_key,
            price: o.price,
            base: size,
            ts: now,
            taker_side: if s.buy { BUY } else { SELL },
            _pad: [0; 7],
        });
        emit!(FillEvent {
            market: m.index,
            maker: o.owner,
            taker: taker_key,
            maker_order: o.id,
            taker_side: if s.buy { BUY } else { SELL },
            price: o.price,
            base: size,
            maker_fee,
            taker_fee,
            ts: now
        });
        remaining -= size;
        out.filled += size;
        fills += 1;
    }
    let rest = remaining > 0 && (s.tif == TIF_GTC || s.tif == TIF_ALO) && !crosses(book, &s);
    if rest {
        require!(taker.open_orders < MAX_OPEN_ORDERS, E::TooManyOrders);
        book.seq += 1;
        out.id = book.seq;
        book.insert(
            s.buy,
            Order {
                owner: taker_key,
                id: out.id,
                price: s.price,
                base: remaining,
                client_id: s.client_id,
                ts: now,
                reduce_only: s.reduce_only as u8,
                _pad: [0; 7],
            },
        )?;
        reserve(taker, i, s.buy, remaining)?;
        taker.open_orders += 1;
        out.rested = remaining;
        emit!(OrderEvent { market: m.index, owner: taker_key, id: out.id, side: if s.buy { BUY } else { SELL }, price: s.price, base: remaining, kind: 0 });
    }
    m.best_bid = book.best_price(true);
    m.best_ask = book.best_price(false);
    Ok(out)
}

/// Remove every order of `owner` from the book, releasing reservations.
pub fn cancel_all(book: &mut OrderBook, m: &mut Market, owner_key: Pubkey, owner: &mut PerpAccount) -> u32 {
    let i = m.index as usize;
    let mut n = 0;
    for bids in [true, false] {
        let mut j = 0;
        while j < book.count(bids) {
            let o = book.order(bids, j);
            if o.owner == owner_key {
                book.remove(bids, j);
                release(owner, i, bids, o.base, true);
                emit!(OrderEvent { market: m.index, owner: owner_key, id: o.id, side: if bids { BUY } else { SELL }, price: o.price, base: o.base, kind: 1 });
                n += 1;
            } else {
                j += 1;
            }
        }
    }
    m.best_bid = book.best_price(true);
    m.best_ask = book.best_price(false);
    n
}

/// Average fill price for `target` USDC of notional on one side of the book, if it is deep enough.
pub fn impact_price(book: &OrderBook, bids: bool, target: u64) -> Option<u64> {
    let mut need = u128::from(target);
    let (mut base, mut quote) = (0u128, 0u128);
    for j in 0..book.count(bids) {
        let o = book.order(bids, j);
        let n = notional(o.base, o.price);
        if n >= need {
            base += need * 1_000_000 / u128::from(o.price);
            quote += need;
            need = 0;
            break;
        }
        base += u128::from(o.base);
        quote += n;
        need -= n;
    }
    (need == 0 && base > 0).then(|| (quote * 1_000_000 / base) as u64)
}

/// Time-weighted EMA: num = num·e^(−dt/τ) + sample·dt, den = den·e^(−dt/τ) + dt (dt in µs, capped).
fn ema(num: &mut i128, den: &mut u128, sample: i128, dt: u128, decay: u128) {
    let w = dt.min(600) * 1_000_000;
    *num = *num * decay as i128 / WAD as i128 + sample * w as i128;
    *den = *den * decay / WAD + w;
}

/// Hyperliquid mark: median(oracle + 150 s EMA of (mid − oracle), median(bid, ask, last), 30 s EMA of
/// that book median). Falls back to the oracle when a book side is empty. Clamped to the oracle band
/// because devnet books are thin. Also samples the funding premium from impact prices.
pub fn refresh_market(m: &mut Market, book: &OrderBook, c: &Config, now: i64) {
    let oracle = m.oracle_price;
    if oracle == 0 {
        return;
    }
    let (bid, ask) = (book.best_price(true), book.best_price(false));
    m.best_bid = bid;
    m.best_ask = ask;
    let two_sided = bid > 0 && ask > 0 && bid < ask;
    let mid = (i128::from(bid) + i128::from(ask)) / 2;
    let last = if m.last_trade_price > 0 { i128::from(m.last_trade_price) } else { mid };
    let book_median = median3(bid.into(), ask.into(), last);
    // The first sample seeds the averages; it must not carry a long gap's weight.
    let dt = if m.ema_ts == 0 { 1 } else { now - m.ema_ts };
    if two_sided && dt > 0 {
        let dt = dt as u128;
        let d150 = exp_neg_wad(dt * WAD / 150);
        let d30 = exp_neg_wad(dt * WAD / 30);
        ema(&mut m.ema_basis_num, &mut m.ema_basis_den, mid - i128::from(oracle), dt, d150);
        ema(&mut m.ema_book_num, &mut m.ema_book_den, book_median, dt, d30);
        m.ema_ts = now;
    }
    let o = i128::from(oracle);
    let mark = if two_sided && m.ema_basis_den > 0 && m.ema_book_den > 0 {
        let basis = m.ema_basis_num / m.ema_basis_den as i128;
        let book_ema = m.ema_book_num / m.ema_book_den as i128;
        median3(o + basis, book_median, book_ema)
    } else {
        o
    };
    let band = o * i128::from(c.ex.max_mark_deviation_ppm) / 1_000_000;
    m.mark_price = mark.clamp(o - band, o + band).max(1) as u64;
    m.mark_ts = now;

    if now - m.last_sample_ts >= i64::from(c.ex.min_sample_secs) {
        let ib = impact_price(book, true, m.impact_notional).map(i128::from);
        let ia = impact_price(book, false, m.impact_notional).map(i128::from);
        let up = ib.map_or(0, |p| (p - o).max(0));
        let down = ia.map_or(0, |p| (o - p).max(0));
        let premium = (up - down) * PPB / o;
        m.premium_sum = m.premium_sum.saturating_add(premium as i64);
        m.premium_samples += 1;
        m.last_sample_ts = now;
    }
}

/// Close the funding interval if due. Positive rates mean longs pay shorts, on oracle notional.
pub fn settle_market_funding(m: &mut Market, c: &Config, now: i64) -> bool {
    if m.next_funding_ts == 0 || now < m.next_funding_ts || m.oracle_price == 0 {
        return false;
    }
    let avg = if m.premium_samples > 0 {
        i128::from(m.premium_sum) / i128::from(m.premium_samples)
    } else {
        0
    };
    let hourly = hourly_funding_ppb(
        avg,
        c.ex.interest_ppb_8h.into(),
        c.ex.premium_clamp_ppb.into(),
        c.ex.funding_cap_ppb_hour.into(),
    );
    let interval = i64::from(c.ex.funding_interval_secs);
    let rate = hourly * i128::from(interval) / 3_600;
    m.cum_funding += rate * i128::from(m.oracle_price);
    m.last_funding_rate_ppb = hourly as i64;
    m.premium_sum = 0;
    m.premium_samples = 0;
    m.next_funding_ts = (now / interval + 1) * interval;
    emit!(FundingEvent {
        market: m.index,
        rate_ppb: hourly as i64,
        oracle_price: m.oracle_price,
        cum_funding: m.cum_funding,
        ts: now
    });
    true
}
