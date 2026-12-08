//! Kani proofs for the pure arithmetic. Run from `protocol/`:
//! `cargo kani -p serein --lib` (CI: .github/workflows/deep-checks.yml).
//! The SAT encoding of 128-bit division is large, so operands that feed one are bounded per
//! harness (stated on each); the properties do not depend on operand size, so the bounded
//! proofs still cover every rounding and sign case.
use crate::{engine::*, math::*, state::*, vault::*};
// take_yield (three divisions by a variable divisor and a sort) does not finish in CBMC even at
// 8-bit bounds; exact-value unit tests and mutation testing cover it instead.

/// Ceiling and floor division differ by at most one, and only when there is a remainder.
#[kani::proof]
#[kani::solver(cadical)]
fn ceil_mul_div_is_floor_plus_remainder() {
    // a, b, d < 2^8.
    let (a, b, d): (u8, u8, u8) = (kani::any(), kani::any(), kani::any());
    kani::assume(d != 0);
    let (a, b, d) = (u128::from(a), u128::from(b), u128::from(d));
    let floor = mul_div(a, b, d).unwrap();
    let ceil = ceil_mul_div(a, b, d).unwrap();
    assert!(ceil == floor + u128::from((a * b) % d != 0));
}

/// A ppm share of an amount never exceeds it and never fails.
#[kani::proof]
#[kani::solver(cadical)]
fn portion_is_at_most_the_whole() {
    // n < 2^8; ppm over its whole valid range.
    let (n, ppm): (u8, u32) = (kani::any(), kani::any());
    kani::assume(u128::from(ppm) <= PPM);
    assert!(portion(n.into(), ppm).unwrap() <= u64::from(n));
}

#[kani::proof]
#[kani::solver(cadical)]
fn median3_is_an_input_between_min_and_max() {
    let (a, b, c): (i64, i64, i64) = (kani::any(), kani::any(), kani::any());
    let (a, b, c) = (i128::from(a), i128::from(b), i128::from(c));
    let m = median3(a, b, c);
    assert!(m == a || m == b || m == c);
    assert!(m >= a.min(b).min(c) && m <= a.max(b).max(c));
}

/// With nonnegative clamp and cap (validated in ExchangeParams), funding stays within the cap.
#[kani::proof]
#[kani::solver(cadical)]
fn hourly_funding_is_within_the_cap() {
    let (premium, interest): (i64, i64) = (kani::any(), kani::any());
    let (clamp, cap): (u32, u32) = (kani::any(), kani::any());
    let rate = hourly_funding_ppb(premium.into(), interest.into(), clamp.into(), cap.into());
    assert!(rate.abs() <= i128::from(cap));
}

/// Funding owed rounds up and mark value rounds down, by less than one unit each, for any sign.
#[kani::proof]
#[kani::solver(cadical)]
fn valuation_rounds_against_the_account() {
    // base, delta and mark < 2^7 in magnitude; enough for every sign and remainder case.
    let (base, delta, mark): (i8, i8, u8) = (kani::any(), kani::any(), kani::any());
    let (base, delta, mark) = (i64::from(base), i64::from(delta), u64::from(mark));
    let p = PerpPosition {
        base,
        entry_quote: 0,
        funding_snapshot: 0,
        ..Default::default()
    };
    let exact_owed = i128::from(base) * i128::from(delta);
    let owed = pending_funding(&p, delta.into());
    assert!(
        owed * FUNDING_SCALE >= exact_owed && owed * FUNDING_SCALE - exact_owed < FUNDING_SCALE
    );
    let exact_value = i128::from(base) * i128::from(mark);
    let value = upnl(&p, mark);
    assert!(value * E6 <= exact_value && exact_value - value * E6 < E6);
}

fn strategy(weights: [u32; SLEEVES], values: [u64; SLEEVES], bases: [u64; SLEEVES]) -> Strategy {
    let mut sleeves = [Sleeve::default(); SLEEVES];
    for i in 0..SLEEVES {
        sleeves[i].weight_ppm = weights[i];
        sleeves[i].value_wad = u128::from(values[i]) * WAD;
        sleeves[i].basis = bases[i];
    }
    Strategy {
        sleeves,
        total_shares: 0,
        total_principal_basis: 0,
        last_accrual: 0,
        bump: 0,
    }
}

/// A deposit splits exactly when the other sleeves' weights leave room for sleeve 0.
#[kani::proof]
#[kani::solver(cadical)]
fn split_by_weight_sums_to_the_deposit() {
    let weights: [u32; SLEEVES] = kani::any();
    kani::assume(weights[1..].iter().map(|&w| u128::from(w)).sum::<u128>() <= PPM);
    // amount < 2^8; weights over their whole valid range.
    let amount = u64::from(kani::any::<u8>());
    let parts = split_by_weight(&strategy(weights, [0; SLEEVES], [0; SLEEVES]), amount).unwrap();
    assert!(parts.iter().map(|&x| u128::from(x)).sum::<u128>() == u128::from(amount));
}
