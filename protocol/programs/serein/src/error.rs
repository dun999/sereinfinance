use anchor_lang::prelude::*;
#[error_code]
pub enum ProtocolError {
    #[msg("Arithmetic out of range")]
    Math,
    #[msg("Invalid protocol parameter")]
    Parameter,
    #[msg("Unauthorized signer")]
    Unauthorized,
    #[msg("Amount is zero or outside allowed range")]
    Amount,
    #[msg("New risk is paused")]
    Paused,
    #[msg("Insufficient liquid tokens")]
    Liquidity,
    #[msg("Payback window is unavailable")]
    Policy,
    #[msg("Obligation exceeds funded yield budget")]
    Budget,
    #[msg("Oracle price is stale")]
    Stale,
    #[msg("Outstanding position, order, debt or unsettled balance")]
    Locked,
    #[msg("Account is above maintenance margin")]
    Healthy,
    #[msg("No redeemable yield to apply")]
    NothingToSweep,
    #[msg("Invalid Pyth price account")]
    Oracle,
    #[msg("Not enough margin for this order")]
    Margin,
    #[msg("Price or size is not a multiple of the tick or lot size")]
    Tick,
    #[msg("Order value is below the minimum")]
    MinNotional,
    #[msg("Order book side is full")]
    BookFull,
    #[msg("Post-only order would cross the book")]
    WouldCross,
    #[msg("Reduce-only order would not reduce the position")]
    ReduceOnly,
    #[msg("Open interest cap reached")]
    OpenInterest,
    #[msg("Order not found")]
    NoOrder,
    #[msg("Trigger condition not met")]
    NotTriggered,
    #[msg("Trigger would fire immediately")]
    TriggerImmediate,
    #[msg("No free trigger slot")]
    TriggerFull,
    #[msg("Maker account is invalid or repeated")]
    Maker,
    #[msg("Too many open orders")]
    TooManyOrders,
    #[msg("Long and short open interest differ")]
    Invariant,
}
