//! Yield strategy sleeves: how deposits, withdrawals and yield sweeps divide across vaults.
use crate::{error::ProtocolError as E, math::*, state::*};
use anchor_lang::prelude::*;

/// Split a deposit by target weight. Rounding remainder goes to sleeve 0.
pub fn split_by_weight(s: &Strategy, amount: u64) -> Result<[u64; SLEEVES]> {
    let mut out = [0u64; SLEEVES];
    for (o, sl) in out.iter_mut().zip(&s.sleeves).skip(1) {
        *o = portion(amount, sl.weight_ppm)?;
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
    for (c, sl) in cut.iter_mut().zip(&s.sleeves).skip(1) {
        *c = units(mul_div(sl.basis.into(), basis.into(), total.into())?)?;
    }
    cut[0] = basis.saturating_sub(cut[1] + cut[2]);
    for (sl, c) in s.sleeves.iter_mut().zip(cut) {
        sl.basis = sl.basis.saturating_sub(c);
    }
    s.total_principal_basis = sub(total, basis)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Values and bases in USDC base units; values carry a sub-unit remainder in WAD.
    fn strategy(weights: [u32; 3], values: [u64; 3], bases: [u64; 3], shares: u128) -> Strategy {
        let mut sleeves = [Sleeve::default(); SLEEVES];
        for i in 0..SLEEVES {
            sleeves[i].weight_ppm = weights[i];
            sleeves[i].value_wad = u128::from(values[i]) * WAD + 123;
            sleeves[i].basis = bases[i];
        }
        Strategy {
            sleeves,
            total_shares: shares,
            total_principal_basis: bases.iter().sum(),
            last_accrual: 0,
            bump: 0,
        }
    }

    #[test]
    fn deposit_splits_by_weight_with_the_remainder_in_sleeve_zero() {
        let s = strategy([500_000, 200_000, 300_000], [0; 3], [0; 3], 0);
        assert_eq!(
            split_by_weight(&s, 1_000_001).unwrap(),
            [500_001, 200_000, 300_000]
        );
        assert_eq!(split_by_weight(&s, 0).unwrap(), [0; 3]);
    }

    #[test]
    fn shares_redeem_pro_rata_rounded_down() {
        let s = strategy([0; 3], [5_000_000, 2_000_001, 3], [0; 3], 1_000);
        assert_eq!(redeem_shares(&s, 250).unwrap(), [1_250_000, 500_000, 0]);
        assert_eq!(redeem_shares(&s, 1_000).unwrap(), [5_000_000, 2_000_001, 3]);
        let empty = strategy([0; 3], [7, 7, 7], [0; 3], 0);
        assert_eq!(redeem_shares(&empty, 5).unwrap(), [0; 3]);
    }

    #[test]
    fn yield_comes_from_excess_then_the_largest_sleeves() {
        // Excess over basis is [10, 0, 20]. 25 splits 8 / 0 / 16 and the unit left over comes
        // from the sleeve with the most value.
        let s = strategy([0; 3], [110, 50, 40], [100, 50, 20], 0);
        assert_eq!(take_yield(&s, 25).unwrap(), [9, 0, 16]);
        // More than the excess: each sleeve gives its excess, then the largest gives the rest.
        assert_eq!(take_yield(&s, 40).unwrap(), [20, 0, 20]);
        // No excess at all: the largest sleeve gives everything it can, then the next.
        let flat = strategy([0; 3], [10, 30, 20], [10, 30, 20], 0);
        assert_eq!(take_yield(&flat, 35).unwrap(), [0, 30, 5]);
        // More than every sleeve holds.
        assert!(take_yield(&flat, 61).is_err());
    }

    #[test]
    fn withdrawn_basis_comes_out_in_proportion() {
        let mut s = strategy([0; 3], [0; 3], [500, 200, 300], 0);
        reduce_basis(&mut s, 101).unwrap();
        assert_eq!(s.sleeves.map(|x| x.basis), [449, 180, 270]);
        assert_eq!(s.total_principal_basis, 899);
        reduce_basis(&mut s, 0).unwrap();
        assert_eq!(s.total_principal_basis, 899);
        let mut empty = strategy([0; 3], [0; 3], [0; 3], 0);
        empty.sleeves[1].basis = 5;
        reduce_basis(&mut empty, 50).unwrap();
        assert_eq!(empty.sleeves[1].basis, 5);
    }
}
