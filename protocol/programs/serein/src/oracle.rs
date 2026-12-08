//! Pyth sponsored price feeds, read directly from the Pyth Solana Receiver's `PriceUpdateV2`
//! accounts (standard or Pro-compatible receiver). Pyth keeps these accounts fresh on devnet and mainnet. No API key, no keeper.
use crate::error::ProtocolError as E;
use anchor_lang::prelude::*;

/// Owner of Pyth's standard sponsored price feed accounts (push oracle `pythWSnsw…`, shard 0).
/// Pyth keeps these fresh on devnet and mainnet.
pub const PYTH_RECEIVER: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/// Owner of Pyth's "Pro-compatible" price update accounts (`@pythnetwork/pyth-solana-receiver` 0.17).
pub const PYTH_RECEIVER_PRO: Pubkey = pubkey!("rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp");
const DISCRIMINATOR: [u8; 8] = [0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];

pub struct PythPrice {
    pub price_e6: u64,
    pub conf_e6: u64,
    pub publish_time: i64,
}

fn scale(value: i128, expo: i32) -> Result<u64> {
    require!((-18..=6).contains(&expo), E::Oracle);
    let shift = expo + 6;
    let v = if shift >= 0 {
        value.checked_mul(10i128.pow(shift as u32)).ok_or(E::Math)?
    } else {
        value / 10i128.pow((-shift) as u32)
    };
    u64::try_from(v).map_err(|_| error!(E::Oracle))
}

/// Layout: discriminator, write authority (32), verification level (Full = 0x01), then
/// PriceFeedMessage { feed_id [32], price i64, conf u64, exponent i32, publish_time i64, ... }.
pub fn read_pyth(info: &AccountInfo, feed_id: &[u8; 32], max_conf_ppm: u32) -> Result<PythPrice> {
    require!(
        *info.owner == PYTH_RECEIVER || *info.owner == PYTH_RECEIVER_PRO,
        E::Oracle
    );
    let d = info.try_borrow_data()?;
    require!(d.len() >= 101 && d[..8] == DISCRIMINATOR, E::Oracle);
    require!(d[40] == 1, E::Oracle); // Full Wormhole verification only.
    require!(&d[41..73] == feed_id, E::Oracle);
    let int = |o: usize| i64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    let price = int(73);
    let conf = u64::from_le_bytes(d[81..89].try_into().unwrap());
    let expo = i32::from_le_bytes(d[89..93].try_into().unwrap());
    let publish_time = int(93);
    require!(price > 0 && publish_time > 0, E::Oracle);
    let price_e6 = scale(price.into(), expo)?;
    let conf_e6 = scale(conf.into(), expo)?;
    require!(price_e6 > 0, E::Oracle);
    require!(
        u128::from(conf_e6) * 1_000_000 <= u128::from(price_e6) * u128::from(max_conf_ppm),
        E::Oracle
    );
    Ok(PythPrice {
        price_e6,
        conf_e6,
        publish_time,
    })
}
