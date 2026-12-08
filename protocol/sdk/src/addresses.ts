import { PublicKey } from "@solana/web3.js";
import idl from "./idl/serein.json";

export const PROGRAM_ID = new PublicKey(idl.address);
export const USDC_DECIMALS = 6;
/** Owner of Pyth's standard sponsored price feed accounts, which Pyth keeps fresh on devnet and mainnet. */
export const PYTH_RECEIVER = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/** Owner of Pyth's "Pro-compatible" accounts. The program accepts both owners. */
export const PYTH_RECEIVER_PRO = new PublicKey("rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp");

export type MarketSymbol = "SOL-PERP" | "BTC-PERP" | "ETH-PERP";
export type MarketSpec = {
  index: 0 | 1 | 2;
  symbol: MarketSymbol;
  base: "SOL" | "BTC" | "ETH";
  /** Pyth sponsored price feed account (shard 0), live on devnet and mainnet. */
  pythAccount: PublicKey;
  feedId: string;
  tickE6: bigint;
  lotE6: bigint;
  maxLeverage: number;
  priceDecimals: number;
  sizeDecimals: number;
};
export const MARKETS: MarketSpec[] = [
  {
    index: 0,
    symbol: "SOL-PERP",
    base: "SOL",
    pythAccount: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    tickE6: 1_000n,
    lotE6: 10_000n,
    maxLeverage: 10,
    priceDecimals: 3,
    sizeDecimals: 2,
  },
  {
    index: 1,
    symbol: "BTC-PERP",
    base: "BTC",
    pythAccount: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    tickE6: 100_000n,
    lotE6: 10n,
    maxLeverage: 25,
    priceDecimals: 1,
    sizeDecimals: 5,
  },
  {
    index: 2,
    symbol: "ETH-PERP",
    base: "ETH",
    pythAccount: new PublicKey("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC"),
    feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    tickE6: 10_000n,
    lotE6: 100n,
    maxLeverage: 20,
    priceDecimals: 2,
    sizeDecimals: 4,
  },
];

export type SleeveSpec = {
  id: 0 | 1 | 2;
  key: "kamino" | "ethena" | "jupiter-lend";
  name: string;
  protocol: string;
  asset: "USDC" | "sUSDe";
  weightPpm: number;
  floorApyPpm: number;
};
/** Collateral strategy: 50% Kamino, 20% Ethena, 30% Jupiter Lend. On devnet each sleeve is a vault
 * that accrues at the live mainnet APY reported by the keeper. */
export const SLEEVES: SleeveSpec[] = [
  { id: 0, key: "kamino", name: "Kamino USDC", protocol: "Kamino", asset: "USDC", weightPpm: 500_000, floorApyPpm: 30_000 },
  { id: 1, key: "ethena", name: "Ethena sUSDe", protocol: "Ethena", asset: "sUSDe", weightPpm: 200_000, floorApyPpm: 23_000 },
  { id: 2, key: "jupiter-lend", name: "Jupiter Lend USDC", protocol: "Jupiter Lend", asset: "USDC", weightPpm: 300_000, floorApyPpm: 30_000 },
];

const enc = new TextEncoder();
function address(seed: string, ...keys: Uint8Array[]) {
  return PublicKey.findProgramAddressSync([enc.encode(seed), ...keys], PROGRAM_ID)[0];
}
const authority = () => address("authority");
export const pda = {
  config: () => address("config"),
  strategy: () => address("strategy"),
  pool: () => address("pool"),
  authority,
  usdcMint: () => address("usdc"),
  lpMint: () => address("lp_mint"),
  lpVault: () => address("lp_vault"),
  treasuryVault: () => address("treasury_vault"),
  clearingVault: () => address("clearing_vault"),
  sleeveVault: (i: number) => address("sleeve_vault", Uint8Array.of(i)),
  user: (owner: PublicKey) => address("user", owner.toBytes()),
  perp: (owner: PublicKey) => address("perp", owner.toBytes()),
  /** The LP-owned trading account that quotes the books and absorbs backstop liquidations. */
  liquidity: () => address("perp", authority().toBytes()),
  market: (i: number) => address("market", Uint8Array.of(i)),
  book: (i: number) => address("book", Uint8Array.of(i)),
};
