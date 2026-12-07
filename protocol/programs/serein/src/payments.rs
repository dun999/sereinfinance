use crate::{math::*, state::*};
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, TokenAccount};

// All sources and destinations come from typed, address-constrained contexts.
// Only a vault authority gets signer seeds. External transfers need a wallet signature.
pub fn transfer<'info>(
    from: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    authority: AccountInfo<'info>,
    bump: Option<u8>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let accounts = token::Transfer {
        from: from.to_account_info(),
        to: to.to_account_info(),
        authority,
    };
    let bump_seed = [bump.unwrap_or_default()];
    let seeds: &[&[u8]] = &[b"authority", &bump_seed];
    let signers = &[seeds];
    token::transfer(
        CpiContext::new_with_signer(
            token::ID,
            accounts,
            if bump.is_some() { signers } else { &[] },
        ),
        amount,
    )
}
pub fn mint_to<'info>(
    mint: &Account<'info, Mint>,
    to: &Account<'info, TokenAccount>,
    authority: AccountInfo<'info>,
    bump: u8,
    amount: u64,
) -> Result<()> {
    let accounts = token::MintTo {
        mint: mint.to_account_info(),
        to: to.to_account_info(),
        authority,
    };
    token::mint_to(
        CpiContext::new_with_signer(token::ID, accounts, &[&[b"authority", &[bump]]]),
        amount,
    )
}

pub struct Waterfall {
    pub principal: u64,
    pub lp_premium: u64,
    pub treasury: u64,
}
impl Waterfall {
    pub fn allocate(u: &UserAccount, amount: u64, c: &Config) -> Result<Self> {
        let principal = amount.min(u.principal_outstanding);
        let premium = sub(amount, principal)?.min(u.premium_outstanding);
        let lp_premium = portion(premium, c.lp_premium_share_ppm)?;
        Ok(Self {
            principal,
            lp_premium,
            treasury: sub(premium, lp_premium)?,
        })
    }
    pub fn pay<'info>(
        &self,
        from: &Account<'info, TokenAccount>,
        lp: &Account<'info, TokenAccount>,
        treasury: &Account<'info, TokenAccount>,
        authority: AccountInfo<'info>,
        bump: Option<u8>,
    ) -> Result<()> {
        transfer(
            from,
            lp,
            authority.clone(),
            bump,
            add(self.principal, self.lp_premium)?,
        )?;
        transfer(from, treasury, authority, bump, self.treasury)
    }
    pub fn book(&self, u: &mut UserAccount, p: &mut Pool) -> Result<u64> {
        let premium = add(self.lp_premium, self.treasury)?;
        let paid = add(self.principal, premium)?;
        u.principal_outstanding = sub(u.principal_outstanding, self.principal)?;
        u.premium_outstanding = sub(u.premium_outstanding, premium)?;
        u.repaid_total = add(u.repaid_total, paid)?;
        p.credit_principal_outstanding = sub(p.credit_principal_outstanding, self.principal)?;
        p.premium_outstanding = sub(p.premium_outstanding, premium)?;
        p.total_repaid = add(p.total_repaid, paid)?;
        p.total_premium_collected_lp = add(p.total_premium_collected_lp, self.lp_premium)?;
        p.total_premium_collected_protocol =
            add(p.total_premium_collected_protocol, self.treasury)?;
        emit!(Repayment {
            owner: u.owner,
            principal: self.principal,
            lp_premium: self.lp_premium,
            treasury_premium: self.treasury,
            remaining: u.debt()?
        });
        Ok(paid)
    }
}
