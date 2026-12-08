//! Phoenix Perps adapter. The fixed instruction builders and the Hawkeye return
//! layout come from Ellipsis Labs' MIT-licensed Rise SDK (phoenix-rise-ix).
use crate::contexts::{__client_accounts_settle, __cpi_client_accounts_settle, SettleBumps};
use crate::{
    error::ProtocolError as E, math::*, payments, Config, PerpAccount, Settle, UserAccount,
};
use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{get_stack_height, TRANSACTION_LEVEL_STACK_HEIGHT},
        program::{get_return_data, invoke_signed},
    },
    Discriminator,
};
use anchor_spl::{
    associated_token::get_associated_token_address,
    token::{self, Mint, Token, TokenAccount},
};
use phoenix_rise_ix as rise;
use rise::{
    constants::*,
    deposit_funds::*,
    ember_deposit::*,
    ember_withdraw::*,
    hawkeye::*,
    market_order::*,
    register_trader::*,
    types::{OrderFlags, Side},
    withdraw_funds::*,
};

#[account]
#[derive(InitSpace)]
pub struct PhoenixSeat {
    pub user: Pubkey,
    pub owner: Pubkey,
    /// Cost basis sent to Phoenix since the last complete settlement.
    pub funded: u64,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct PhoenixOpen<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"user", owner.key().as_ref()], bump = user.bump, has_one = owner)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(init, payer = owner, space = 8 + PhoenixSeat::INIT_SPACE, seeds = [b"phx", user.key().as_ref()], bump)]
    pub seat: Account<'info, PhoenixSeat>,
    /// CHECK: Phoenix validates and creates its own default trader PDA.
    #[account(mut, seeds = [b"trader", seat.key().as_ref(), &[0, 0]], bump, seeds::program = PROD_PHOENIX_PROGRAM_ID)]
    pub trader: UncheckedAccount<'info>,
    pub venue: PhoenixVenue<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PhoenixVenue<'info> {
    /// CHECK: Fixed deployed executable.
    #[account(address = PROD_PHOENIX_PROGRAM_ID, executable)]
    pub phoenix_program: UncheckedAccount<'info>,
    /// CHECK: Fixed Phoenix log PDA.
    #[account(address = PROD_PHOENIX_LOG_AUTHORITY)]
    pub log_authority: UncheckedAccount<'info>,
    /// CHECK: Fixed, Phoenix-owned exchange state.
    #[account(mut, address = PROD_PHOENIX_GLOBAL_CONFIGURATION, owner = PROD_PHOENIX_PROGRAM_ID)]
    pub global_config: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct PhoenixRoute<'info> {
    #[account(mut, seeds = [b"phx", seat.user.as_ref()], bump = seat.bump)]
    pub seat: Account<'info, PhoenixSeat>,
    /// CHECK: Only the Phoenix trader derived from this seat may be used.
    #[account(mut, seeds = [b"trader", seat.key().as_ref(), &[0, 0]], bump, seeds::program = PROD_PHOENIX_PROGRAM_ID, owner = PROD_PHOENIX_PROGRAM_ID)]
    pub trader: UncheckedAccount<'info>,
    pub venue: PhoenixVenue<'info>,
}

#[derive(Accounts)]
pub struct PhoenixTokens<'info> {
    /// CHECK: Fixed deployed executable.
    #[account(address = EMBER_PROGRAM_ID, executable)]
    pub ember_program: UncheckedAccount<'info>,
    /// CHECK: Rise derives this address and Ember validates it.
    pub ember_state: UncheckedAccount<'info>,
    /// CHECK: Rise derives this address and Ember validates it.
    #[account(mut)]
    pub ember_vault: UncheckedAccount<'info>,
    pub usdc_mint: Account<'info, Mint>,
    #[account(mut)]
    pub wrapped_mint: Account<'info, Mint>,
    #[account(mut)]
    pub seat_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub seat_wrapped: Account<'info, TokenAccount>,
    /// CHECK: Phoenix validates the exchange vault for its collateral mint.
    #[account(mut)]
    pub global_vault: UncheckedAccount<'info>,
}

impl PhoenixTokens<'_> {
    fn validate(&self, seat: Pubkey, usdc: Pubkey) -> Result<()> {
        require_keys_eq!(self.usdc_mint.key(), usdc);
        for (account, mint) in [
            (&self.seat_usdc, usdc),
            (&self.seat_wrapped, self.wrapped_mint.key()),
        ] {
            require_keys_eq!(account.key(), get_associated_token_address(&seat, &mint));
            require_keys_eq!(account.owner, seat);
            require_keys_eq!(account.mint, mint);
            require!(
                account.delegate.is_none() && account.close_authority.is_none(),
                E::Unauthorized
            );
        }
        Ok(())
    }
}

#[derive(Accounts)]
pub struct PhoenixFund<'info> {
    pub owner: Signer<'info>,
    pub route: PhoenixRoute<'info>,
    pub tokens: PhoenixTokens<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"perp", owner.key().as_ref()], bump = perp.bump, has_one = owner)]
    pub perp: Box<Account<'info, PerpAccount>>,
    /// CHECK: Serein clearing vault authority.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"clearing_vault"], bump = config.clearing_vault_bump)]
    pub clearing_vault: Account<'info, TokenAccount>,
    /// CHECK: Authenticated instructions sysvar used to identify the draw.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct PhoenixOrder<'info> {
    pub owner: Signer<'info>,
    pub route: PhoenixRoute<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: Phoenix verifies the exchange asset map and book together.
    #[account(mut, owner = PROD_PHOENIX_PROGRAM_ID)]
    pub asset_map: UncheckedAccount<'info>,
    /// CHECK: Phoenix validates the market.
    #[account(mut, owner = PROD_PHOENIX_PROGRAM_ID)]
    pub orderbook: UncheckedAccount<'info>,
    /// CHECK: Phoenix validates the spline for this market.
    #[account(mut, owner = PROD_PHOENIX_PROGRAM_ID)]
    pub spline: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct PhoenixSettle<'info> {
    pub settlement: Settle<'info>,
    pub route: PhoenixRoute<'info>,
    pub tokens: PhoenixTokens<'info>,
    /// CHECK: Fixed deployed Hawkeye executable.
    #[account(address = HAWKEYE_PROGRAM_ID, executable)]
    pub hawkeye: UncheckedAccount<'info>,
    /// CHECK: Hawkeye and Phoenix validate this exchange account.
    #[account(mut, owner = PROD_PHOENIX_PROGRAM_ID)]
    pub asset_map: UncheckedAccount<'info>,
    /// CHECK: Phoenix validates its withdrawal queue.
    #[account(mut, owner = PROD_PHOENIX_PROGRAM_ID)]
    pub withdraw_queue: UncheckedAccount<'info>,
}

// Invoke only metas produced by the typed Rise builders. Outer signer and
// writable privileges on arbitrary remaining accounts are never propagated.
fn dispatch<'i>(
    ix: rise::types::Instruction,
    infos: &[AccountInfo<'i>],
    seeds: &[&[&[u8]]],
) -> Result<()> {
    let ix: anchor_lang::solana_program::instruction::Instruction = ix.into();
    let mut accounts = Vec::with_capacity(ix.accounts.len() + 1);
    for key in ix
        .accounts
        .iter()
        .map(|m| m.pubkey)
        .chain(std::iter::once(ix.program_id))
    {
        accounts.push(
            infos
                .iter()
                .find(|i| i.key == &key)
                .ok_or(E::Parameter)?
                .clone(),
        );
    }
    invoke_signed(&ix, &accounts, seeds)?;
    Ok(())
}

fn sdk<T>(result: std::result::Result<T, rise::error::PhoenixIxError>) -> Result<T> {
    result.map_err(|_| error!(E::Parameter))
}

fn arenas(infos: &[AccountInfo], index_count: u8) -> Result<(Vec<Pubkey>, Vec<Pubkey>)> {
    let n = usize::from(index_count);
    require!(n > 0 && n < infos.len(), E::Parameter);
    require!(
        infos.iter().all(|i| i.owner == &PROD_PHOENIX_PROGRAM_ID),
        E::Parameter
    );
    let (index, active) = infos.split_at(n);
    Ok((
        index.iter().map(Key::key).collect(),
        active.iter().map(Key::key).collect(),
    ))
}

impl PhoenixSeat {
    fn invoke(&self, ix: rise::types::Instruction, infos: &[AccountInfo]) -> Result<()> {
        dispatch(ix, infos, &[&[b"phx", self.user.as_ref(), &[self.bump]]])
    }
}

pub fn open(ctx: Context<PhoenixOpen>) -> Result<()> {
    let a = ctx.accounts;
    // Registration is permissionless on Phoenix. A third party may already
    // have paid rent for this canonical PDA, whose authority is fixed by its seeds.
    if a.trader.owner != &PROD_PHOENIX_PROGRAM_ID {
        let params = sdk(RegisterTraderParams::builder()
            .payer(a.owner.key())
            .trader(a.seat.key())
            .trader_account(a.trader.key())
            .max_positions(128)
            .trader_pda_index(0)
            .subaccount_index(0)
            .build())?;
        dispatch(
            sdk(create_register_trader_ix(params))?,
            &a.to_account_infos(),
            &[],
        )?;
    }
    a.seat.set_inner(PhoenixSeat {
        user: a.user.key(),
        owner: a.owner.key(),
        funded: 0,
        bump: ctx.bumps.seat,
    });
    Ok(())
}

pub fn fund<'info>(
    ctx: Context<'info, PhoenixFund<'info>>,
    amount: u64,
    index_count: u8,
) -> Result<()> {
    let a = ctx.accounts;
    let seat = &a.route.seat;
    require_keys_eq!(seat.owner, a.owner.key(), E::Unauthorized);
    require!(!a.config.paused, E::Paused);
    require!(
        amount > 0 && !a.perp.has_exposure() && i128::from(a.perp.collateral) >= i128::from(amount),
        E::Margin
    );
    a.tokens.validate(seat.key(), a.config.usdc_mint)?;
    // Personal and borrowed USDC share a trading ledger. Only an immediately
    // preceding, top-level draw by this owner can authorize this exact debit.
    require!(
        get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT,
        E::Unauthorized
    );
    let prev = solana_instructions_sysvar::get_instruction_relative(-1, &a.instructions)?;
    require!(
        prev.program_id == crate::ID
            && prev.accounts.first().map(|m| m.pubkey) == Some(a.owner.key())
            && prev
                .data
                .starts_with(crate::instruction::DrawCredit::DISCRIMINATOR)
            && prev.data.get(8..16) == Some(&amount.to_le_bytes()),
        E::Unauthorized
    );
    let (index, active) = arenas(ctx.remaining_accounts, index_count)?;
    let mut infos = a.to_account_infos();
    infos.extend_from_slice(ctx.remaining_accounts);
    let t = &a.tokens;
    payments::transfer(
        &a.clearing_vault,
        &t.seat_usdc,
        a.authority.to_account_info(),
        Some(a.config.authority_bump),
        amount,
    )?;
    let wrap = sdk(EmberDepositParams::builder()
        .trader(seat.key())
        .usdc_mint(t.usdc_mint.key())
        .canonical_mint(t.wrapped_mint.key())
        .trader_usdc_account(t.seat_usdc.key())
        .trader_phoenix_account(t.seat_wrapped.key())
        .amount(amount)
        .build())?;
    seat.invoke(sdk(create_ember_deposit_ix(wrap))?, &infos)?;
    let deposit = sdk(DepositFundsParams::builder()
        .trader(seat.key())
        .trader_account(a.route.trader.key())
        .canonical_mint(t.wrapped_mint.key())
        .global_vault(t.global_vault.key())
        .trader_token_account(t.seat_wrapped.key())
        .global_trader_index(index)
        .active_trader_buffer(active)
        .amount(amount)
        .build())?;
    seat.invoke(sdk(create_deposit_funds_ix(deposit))?, &infos)?;
    a.perp.collateral = i64_of(i128::from(a.perp.collateral) - i128::from(amount))?;
    a.route.seat.funded = add(seat.funded, amount)?;
    Ok(())
}

pub fn order<'info>(
    ctx: Context<'info, PhoenixOrder<'info>>,
    bid: bool,
    lots: u64,
    limit_ticks: u64,
    reduce_only: bool,
    index_count: u8,
) -> Result<()> {
    let a = ctx.accounts;
    let seat = &a.route.seat;
    require_keys_eq!(seat.owner, a.owner.key(), E::Unauthorized);
    require!(!a.config.paused || reduce_only, E::Paused);
    require!(seat.funded > 0 && lots > 0 && limit_ticks > 0, E::Amount);
    let (index, active) = arenas(ctx.remaining_accounts, index_count)?;
    let params = sdk(MarketOrderParams::builder()
        .trader(seat.key())
        .trader_account(a.route.trader.key())
        .perp_asset_map(a.asset_map.key())
        .orderbook(a.orderbook.key())
        .spline_collection(a.spline.key())
        .global_trader_index(index)
        .active_trader_buffer(active)
        .side(if bid { Side::Bid } else { Side::Ask })
        .price_in_ticks(limit_ticks)
        .num_base_lots(lots)
        .min_base_lots_to_fill(lots)
        .order_flags(if reduce_only {
            OrderFlags::ReduceOnly
        } else {
            OrderFlags::None
        })
        .build())?;
    let mut infos = a.to_account_infos();
    infos.extend_from_slice(ctx.remaining_accounts);
    seat.invoke(sdk(create_place_market_order_ix(params))?, &infos)
}

pub fn settle_route<'info>(
    ctx: Context<'info, PhoenixSettle<'info>>,
    index_count: u8,
) -> Result<()> {
    let a = ctx.accounts;
    let seat = &a.route.seat;
    require_keys_eq!(seat.user, a.settlement.user.key(), E::Unauthorized);
    a.tokens
        .validate(seat.key(), a.settlement.config.usdc_mint)?;
    let (index, active) = arenas(ctx.remaining_accounts, index_count)?;
    let mut infos = a.to_account_infos();
    infos.extend_from_slice(ctx.remaining_accounts);
    let view = create_hawkeye_view_margin_ix(HawkeyeTraderViewAccounts {
        phoenix_program_id: PROD_PHOENIX_PROGRAM_ID,
        global_config: PROD_PHOENIX_GLOBAL_CONFIGURATION,
        global_trader_index: index.clone(),
        active_trader_buffer: active.clone(),
        perp_asset_map: a.asset_map.key(),
        trader: a.route.trader.key(),
    });
    dispatch(view, &infos, &[])?;
    let (program, data) = get_return_data().ok_or(E::Parameter)?;
    require_keys_eq!(program, HAWKEYE_PROGRAM_ID);
    let Ok(HawkeyeReturnData::Margin(margin)) = decode_hawkeye_return_data(&data) else {
        return err!(E::Parameter);
    };
    require!(
        margin.version == HAWKEYE_RETURN_VERSION
            && margin.position_count == 0
            && margin.initial_margin_quote_lots == 0,
        E::Locked
    );
    let amount = margin.collateral_quote_lots.max(0) as u64;
    require!(
        margin.withdrawable_collateral_quote_lots >= amount,
        E::Locked
    );
    if amount > 0 {
        let t = &a.tokens;
        let withdraw = sdk(WithdrawFundsParams::builder()
            .trader(seat.key())
            .trader_account(a.route.trader.key())
            .perp_asset_map(a.asset_map.key())
            .global_vault(t.global_vault.key())
            .trader_token_account(t.seat_wrapped.key())
            .global_trader_index(index)
            .active_trader_buffer(active)
            .withdraw_queue(a.withdraw_queue.key())
            .amount(amount)
            .build())?;
        seat.invoke(sdk(create_withdraw_funds_ix(withdraw))?, &infos)?;
        // A queued or partial withdrawal must roll back, even if a staging ATA contains dust.
        let before = t.seat_wrapped.amount;
        a.tokens.seat_wrapped.reload()?;
        require!(
            a.tokens.seat_wrapped.amount == add(before, amount)?,
            E::Liquidity
        );
        let t = &a.tokens;
        let unwrap = sdk(EmberWithdrawParams::builder()
            .trader(seat.key())
            .usdc_mint(t.usdc_mint.key())
            .canonical_mint(t.wrapped_mint.key())
            .trader_usdc_account(t.seat_usdc.key())
            .trader_phoenix_account(t.seat_wrapped.key())
            .amount(Some(amount))
            .build())?;
        seat.invoke(sdk(create_ember_withdraw_ix(unwrap))?, &infos)?;
        let before = t.seat_usdc.amount;
        a.tokens.seat_usdc.reload()?;
        require!(
            a.tokens.seat_usdc.amount == add(before, amount)?,
            E::Liquidity
        );
        token::transfer(
            CpiContext::new_with_signer(
                token::ID,
                token::Transfer {
                    from: a.tokens.seat_usdc.to_account_info(),
                    to: a.settlement.clearing_vault.to_account_info(),
                    authority: seat.to_account_info(),
                },
                &[&[b"phx", seat.user.as_ref(), &[seat.bump]]],
            ),
            amount,
        )?;
        a.settlement.perp.collateral =
            i64_of(i128::from(a.settlement.perp.collateral) + i128::from(amount))?;
    }
    a.route.seat.funded = 0;
    crate::settle_flat(&mut a.settlement)
}
