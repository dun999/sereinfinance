use crate::{error::ProtocolError as E, state::*};
use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::get_associated_token_address,
    token::{Mint, Token, TokenAccount},
};

pub const I0: &[u8] = &[0];
pub const I1: &[u8] = &[1];
pub const I2: &[u8] = &[2];

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [crate::ID.as_ref()],
        bump,
        seeds::program = anchor_lang::solana_program::bpf_loader_upgradeable::ID,
        constraint = program_data.upgrade_authority_address == Some(admin.key()) @ E::Unauthorized
    )]
    pub program_data: Box<Account<'info, ProgramData>>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + Strategy::INIT_SPACE, seeds = [b"strategy"], bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    #[account(init, payer = admin, space = 8 + Pool::INIT_SPACE, seeds = [b"pool"], bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(init, payer = admin, mint::decimals = 6, mint::authority = authority, seeds = [b"usdc"], bump)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, mint::decimals = 6, mint::authority = authority, seeds = [b"lp_mint"], bump)]
    pub lp_mint: Box<Account<'info, Mint>>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct InitVaults<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(seeds = [b"usdc"], bump = config.usdc_bump)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, token::mint = usdc_mint, token::authority = authority, seeds = [b"lp_vault"], bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = admin, token::mint = usdc_mint, token::authority = authority, seeds = [b"treasury_vault"], bump)]
    pub treasury_vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = admin, token::mint = usdc_mint, token::authority = authority, seeds = [b"clearing_vault"], bump)]
    pub clearing_vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = admin, token::mint = usdc_mint, token::authority = authority, seeds = [b"sleeve_vault", I0], bump)]
    pub sleeve_vault0: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = admin, token::mint = usdc_mint, token::authority = authority, seeds = [b"sleeve_vault", I1], bump)]
    pub sleeve_vault1: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = admin, token::mint = usdc_mint, token::authority = authority, seeds = [b"sleeve_vault", I2], bump)]
    pub sleeve_vault2: Box<Account<'info, TokenAccount>>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub actor: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

/// Configuration that changes accrual closes the open interval first, so it carries the sleeves.
#[derive(Accounts)]
pub struct Configure<'info> {
    pub actor: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"strategy"], bump = strategy.bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    #[account(seeds = [b"sleeve_vault", I0], bump = config.sleeve_vault_bumps[0])]
    pub sleeve_vault0: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [b"sleeve_vault", I1], bump = config.sleeve_vault_bumps[1])]
    pub sleeve_vault1: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [b"sleeve_vault", I2], bump = config.sleeve_vault_bumps[2])]
    pub sleeve_vault2: Box<Account<'info, TokenAccount>>,
}

#[derive(Accounts)]
#[instruction(index: u8)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + Market::INIT_SPACE, seeds = [b"market", index.to_le_bytes().as_ref()], bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(init, payer = admin, space = 8 + std::mem::size_of::<OrderBook>(), seeds = [b"book", index.to_le_bytes().as_ref()], bump)]
    pub book: AccountLoader<'info, OrderBook>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(index: u8)]
pub struct ConfigureMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"market", index.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

#[derive(Accounts)]
#[instruction(index: u8)]
pub struct SetMarketOracle<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"market", index.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    /// CHECK: Owner, verification level and feed id are checked by oracle::read_pyth.
    pub oracle: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct InitLiquidity<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(init, payer = admin, space = 8 + PerpAccount::INIT_SPACE, seeds = [b"perp", authority.key().as_ref()], bump)]
    pub liquidity: Box<Account<'info, PerpAccount>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Markets<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
}

#[derive(Accounts)]
pub struct Refresh<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
    /// CHECK: Must equal market0.pyth; parsed and verified in the handler.
    #[account(address = market0.pyth @ E::Oracle)]
    pub pyth0: UncheckedAccount<'info>,
    /// CHECK: Must equal market1.pyth; parsed and verified in the handler.
    #[account(address = market1.pyth @ E::Oracle)]
    pub pyth1: UncheckedAccount<'info>,
    /// CHECK: Must equal market2.pyth; parsed and verified in the handler.
    #[account(address = market2.pyth @ E::Oracle)]
    pub pyth2: UncheckedAccount<'info>,
    #[account(address = market0.book)]
    pub book0: AccountLoader<'info, OrderBook>,
    #[account(address = market1.book)]
    pub book1: AccountLoader<'info, OrderBook>,
    #[account(address = market2.book)]
    pub book2: AccountLoader<'info, OrderBook>,
}

#[derive(Accounts)]
pub struct Faucet<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"usdc"], bump = config.usdc_bump)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct FundReserve<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"strategy"], bump = strategy.bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I0], bump = config.sleeve_vault_bumps[0])]
    pub sleeve_vault0: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I1], bump = config.sleeve_vault_bumps[1])]
    pub sleeve_vault1: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I2], bump = config.sleeve_vault_bumps[2])]
    pub sleeve_vault2: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Accrue<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"strategy"], bump = strategy.bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    #[account(seeds = [b"sleeve_vault", I0], bump = config.sleeve_vault_bumps[0])]
    pub sleeve_vault0: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [b"sleeve_vault", I1], bump = config.sleeve_vault_bumps[1])]
    pub sleeve_vault1: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [b"sleeve_vault", I2], bump = config.sleeve_vault_bumps[2])]
    pub sleeve_vault2: Box<Account<'info, TokenAccount>>,
}

#[derive(Accounts)]
pub struct Lp<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"lp_mint"], bump = config.lp_mint_bump)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.lp_mint))]
    pub lp_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"lp_vault"], bump = config.lp_vault_bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [b"perp", authority.key().as_ref()], bump = liquidity.bump)]
    pub liquidity: Box<Account<'info, PerpAccount>>,
    #[account(seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct AllocateLiquidity<'info> {
    pub actor: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"lp_vault"], bump = config.lp_vault_bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"clearing_vault"], bump = config.clearing_vault_bump)]
    pub clearing_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"perp", authority.key().as_ref()], bump = liquidity.bump)]
    pub liquidity: Box<Account<'info, PerpAccount>>,
    #[account(seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CollectFees<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"lp_vault"], bump = config.lp_vault_bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"clearing_vault"], bump = config.clearing_vault_bump)]
    pub clearing_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct OpenAccount<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(init_if_needed, payer = owner, space = 8 + UserAccount::INIT_SPACE, seeds = [b"user", owner.key().as_ref()], bump)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(init_if_needed, payer = owner, space = 8 + PerpAccount::INIT_SPACE, seeds = [b"perp", owner.key().as_ref()], bump)]
    pub perp: Box<Account<'info, PerpAccount>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"user", owner.key().as_ref()], bump = user.bump, has_one = owner)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(mut, seeds = [b"strategy"], bump = strategy.bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I0], bump = config.sleeve_vault_bumps[0])]
    pub sleeve_vault0: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I1], bump = config.sleeve_vault_bumps[1])]
    pub sleeve_vault1: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I2], bump = config.sleeve_vault_bumps[2])]
    pub sleeve_vault2: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"user", owner.key().as_ref()], bump = user.bump, has_one = owner)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(seeds = [b"perp", owner.key().as_ref()], bump = perp.bump, has_one = owner)]
    pub perp: Box<Account<'info, PerpAccount>>,
    #[account(mut, seeds = [b"strategy"], bump = strategy.bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I0], bump = config.sleeve_vault_bumps[0])]
    pub sleeve_vault0: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I1], bump = config.sleeve_vault_bumps[1])]
    pub sleeve_vault1: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I2], bump = config.sleeve_vault_bumps[2])]
    pub sleeve_vault2: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct DrawCredit<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"user", owner.key().as_ref()], bump = user.bump, has_one = owner)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(mut, seeds = [b"perp", owner.key().as_ref()], bump = perp.bump, has_one = owner)]
    pub perp: Box<Account<'info, PerpAccount>>,
    #[account(seeds = [b"strategy"], bump = strategy.bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"lp_vault"], bump = config.lp_vault_bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"clearing_vault"], bump = config.clearing_vault_bump)]
    pub clearing_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"user", owner.key().as_ref()], bump = user.bump, has_one = owner)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(mut, seeds = [b"perp", owner.key().as_ref()], bump = perp.bump, has_one = owner)]
    pub perp: Box<Account<'info, PerpAccount>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"perp", authority.key().as_ref()], bump = liquidity.bump)]
    pub liquidity: Box<Account<'info, PerpAccount>>,
    #[account(mut, seeds = [b"clearing_vault"], bump = config.clearing_vault_bump)]
    pub clearing_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"lp_vault"], bump = config.lp_vault_bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"treasury_vault"], bump = config.treasury_vault_bump)]
    pub treasury_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Sweep<'info> {
    pub cranker: Signer<'info>,
    /// CHECK: The user PDA binds this public key to its owner.
    pub owner: UncheckedAccount<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"user", owner.key().as_ref()], bump = user.bump, has_one = owner)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(mut, seeds = [b"strategy"], bump = strategy.bump)]
    pub strategy: Box<Account<'info, Strategy>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"sleeve_vault", I0], bump = config.sleeve_vault_bumps[0])]
    pub sleeve_vault0: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I1], bump = config.sleeve_vault_bumps[1])]
    pub sleeve_vault1: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"sleeve_vault", I2], bump = config.sleeve_vault_bumps[2])]
    pub sleeve_vault2: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"lp_vault"], bump = config.lp_vault_bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"treasury_vault"], bump = config.treasury_vault_bump)]
    pub treasury_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Repay<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"user", owner.key().as_ref()], bump = user.bump, has_one = owner)]
    pub user: Box<Account<'info, UserAccount>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"lp_vault"], bump = config.lp_vault_bump)]
    pub lp_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"treasury_vault"], bump = config.treasury_vault_bump)]
    pub treasury_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct PerpFunds<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: The owner's credit account, if any. Checked for debt in the handler.
    #[account(seeds = [b"user", owner.key().as_ref()], bump)]
    pub user: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"perp", owner.key().as_ref()], bump = perp.bump, has_one = owner)]
    pub perp: Box<Account<'info, PerpAccount>>,
    #[account(seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"clearing_vault"], bump = config.clearing_vault_bump)]
    pub clearing_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = get_associated_token_address(&owner.key(), &config.usdc_mint))]
    pub usdc_ata: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Account settings that need every market's mark for margin checks.
#[derive(Accounts)]
pub struct Manage<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"perp", perp.owner.as_ref()], bump = perp.bump)]
    pub perp: Box<Account<'info, PerpAccount>>,
    #[account(seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
}

/// Order book actions. Maker PerpAccounts follow in `remaining_accounts`, writable, in the order
/// the client expects to fill them. The book must be the selected market's book.
#[derive(Accounts)]
pub struct Trade<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"perp", perp.owner.as_ref()], bump = perp.bump)]
    pub perp: Box<Account<'info, PerpAccount>>,
    #[account(mut, seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
    #[account(mut)]
    pub book: AccountLoader<'info, OrderBook>,
}

#[derive(Accounts)]
pub struct Backstop<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"perp", perp.owner.as_ref()], bump = perp.bump)]
    pub perp: Box<Account<'info, PerpAccount>>,
    /// CHECK: PDA used only to authorize transfers and minting.
    #[account(seeds = [b"authority"], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"perp", authority.key().as_ref()], bump = liquidity.bump)]
    pub liquidity: Box<Account<'info, PerpAccount>>,
    #[account(mut, seeds = [b"market", I0], bump = market0.bump)]
    pub market0: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I1], bump = market1.bump)]
    pub market1: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"market", I2], bump = market2.bump)]
    pub market2: Box<Account<'info, Market>>,
}
