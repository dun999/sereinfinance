//! Yield strategy sleeves: how deposits, withdrawals and yield sweeps divide across vaults.
use crate::{error::ProtocolError as E, math::*, state::*};
use anchor_lang::prelude::*;

/// Split a deposit by target weight. Rounding remainder goes to sleeve 0.
pub fn split_by_weight(s: &Strategy, amount: u64) -> Result<[u64; SLEEVES]> {
    let mut out = [0u64; SLEEVES];
    for i in 1..SLEEVES {
        out[i] = portion(amount, s.sleeves[i].weight_ppm)?;
    }
    out[0] = amount - out[1..].iter().sum::<u64>();
    Ok(out)
}

/// The value of `shares`, redeemed pro rata from every sleeve.
pub fn redeem_shares(s: &Strategy, shares: u128) -> Result<[u64; SLEEVES]> {
    let mut out = [0u64; SLEEVES];
    if s.total_shares == 0 {
        return Ok(out);
    }
    for (o, sl) in out.iter_mut().zip(&s.sleeves) {
        *o = units(mul_div(sl.value_wad, shares, s.total_shares)? / WAD)?;
    }
    Ok(out)
}

/// Take `amount` of yield from the sleeves that earned it, pro rata to each sleeve's value above
/// its basis. Any rounding remainder comes from the sleeves with the most value left.
pub fn take_yield(s: &Strategy, amount: u64) -> Result<[u64; SLEEVES]> {
    let excess: [u128; SLEEVES] = s
        .sleeves
        .map(|sl| (sl.value_wad / WAD).saturating_sub(sl.basis.into()));
    let total: u128 = excess.iter().sum();
    let mut out = [0u64; SLEEVES];
    if total > 0 {
        for i in 0..SLEEVES {
            out[i] = units(mul_div(amount.into(), excess[i], total)?.min(excess[i]))?;
        }
    }
    let mut left = amount - out.iter().sum::<u64>();
    let mut order = [0usize, 1, 2];
    order.sort_by_key(|&i| std::cmp::Reverse(s.sleeves[i].value_wad));
    for i in order {
        let room = units(s.sleeves[i].value_wad / WAD)?.saturating_sub(out[i]);
        let t = left.min(room);
        out[i] += t;
        left -= t;
    }
    require!(left == 0, E::NothingToSweep);
    Ok(out)
}

/// Remove a withdrawing user's basis from the sleeves in proportion to each sleeve's basis.
pub fn reduce_basis(s: &mut Strategy, basis: u64) -> Result<()> {
    let total = s.total_principal_basis;
    if total == 0 || basis == 0 {
        return Ok(());
    }
    let mut cut = [0u64; SLEEVES];
    for i in 1..SLEEVES {
        cut[i] = units(mul_div(s.sleeves[i].basis.into(), basis.into(), total.into())?)?;
    }
    cut[0] = basis.saturating_sub(cut[1] + cut[2]);
    for (sl, c) in s.sleeves.iter_mut().zip(cut) {
        sl.basis = sl.basis.saturating_sub(c);
    }
    s.total_principal_basis = sub(total, basis)?;
    Ok(())
}
