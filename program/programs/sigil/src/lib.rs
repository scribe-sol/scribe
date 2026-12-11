//! SIGIL — Runes, native to Solana.
//!
//! A sigil is a fair-launch SPL token with Bitcoin-Runes-style mint terms:
//!   * a unique name (A-Z, 0-9, '.' spacers), like a Rune name
//!   * `cap`            – how many mints may ever happen
//!   * `amount_per_mint`– tokens each mint receives
//!   * `price_lamports` – one fixed SOL price for every wallet (no curve)
//!   * `max_per_wallet` – mints per wallet (0 = unlimited)
//!   * `premine`        – shown up front, minted to the etcher at etch time
//!   * `end_ts`         – optional deadline (0 = open until cap)
//! When the cap is hit (or the deadline passes and anyone calls `seal`)
//! the mint authority is revoked: supply is sealed forever.
//!
//! Fees: the minter pays `price_lamports` to the etcher plus a protocol fee
//! (`fee_bps`, default 1%) to the treasury, which is set once in `Config`.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::metadata::{
    create_metadata_accounts_v3, mpl_token_metadata::types::DataV2, CreateMetadataAccountsV3,
    Metadata,
};
use anchor_spl::token::{self, Mint, MintTo, SetAuthority, Token, TokenAccount};
use anchor_spl::token::spl_token::instruction::AuthorityType;

declare_id!("42PibJRANiXDct1y2PYoCvJVRgfmiMsEaGt6T3UrB9RN");

pub const MAX_NAME: usize = 28;
pub const MAX_SYMBOL: usize = 10;
pub const MAX_URI: usize = 120;
pub const MAX_FEE_BPS: u16 = 500; // hard ceiling: 5%
pub const MAX_BTC_ADDR: usize = 90;

#[program]
pub mod sigil {
    use super::*;

    /// One-time setup of protocol config (fee + treasury).
    pub fn initialize(ctx: Context<Initialize>, fee_bps: u16) -> Result<()> {
        require!(fee_bps <= MAX_FEE_BPS, SigilError::FeeTooHigh);
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.treasury = ctx.accounts.treasury.key();
        c.fee_bps = fee_bps;
        c.sigil_count = 0;
        c.uri_base = String::new();
        c.bump = ctx.bumps.config;
        c.bridge_authority = Pubkey::default();
        Ok(())
    }

    /// Admin: set the bridge relayer key.
    pub fn set_bridge_authority(ctx: Context<AdminOnly>, authority: Pubkey) -> Result<()> {
        ctx.accounts.config.bridge_authority = authority;
        Ok(())
    }

    // ───────────── Graduate to Bitcoin (bridge) ─────────────
    //
    // A SEALED scroll can graduate: its full, final supply is etched as a
    // Rune on Bitcoin, premined into the bridge custody address. From then on
    //   Solana -> Bitcoin: user locks SPL in the vault (bridge_out); the
    //                      relayer sends the same amount of the Rune from custody.
    //   Bitcoin -> Solana: user sends the Rune to their custody deposit address;
    //                      the relayer releases SPL from the vault (bridge_in).
    // Invariant: SPL in vault == Runes outside custody.

    /// Bridge authority: record the Rune id after etching the scroll's Rune.
    pub fn graduate(ctx: Context<Graduate>, rune_block: u64, rune_tx: u32) -> Result<()> {
        require!(ctx.accounts.sigil.sealed, SigilError::NotSealed);
        let b = &mut ctx.accounts.bridge;
        b.mint = ctx.accounts.mint.key();
        b.rune_block = rune_block;
        b.rune_tx = rune_tx;
        b.locked = 0;
        b.out_nonce = 0;
        b.in_count = 0;
        b.paused = false;
        b.bump = ctx.bumps.bridge;
        emit!(Graduated { mint: b.mint, rune_block, rune_tx });
        Ok(())
    }

    /// Bridge authority: pause / unpause a bridge (incident response).
    pub fn set_bridge_paused(ctx: Context<BridgeAdmin>, paused: bool) -> Result<()> {
        ctx.accounts.bridge.paused = paused;
        Ok(())
    }

    /// User: lock tokens on Solana to receive the Rune at `btc_address`.
    pub fn bridge_out(ctx: Context<BridgeOut>, amount: u64, btc_address: String) -> Result<()> {
        require!(amount > 0, SigilError::BadTerms);
        require!(!ctx.accounts.bridge.paused, SigilError::BridgePaused);
        let a = btc_address.as_bytes();
        require!(a.len() >= 26 && a.len() <= MAX_BTC_ADDR && a.iter().all(|c| c.is_ascii_alphanumeric()), SigilError::BadBtcAddress);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                token::Transfer {
                    from: ctx.accounts.user_ata.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            amount,
        )?;
        let b = &mut ctx.accounts.bridge;
        b.locked = b.locked.checked_add(amount).ok_or(SigilError::Overflow)?;
        b.out_nonce = b.out_nonce.checked_add(1).ok_or(SigilError::Overflow)?;
        emit!(BridgedOut { mint: b.mint, user: ctx.accounts.user.key(), amount, btc_address, nonce: b.out_nonce });
        Ok(())
    }

    /// Bridge authority: release tokens on Solana for a Rune deposit
    /// (`btc_ref` = txid of the Bitcoin deposit, `vout` its output). Each
    /// (txid, vout) can only ever be released once.
    pub fn bridge_in(ctx: Context<BridgeIn>, amount: u64, btc_ref: [u8; 32], vout: u32) -> Result<()> {
        require!(amount > 0, SigilError::BadTerms);
        require!(!ctx.accounts.bridge.paused, SigilError::BridgePaused);
        let _ = (btc_ref, vout); // bound into the receipt PDA seeds
        let mint_key = ctx.accounts.mint.key();
        let bump = ctx.accounts.bridge.bump;
        let seeds: &[&[u8]] = &[b"bridge", mint_key.as_ref(), &[bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                token::Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.recipient_ata.to_account_info(),
                    authority: ctx.accounts.bridge.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let b = &mut ctx.accounts.bridge;
        b.locked = b.locked.checked_sub(amount).ok_or(SigilError::Overflow)?;
        b.in_count = b.in_count.checked_add(1).ok_or(SigilError::Overflow)?;
        ctx.accounts.receipt.bump = ctx.bumps.receipt;
        emit!(BridgedIn { mint: mint_key, recipient: ctx.accounts.recipient.key(), amount, btc_ref, vout });
        Ok(())
    }

    /// Admin: update fee, treasury and metadata base URI.
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        fee_bps: u16,
        new_admin: Pubkey,
        uri_base: String,
    ) -> Result<()> {
        require!(fee_bps <= MAX_FEE_BPS, SigilError::FeeTooHigh);
        require!(uri_base.len() <= MAX_URI, SigilError::UriTooLong);
        let c = &mut ctx.accounts.config;
        c.fee_bps = fee_bps;
        c.treasury = ctx.accounts.treasury.key();
        c.admin = new_admin;
        c.uri_base = uri_base;
        Ok(())
    }

    /// Etch a new sigil. Creates the SPL mint (PDA, authority = sigil PDA),
    /// on-chain metadata, and mints the premine (if any) to the etcher.
    #[allow(clippy::too_many_arguments)]
    pub fn etch(
        ctx: Context<Etch>,
        name: String,
        symbol: String,
        decimals: u8,
        cap: u64,
        amount_per_mint: u64,
        price_lamports: u64,
        max_per_wallet: u16,
        premine: u64,
        duration_secs: i64,
    ) -> Result<()> {
        validate_name(&name)?;
        require!(
            !symbol.is_empty() && symbol.len() <= MAX_SYMBOL,
            SigilError::BadSymbol
        );
        require!(decimals <= 9, SigilError::BadDecimals);
        require!(cap > 0 && amount_per_mint > 0, SigilError::BadTerms);
        require!(duration_secs >= 0, SigilError::BadTerms);
        // total supply must fit in u64
        let open = cap
            .checked_mul(amount_per_mint)
            .ok_or(SigilError::Overflow)?;
        open.checked_add(premine).ok_or(SigilError::Overflow)?;

        let now = Clock::get()?.unix_timestamp;
        let sigil_key = ctx.accounts.sigil.key();
        let config = &mut ctx.accounts.config;
        let index = config.sigil_count;
        config.sigil_count = index.checked_add(1).ok_or(SigilError::Overflow)?;

        let s = &mut ctx.accounts.sigil;
        s.etcher = ctx.accounts.etcher.key();
        s.mint = ctx.accounts.mint.key();
        s.name = name.clone();
        s.symbol = symbol.clone();
        s.decimals = decimals;
        s.cap = cap;
        s.amount_per_mint = amount_per_mint;
        s.price_lamports = price_lamports;
        s.max_per_wallet = max_per_wallet;
        s.premine = premine;
        s.start_ts = now;
        s.end_ts = if duration_secs == 0 { 0 } else { now + duration_secs };
        s.minted = 0;
        s.sealed = false;
        s.index = index;
        s.bump = ctx.bumps.sigil;

        let mint_key = ctx.accounts.mint.key();
        let seeds: &[&[u8]] = &[b"sigil", mint_key.as_ref(), &[s.bump]];
        let signer = &[seeds];

        // Metaplex metadata so wallets/explorers show name, symbol, image.
        let uri = if config.uri_base.is_empty() {
            String::new()
        } else {
            format!("{}{}", config.uri_base, name)
        };
        create_metadata_accounts_v3(
            CpiContext::new_with_signer(
                ctx.accounts.token_metadata_program.key(),
                CreateMetadataAccountsV3 {
                    metadata: ctx.accounts.metadata.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    mint_authority: ctx.accounts.sigil.to_account_info(),
                    payer: ctx.accounts.etcher.to_account_info(),
                    update_authority: ctx.accounts.sigil.to_account_info(),
                    system_program: ctx.accounts.system_program.to_account_info(),
                    rent: ctx.accounts.rent.to_account_info(),
                },
                signer,
            ),
            DataV2 {
                name: name.replace('.', "•"),
                symbol,
                uri,
                seller_fee_basis_points: 0,
                creators: None,
                collection: None,
                uses: None,
            },
            false, // immutable metadata
            true,
            None,
        )?;

        if premine > 0 {
            token::mint_to(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    MintTo {
                        mint: ctx.accounts.mint.to_account_info(),
                        to: ctx.accounts.etcher_ata.to_account_info(),
                        authority: ctx.accounts.sigil.to_account_info(),
                    },
                    signer,
                ),
                premine,
            )?;
        }

        emit!(Etched {
            sigil: sigil_key,
            mint: mint_key,
            etcher: ctx.accounts.etcher.key(),
            name,
            index,
        });
        Ok(())
    }

    /// Mint one batch of a sigil at its fixed price.
    pub fn mint_sigil(ctx: Context<MintSigil>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let s = &ctx.accounts.sigil;
        require!(!s.sealed, SigilError::Sealed);
        require!(s.minted < s.cap, SigilError::CapReached);
        require!(s.end_ts == 0 || now <= s.end_ts, SigilError::MintClosed);

        let wm = &mut ctx.accounts.wallet_mints;
        if wm.sigil == Pubkey::default() {
            wm.sigil = s.key();
            wm.wallet = ctx.accounts.minter.key();
            wm.bump = ctx.bumps.wallet_mints;
        }
        if s.max_per_wallet > 0 {
            require!(wm.count < s.max_per_wallet, SigilError::WalletLimit);
        }
        wm.count = wm.count.checked_add(1).ok_or(SigilError::Overflow)?;

        // Pay etcher the fixed price, treasury the protocol fee.
        let price = s.price_lamports;
        let fee = (price as u128)
            .checked_mul(ctx.accounts.config.fee_bps as u128)
            .ok_or(SigilError::Overflow)?
            / 10_000u128;
        if price > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.key(),
                    system_program::Transfer {
                        from: ctx.accounts.minter.to_account_info(),
                        to: ctx.accounts.etcher.to_account_info(),
                    },
                    ),
                price,
            )?;
        }
        if fee > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.key(),
                    system_program::Transfer {
                        from: ctx.accounts.minter.to_account_info(),
                        to: ctx.accounts.treasury.to_account_info(),
                    },
                ),
                fee as u64,
            )?;
        }

        let mint_key = ctx.accounts.mint.key();
        let bump = s.bump;
        let amount = s.amount_per_mint;
        let seeds: &[&[u8]] = &[b"sigil", mint_key.as_ref(), &[bump]];
        let signer = &[seeds];

        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                MintTo {
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.minter_ata.to_account_info(),
                    authority: ctx.accounts.sigil.to_account_info(),
                },
                signer,
            ),
            amount,
        )?;

        let s = &mut ctx.accounts.sigil;
        s.minted = s.minted.checked_add(1).ok_or(SigilError::Overflow)?;
        emit!(Minted {
            sigil: s.key(),
            minter: ctx.accounts.minter.key(),
            minted: s.minted,
        });

        if s.minted == s.cap {
            revoke(
                &ctx.accounts.token_program,
                &ctx.accounts.mint,
                &ctx.accounts.sigil,
                signer,
            )?;
            ctx.accounts.sigil.sealed = true;
            emit!(Sealed { sigil: ctx.accounts.sigil.key() });
        }
        Ok(())
    }

    /// Seal a sigil whose deadline has passed (anyone may call).
    pub fn seal(ctx: Context<Seal>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let s = &ctx.accounts.sigil;
        require!(!s.sealed, SigilError::Sealed);
        require!(
            s.minted >= s.cap || (s.end_ts != 0 && now > s.end_ts),
            SigilError::StillOpen
        );
        let mint_key = ctx.accounts.mint.key();
        let seeds: &[&[u8]] = &[b"sigil", mint_key.as_ref(), &[s.bump]];
        revoke(
            &ctx.accounts.token_program,
            &ctx.accounts.mint,
            &ctx.accounts.sigil,
            &[seeds],
        )?;
        ctx.accounts.sigil.sealed = true;
        emit!(Sealed { sigil: ctx.accounts.sigil.key() });
        Ok(())
    }
}

fn revoke<'info>(
    token_program: &Program<'info, Token>,
    mint: &Account<'info, Mint>,
    sigil: &Account<'info, Sigil>,
    signer: &[&[&[u8]]],
) -> Result<()> {
    token::set_authority(
        CpiContext::new_with_signer(
            token_program.key(),
            SetAuthority {
                current_authority: sigil.to_account_info(),
                account_or_mint: mint.to_account_info(),
            },
            signer,
        ),
        AuthorityType::MintTokens,
        None,
    )
}

/// Names: 1-28 chars of A-Z / 0-9, '.' as a spacer (shown as •),
/// no leading/trailing/double spacers. Uniqueness comes from the mint PDA.
fn validate_name(name: &str) -> Result<()> {
    let b = name.as_bytes();
    require!(!b.is_empty() && b.len() <= MAX_NAME, SigilError::BadName);
    require!(b[0] != b'.' && b[b.len() - 1] != b'.', SigilError::BadName);
    let mut prev_dot = false;
    for &c in b {
        let ok = c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'.';
        require!(ok, SigilError::BadName);
        require!(!(prev_dot && c == b'.'), SigilError::BadName);
        prev_dot = c == b'.';
    }
    Ok(())
}

// ───────────────────────── accounts ─────────────────────────

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    /// CHECK: any account can receive fees
    pub treasury: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
    /// CHECK: any account can receive fees
    pub treasury: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(name: String, symbol: String, decimals: u8)]
pub struct Etch<'info> {
    #[account(mut)]
    pub etcher: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// One mint per name: the PDA makes names unique forever.
    #[account(
        init,
        payer = etcher,
        seeds = [b"mint", name.as_bytes()],
        bump,
        mint::decimals = decimals,
        mint::authority = sigil,
    )]
    pub mint: Account<'info, Mint>,
    #[account(
        init,
        payer = etcher,
        space = 8 + Sigil::INIT_SPACE,
        seeds = [b"sigil", mint.key().as_ref()],
        bump
    )]
    pub sigil: Account<'info, Sigil>,
    #[account(
        init_if_needed,
        payer = etcher,
        associated_token::mint = mint,
        associated_token::authority = etcher,
    )]
    pub etcher_ata: Account<'info, TokenAccount>,
    /// CHECK: created by the metadata program; address checked by seeds
    #[account(
        mut,
        seeds = [b"metadata", token_metadata_program.key().as_ref(), mint.key().as_ref()],
        bump,
        seeds::program = token_metadata_program.key(),
    )]
    pub metadata: UncheckedAccount<'info>,
    pub token_metadata_program: Program<'info, Metadata>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct MintSigil<'info> {
    #[account(mut)]
    pub minter: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = treasury)]
    pub config: Account<'info, Config>,
    /// CHECK: verified against config.treasury
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [b"sigil", mint.key().as_ref()],
        bump = sigil.bump,
        has_one = mint,
        has_one = etcher,
    )]
    pub sigil: Account<'info, Sigil>,
    /// CHECK: verified against sigil.etcher; receives the mint price
    #[account(mut)]
    pub etcher: UncheckedAccount<'info>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    #[account(
        init_if_needed,
        payer = minter,
        space = 8 + WalletMints::INIT_SPACE,
        seeds = [b"minted", sigil.key().as_ref(), minter.key().as_ref()],
        bump
    )]
    pub wallet_mints: Account<'info, WalletMints>,
    #[account(
        init_if_needed,
        payer = minter,
        associated_token::mint = mint,
        associated_token::authority = minter,
    )]
    pub minter_ata: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct Graduate<'info> {
    #[account(mut, address = config.bridge_authority @ SigilError::NotBridgeAuthority)]
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(seeds = [b"sigil", mint.key().as_ref()], bump = sigil.bump, has_one = mint)]
    pub sigil: Account<'info, Sigil>,
    pub mint: Account<'info, Mint>,
    #[account(init, payer = authority, space = 8 + Bridge::INIT_SPACE, seeds = [b"bridge", mint.key().as_ref()], bump)]
    pub bridge: Account<'info, Bridge>,
    #[account(
        init,
        payer = authority,
        associated_token::mint = mint,
        associated_token::authority = bridge,
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BridgeAdmin<'info> {
    #[account(address = config.bridge_authority @ SigilError::NotBridgeAuthority)]
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"bridge", bridge.mint.as_ref()], bump = bridge.bump)]
    pub bridge: Account<'info, Bridge>,
}

#[derive(Accounts)]
pub struct BridgeOut<'info> {
    pub user: Signer<'info>,
    pub mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"bridge", mint.key().as_ref()], bump = bridge.bump, has_one = mint)]
    pub bridge: Account<'info, Bridge>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = bridge)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_ata: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(amount: u64, btc_ref: [u8; 32], vout: u32)]
pub struct BridgeIn<'info> {
    #[account(mut, address = config.bridge_authority @ SigilError::NotBridgeAuthority)]
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"bridge", mint.key().as_ref()], bump = bridge.bump, has_one = mint)]
    pub bridge: Account<'info, Bridge>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = bridge)]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: any wallet can receive; its ATA is derived below
    pub recipient: UncheckedAccount<'info>,
    #[account(
        init_if_needed,
        payer = authority,
        associated_token::mint = mint,
        associated_token::authority = recipient,
    )]
    pub recipient_ata: Account<'info, TokenAccount>,
    /// Replay guard: one receipt per Bitcoin output, forever.
    #[account(init, payer = authority, space = 8 + Receipt::INIT_SPACE, seeds = [b"receipt", btc_ref.as_ref(), &vout.to_le_bytes()], bump)]
    pub receipt: Account<'info, Receipt>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Seal<'info> {
    pub caller: Signer<'info>,
    #[account(mut, seeds = [b"sigil", mint.key().as_ref()], bump = sigil.bump, has_one = mint)]
    pub sigil: Account<'info, Sigil>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

// ───────────────────────── state ─────────────────────────

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub fee_bps: u16,
    pub sigil_count: u64,
    #[max_len(MAX_URI)]
    pub uri_base: String,
    pub bump: u8,
    /// Key the relayer signs with (ideally a multisig). Default = unset.
    pub bridge_authority: Pubkey,
}

#[account]
#[derive(InitSpace)]
pub struct Sigil {
    pub etcher: Pubkey,
    pub mint: Pubkey,
    #[max_len(MAX_NAME)]
    pub name: String,
    #[max_len(MAX_SYMBOL)]
    pub symbol: String,
    pub decimals: u8,
    pub cap: u64,
    pub amount_per_mint: u64,
    pub price_lamports: u64,
    pub max_per_wallet: u16,
    pub premine: u64,
    pub start_ts: i64,
    pub end_ts: i64,
    pub minted: u64,
    pub sealed: bool,
    pub index: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Bridge {
    pub mint: Pubkey,
    pub rune_block: u64,
    pub rune_tx: u32,
    pub locked: u64,
    pub out_nonce: u64,
    pub in_count: u64,
    pub paused: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Receipt {
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct WalletMints {
    pub sigil: Pubkey,
    pub wallet: Pubkey,
    pub count: u16,
    pub bump: u8,
}

// ───────────────────────── events / errors ─────────────────────────

#[event]
pub struct Etched {
    pub sigil: Pubkey,
    pub mint: Pubkey,
    pub etcher: Pubkey,
    pub name: String,
    pub index: u64,
}

#[event]
pub struct Minted {
    pub sigil: Pubkey,
    pub minter: Pubkey,
    pub minted: u64,
}

#[event]
pub struct Sealed {
    pub sigil: Pubkey,
}

#[event]
pub struct Graduated {
    pub mint: Pubkey,
    pub rune_block: u64,
    pub rune_tx: u32,
}

#[event]
pub struct BridgedOut {
    pub mint: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
    pub btc_address: String,
    pub nonce: u64,
}

#[event]
pub struct BridgedIn {
    pub mint: Pubkey,
    pub recipient: Pubkey,
    pub amount: u64,
    pub btc_ref: [u8; 32],
    pub vout: u32,
}

#[error_code]
pub enum SigilError {
    #[msg("Name must be 1-28 chars of A-Z, 0-9 and single '.' spacers")]
    BadName,
    #[msg("Symbol must be 1-10 chars")]
    BadSymbol,
    #[msg("Decimals must be 0-9")]
    BadDecimals,
    #[msg("Cap and amount per mint must be > 0")]
    BadTerms,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Sigil is sealed")]
    Sealed,
    #[msg("Mint cap reached")]
    CapReached,
    #[msg("Mint window closed")]
    MintClosed,
    #[msg("Wallet mint limit reached")]
    WalletLimit,
    #[msg("Sigil is still open")]
    StillOpen,
    #[msg("Fee too high")]
    FeeTooHigh,
    #[msg("URI too long")]
    UriTooLong,
    #[msg("Scroll must be sealed before it can graduate")]
    NotSealed,
    #[msg("Only the bridge authority can do this")]
    NotBridgeAuthority,
    #[msg("Bridge is paused")]
    BridgePaused,
    #[msg("Invalid Bitcoin address")]
    BadBtcAddress,
}
