use anchor_lang::{AccountSerialize, InstructionData, Discriminator};
use anchor_lang::prelude::Pubkey;
use sigil::{instruction, Sigil, WalletMints};

#[test]
fn dump() {
    let etch = instruction::Etch {
        name: "UNCOMMON.GOODS".into(), symbol: "UG".into(), decimals: 6, cap: 10_000,
        amount_per_mint: 1_000_000_000, price_lamports: 10_000_000, max_per_wallet: 10,
        premine: 123_456, duration_secs: 3600,
    };
    println!("ETCH {}", hex(&etch.data()));
    println!("MINT {}", hex(&instruction::MintSigil {}.data()));
    println!("SEAL {}", hex(&instruction::Seal {}.data()));
    let s = Sigil {
        etcher: Pubkey::new_from_array([1; 32]), mint: Pubkey::new_from_array([2; 32]),
        name: "UNCOMMON.GOODS".into(), symbol: "UG".into(), decimals: 6, cap: 10_000,
        amount_per_mint: 1_000_000_000, price_lamports: 10_000_000, max_per_wallet: 10, premine: 123_456,
        start_ts: 1_700_000_000, end_ts: 0, minted: 42, sealed: false, index: 7, bump: 254,
    };
    let mut b = Vec::new(); s.try_serialize(&mut b).unwrap();
    println!("SIGIL {}", hex(&b));
    println!("WMDISC {}", hex(WalletMints::DISCRIMINATOR));
}
fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{:02x}", x)).collect() }

#[test]
fn dump_bridge() {
    use anchor_lang::Event;
    let r = [7u8; 32];
    println!("BRIDGE_IN {}", hex(&instruction::BridgeIn { amount: 1500, btc_ref: r, vout: 2 }.data()));
    println!("BRIDGE_OUT {}", hex(&instruction::BridgeOut { amount: 99, btc_address: "tb1qexample".into() }.data()));
    println!("GRADUATE {}", hex(&instruction::Graduate { rune_block: 220000, rune_tx: 15 }.data()));
    println!("PAUSE {}", hex(&instruction::SetBridgePaused { paused: true }.data()));
    let ev = sigil::BridgedOut { mint: Pubkey::new_from_array([1; 32]), user: Pubkey::new_from_array([2; 32]), amount: 99, btc_address: "tb1qexample".into(), nonce: 5 };
    println!("EVENT {}", hex(&ev.data()));
}
