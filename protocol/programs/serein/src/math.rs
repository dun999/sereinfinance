//! Amounts are SPL base units (6 decimals). Prices are USD e6. Base sizes are base-asset e6.
//! Rates and the strategy index use 12 decimals (WAD). Funding rates are parts per billion.
use crate::error::ProtocolError as E;
use anchor_lang::prelude::*;

pub const WAD: u128 = 1_000_000_000_000;
pub const PPM: u128 = 1_000_000;
pub const PPB: i128 = 1_000_000_000;
pub const E6: i128 = 1_000_000;
pub const YEAR: u128 = 31_557_600;
#[constant]
pub const MAX_HORIZON_MONTHS: u8 = 36;
/// Funding payment (USDC e6) = base_e6 × Δcum_funding / FUNDING_SCALE, where cum_funding sums rate_ppb × oracle_e6.
pub const FUNDING_SCALE: i128 = 1_000_000_000_000_000;

pub fn mul_div(a: u128, b: u128, d: u128) -> Result<u128> {
    a.checked_mul(b)
        .and_then(|n| n.checked_div(d))
        .ok_or_else(|| error!(E::Math))
}
pub fn ceil_mul_div(a: u128, b: u128, d: u128) -> Result<u128> {
    a.checked_mul(b)
        .and_then(|n| n.checked_div(d).map(|q| q + u128::from(n % d != 0)))
        .ok_or_else(|| error!(E::Math))
}
pub fn units(n: u128) -> Result<u64> {
    u64::try_from(n).map_err(|_| error!(E::Math))
}
pub fn i64_of(n: i128) -> Result<i64> {
    i64::try_from(n).map_err(|_| error!(E::Math))
}
pub fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or_else(|| error!(E::Math))
}
pub fn sub(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b).ok_or_else(|| error!(E::Math))
}
pub fn portion(n: u64, ppm: u32) -> Result<u64> {
    units(mul_div(n.into(), ppm.into(), PPM)?)
}
/// Quote value of a base size at a price, rounded down.
pub fn notional(base: u64, price: u64) -> u128 {
    u128::from(base) * u128::from(price) / 1_000_000
}
pub fn median3(a: i128, b: i128, c: i128) -> i128 {
    a.max(b).min(a.min(b).max(c))
}

/// e^(-x) for x in WAD, returned in WAD. Halve the argument until it is small, use the
/// alternating series, then square back. Saturates to zero for x >= 40.
pub fn exp_neg_wad(x: u128) -> u128 {
    if x == 0 {
        return WAD;
    }
    if x >= 40 * WAD {
        return 0;
    }
    let mut y = x;
    let mut k = 0u32;
    while y > WAD / 4 {
        y /= 2;
        k += 1;
    }
    // 1 - y + y²/2 - y³/6 + ... with y <= 1/4.
    let mut term = WAD;
    let mut sum = WAD as i128;
    for n in 1..=10u128 {
        term = term * y / WAD / n;
        if n % 2 == 1 {
            sum -= term as i128;
        } else {
            sum += term as i128;
        }
        if term == 0 {
            break;
        }
    }
    let mut r = sum.max(0) as u128;
    for _ in 0..k {
        r = r * r / WAD;
    }
    r
}

// ln(1+x) = 2 * atanh(x/(2+x)). Allowed APYs are in [0, 1], hence z <= 1/3.
pub fn cash_rate(apy_ppm: u32) -> Result<u128> {
    require!(u128::from(apy_ppm) <= PPM, E::Parameter);
    let x = u128::from(apy_ppm);
    let z = mul_div(x, WAD, 2 * PPM + x)?;
    let z2 = mul_div(z, z, WAD)?;
    let mut term = z;
    let mut sum = 0u128;
    for odd in (1..=31).step_by(2) {
        sum = sum.checked_add(term / odd).ok_or(E::Math)?;
        term = mul_div(term, z2, WAD)?;
        if term == 0 {
            break;
        }
    }
    sum.checked_mul(2).ok_or_else(|| error!(E::Math))
}

pub fn quote(
    principal: u64,
    months: u8,
    apy: u32,
    hurdle: u32,
    haircut: u32,
    premium: u32,
) -> Result<(u64, u64)> {
    require!(
        (1..=MAX_HORIZON_MONTHS).contains(&months)
            && [hurdle, haircut, premium]
                .iter()
                .all(|&v| u128::from(v) <= PPM),
        E::Parameter
    );
    let i = mul_div(hurdle.into(), WAD, 12 * PPM)?;
    // Summing the discounted monthly flows also handles a zero hurdle.
    let mut discount = WAD;
    let mut annuity = 0u128;
    for _ in 0..months {
        discount = mul_div(discount, WAD, WAD + i)?;
        annuity = annuity.checked_add(discount).ok_or(E::Math)?;
    }
    let factor = mul_div(cash_rate(apy)?, annuity, 12 * WAD)?;
    let pv = mul_div(principal.into(), factor, WAD)?;
    let budget = units(mul_div(pv, haircut.into(), PPM)?)?;
    Ok((
        budget,
        units(mul_div(budget.into(), PPM, PPM + u128::from(premium))?)?,
    ))
}

/// Months in WAD, or None when a positive debt has no finite yield recovery.
pub fn months_to_repay(debt: u64, principal: u64, apy_ppm: u32) -> Result<Option<u128>> {
    if debt == 0 {
        return Ok(Some(0));
    }
    let annual = mul_div(principal.into(), cash_rate(apy_ppm)?, 1)?;
    if annual == 0 {
        return Ok(None);
    }
    // Divide into integer and fractional parts to avoid an extra WAD in the numerator.
    let numerator = u128::from(debt) * 12 * WAD;
    let mut result = numerator / annual;
    let mut remainder = numerator % annual;
    for _ in 0..12 {
        remainder = remainder.checked_mul(10).ok_or(E::Math)?;
        result = result
            .checked_mul(10)
            .and_then(|n| n.checked_add(remainder / annual))
            .ok_or(E::Math)?;
        remainder %= annual;
    }
    Ok(Some(result))
}

/// Hyperliquid funding: F_8h = P + clamp(I - P, -c, +c), paid hourly at F_8h / 8, capped per hour.
/// Returns the hourly rate in ppb.
pub fn hourly_funding_ppb(
    avg_premium_ppb: i128,
    interest_ppb_8h: i128,
    clamp_ppb: i128,
    cap_ppb_hour: i128,
) -> i128 {
    let f8 = avg_premium_ppb + (interest_ppb_8h - avg_premium_ppb).clamp(-clamp_ppb, clamp_ppb);
    (f8 / 8).clamp(-cap_ppb_hour, cap_ppb_hour)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checked_arithmetic() {
        assert_eq!(i64_of(-7).unwrap(), -7);
        assert_eq!(i64_of(i64::MAX.into()).unwrap(), i64::MAX);
        assert!(i64_of(i128::from(i64::MAX) + 1).is_err());
        assert_eq!(add(2, 3).unwrap(), 5);
        assert!(add(u64::MAX, 1).is_err());
        assert_eq!(sub(5, 3).unwrap(), 2);
        assert!(sub(3, 5).is_err());
    }
    #[test]
    fn exp_neg_wad_golden_outputs() {
        // e^-0.25, e^-2 and e^-20: the series alone, and the halving and squaring path.
        assert_eq!(exp_neg_wad(WAD / 4), 778_800_783_072);
        assert_eq!(exp_neg_wad(2 * WAD), 135_335_283_236);
        assert_eq!(exp_neg_wad(20 * WAD), 2_061);
        assert_eq!(exp_neg_wad(40 * WAD - 1), 0);
    }
    #[test]
    fn model_snapshot() {
        for (n, b, c) in [
            (12, 432_220_000, 411_640_000),
            (24, 831_320_000, 791_730_000),
            (36, 1_199_830_000, 1_142_690_000),
        ] {
            let (budget, credit) =
                quote(20_000_000_000, n, 28_600, 80_000, 800_000, 50_000).unwrap();
            assert!(budget.abs_diff(b) < 10_000 && credit.abs_diff(c) < 10_000);
        }
        assert_eq!(months_to_repay(1, 0, 41_000).unwrap(), None);
        assert_eq!(months_to_repay(1, 20_000, 0).unwrap(), None);
        let months = months_to_repay(831_316_500, 20_000_000_000, 40_500)
            .unwrap()
            .unwrap();
        assert!((125 * WAD / 10..127 * WAD / 10).contains(&months));
    }
    #[test]
    fn flexible_horizon_quotes() {
        // Monthly yield is 20,000 USDC * ln(1.0286) / 12. Discount each flow by
        // (1 + 0.08 / 12)^month and apply the haircut and fee in base units.
        let mut previous = (0, 0);
        for (months, budget, credit) in [
            (1, 37_349_210, 35_570_676),
            (7, 256_307_169, 244_102_065),
            (30, 1_019_244_082, 970_708_649),
        ] {
            let q = quote(20_000_000_000, months, 28_600, 80_000, 800_000, 50_000).unwrap();
            assert_eq!(q, (budget, credit));
            assert!(q.0 > previous.0 && q.1 > previous.1);
            previous = q;
        }
        for months in [0, 37] {
            assert!(quote(20_000_000_000, months, 28_600, 80_000, 800_000, 50_000).is_err());
        }
    }
    #[test]
    fn exp_and_median() {
        assert_eq!(exp_neg_wad(0), WAD);
        // e^-1 = 0.36787944117
        assert!(exp_neg_wad(WAD).abs_diff(367_879_441_171) < 1_000);
        // e^-0.0666 (10 s on a 150 s EMA)
        assert!(exp_neg_wad(WAD / 15).abs_diff(935_506_985_031) < 1_000);
        assert!(exp_neg_wad(20 * WAD) < 3_000);
        assert_eq!(exp_neg_wad(50 * WAD), 0);
        assert_eq!(median3(3, 1, 2), 2);
        assert_eq!(median3(1, 2, 3), 2);
        assert_eq!(median3(5, 5, -1), 5);
    }
    #[test]
    fn hyperliquid_funding_example() {
        // Impact bid 10,100 over oracle 10,000: P = 1% = 10,000,000 ppb. F = 1% - 0.05% = 0.95%.
        let p = 10_000_000;
        let f8 = p + (100_000 - p).clamp(-500_000, 500_000);
        assert_eq!(f8, 9_500_000);
        assert_eq!(
            hourly_funding_ppb(p, 100_000, 500_000, 5_000_000),
            9_500_000 / 8
        );
        // A balanced book pays the 0.01% / 8 h interest component hourly.
        assert_eq!(hourly_funding_ppb(0, 100_000, 500_000, 5_000_000), 12_500);
        // Capped at 0.5% an hour.
        assert_eq!(
            hourly_funding_ppb(1_000_000_000, 100_000, 500_000, 5_000_000),
            5_000_000
        );
    }
}
