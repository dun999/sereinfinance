import { AnchorProvider, BN, EventParser, Program } from "@anchor-lang/core";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  type AccountInfo,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
  unpackAccount,
} from "@solana/spl-token";
import type { Serein } from "./idl/serein";
import idl from "./idl/serein.json";
import { MARKETS, PROGRAM_ID, SLEEVES, pda, type MarketSymbol, type SleeveSpec } from "./addresses";
import {
  E6,
  MAX_HORIZON_MONTHS,
  PPM,
  WAD,
  accountHealth,
  amount64,
  cashRate,
  drawFromBudget,
  hourlyFundingPpb,
  isValidHorizon,
  liquidationPrice,
  notional,
  pendingFunding,
  positionLeverage,
  quote,
  roundToTick,
  upnl,
  type RawPosition,
  type Risk,
} from "./math";

export type AnchorWallet = ConstructorParameters<typeof AnchorProvider>[1];
type Info = AccountInfo<Buffer> | null;
type Big<T> = T extends BN
  ? bigint
  : T extends PublicKey
    ? PublicKey
    : T extends (infer U)[]
      ? Big<U>[]
      : T extends object
        ? { [K in keyof T]: Big<T[K]> }
        : T;

export const BUY = 0;
export const SELL = 1;
export type Side = "buy" | "sell";
export type Tif = "gtc" | "ioc" | "alo";
const TIF = { gtc: 0, ioc: 1, alo: 2 } as const;
const YEAR = 31_557_600n;
const MAX_MAKERS = 10;
const BOOK_DEPTH = 48;
const FILL_LOG = 24;

// ---------- views ----------

export type ConfigView = {
  admin: PublicKey;
  keeper: PublicKey;
  haircutPpm: number;
  lpHurdlePpm: number;
  premiumPpm: number;
  lpPremiumSharePpm: number;
  timeScale: number;
  faucetCap: bigint;
  maxOracleAgeSecs: number;
  paused: boolean;
  takerFeePpm: number;
  makerFeePpm: number;
  lpFeeSharePpm: number;
  fundingIntervalSecs: number;
  fundingCapPpbHour: number;
  interestPpb8h: number;
  premiumClampPpb: number;
  minOrderNotionalE6: bigint;
  triggerSlippagePpm: number;
};
export type MarketView = {
  index: number;
  symbol: MarketSymbol;
  base: string;
  address: PublicKey;
  book: PublicKey;
  pyth: PublicKey;
  active: boolean;
  oraclePriceE6: bigint;
  oracleConfE6: bigint;
  oracleTs: number;
  markPriceE6: bigint;
  markTs: number;
  lastTradePriceE6: bigint;
  lastTradeTs: number;
  bestBidE6: bigint;
  bestAskE6: bigint;
  tickE6: bigint;
  lotE6: bigint;
  maxLeverage: number;
  mmrPpm: number;
  impactNotionalE6: bigint;
  maxOiNotionalE6: bigint;
  longOiE6: bigint;
  shortOiE6: bigint;
  openInterestNotionalE6: bigint;
  cumFunding: bigint;
  /** Hourly rate (ppb) of the last settled interval. Positive: longs pay shorts. */
  lastFundingRatePpb: bigint;
  /** Hourly rate (ppb) the current interval would settle at, from premium samples so far. */
  predictedFundingRatePpb: bigint;
  nextFundingTs: number;
  volumeE6: bigint;
  feesAccruedE6: bigint;
};
export type BookLevel = { priceE6: bigint; sizeE6: bigint; orders: number };
export type OrderView = {
  id: bigint;
  market: number;
  owner: PublicKey;
  side: Side;
  priceE6: bigint;
  sizeE6: bigint;
  clientId: bigint;
  ts: number;
  reduceOnly: boolean;
};
export type FillView = {
  market: number;
  priceE6: bigint;
  sizeE6: bigint;
  takerSide: Side;
  ts: number;
  maker: PublicKey;
  taker: PublicKey;
};
export type BookView = {
  market: number;
  seq: bigint;
  bids: BookLevel[];
  asks: BookLevel[];
  orders: OrderView[];
  /** Newest first. */
  fills: FillView[];
};
export type PositionView = {
  market: number;
  symbol: MarketSymbol;
  sizeE6: bigint;
  side: "long" | "short";
  entryPriceE6: bigint;
  markPriceE6: bigint;
  notionalE6: bigint;
  upnlE6: bigint;
  roePpm: number;
  fundingOwedE6: bigint;
  leverage: number;
  marginUsedE6: bigint;
  liqPrice: number | null;
  openBidsE6: bigint;
  openAsksE6: bigint;
};
export type TriggerView = {
  slot: number;
  market: number;
  symbol: MarketSymbol;
  kind: "tp" | "sl";
  side: Side;
  triggerPriceE6: bigint;
  sizeE6: bigint;
  limitPriceE6: bigint | null;
};
export type PerpAccountView = {
  address: PublicKey;
  owner: PublicKey;
  delegate: PublicKey | null;
  collateralE6: bigint;
  equityE6: bigint;
  imRequiredE6: bigint;
  mmRequiredE6: bigint;
  withdrawableE6: bigint;
  freeMarginE6: bigint;
  marginRatio: number;
  positions: PositionView[];
  leverage: number[];
  openOrders: number;
  triggers: TriggerView[];
  realizedPnlE6: bigint;
  feesPaidE6: bigint;
  fundingPaidE6: bigint;
  volumeE6: bigint;
  raw: RawPosition[];
};
export type SleeveView = SleeveSpec & {
  apyPpm: number;
  valueE6: bigint;
  basisE6: bigint;
  vaultE6: bigint;
  reserveE6: bigint;
  vault: PublicKey;
};
export type StrategyView = {
  sleeves: SleeveView[];
  blendedApyPpm: number;
  blendedFloorPpm: number;
  totalValueE6: bigint;
  totalBasisE6: bigint;
  totalShares: bigint;
  /** Value per share in WAD, projected to now. */
  sharePriceWad: bigint;
  lastAccrual: number;
};
export type PoolView = {
  creditPrincipalOutstanding: bigint;
  premiumOutstanding: bigint;
  totalPremiumCollectedLp: bigint;
  totalPremiumCollectedProtocol: bigint;
  totalDrawn: bigint;
  totalRepaid: bigint;
  totalLpDeposited: bigint;
  reserveFunded: bigint;
  liquidityAllocated: bigint;
  insuranceFund: bigint;
  totalFeesToLp: bigint;
  totalFeesToInsurance: bigint;
  badDebtTotal: bigint;
};
export type LiquidityView = {
  lpCashE6: bigint;
  creditOutstandingE6: bigint;
  account: PerpAccountView | null;
  navE6: bigint;
  lpSupply: bigint;
  sharePriceE6: bigint;
  insuranceFundE6: bigint;
  feesToLpE6: bigint;
  badDebtE6: bigint;
};
export type ProtocolState = {
  now: number;
  config: ConfigView;
  pool: PoolView;
  strategy: StrategyView;
  markets: MarketView[];
  risk: Risk;
  liquidity: LiquidityView;
  vaults: { lp: bigint; treasury: bigint; clearing: bigint };
};
export type CreditView = {
  principalBasisE6: bigint;
  shares: bigint;
  principalValueE6: bigint;
  eligibleYieldE6: bigint;
  debtE6: bigint;
  principalOutstandingE6: bigint;
  premiumOutstandingE6: bigint;
  /** @deprecated Legacy on-chain value. Use horizonMonths for the payback window. */
  policy: "fixed" | "dynamic" | null;
  horizonMonths: number | null;
  totalDrawnE6: bigint;
  yieldSweptE6: bigint;
  repaidE6: bigint;
  lastSweep: number;
};
export type UserState = {
  credit: CreditView | null;
  perp: PerpAccountView | null;
  usdcBalance: bigint;
  lpBalance: bigint;
};
export type OrderInput = {
  market: number;
  side: Side;
  type: "market" | "limit";
  tif?: Tif;
  priceE6?: bigint;
  sizeE6: bigint;
  reduceOnly?: boolean;
  /** Market orders: worst acceptable price away from the best opposite price. Default 200 bps. */
  slippageBps?: number;
  clientId?: bigint;
};
export type TriggerInput = {
  market: number;
  kind: "tp" | "sl";
  /** The side that closes the position: "sell" for a long. */
  side: Side;
  triggerPriceE6: bigint;
  /** 0 closes the whole position when it fires. */
  sizeE6?: bigint;
  /** Omit for a market trigger (10% slippage cap on-chain). */
  limitPriceE6?: bigint;
};
export type AccountFill = FillView & {
  signature: string;
  role: "maker" | "taker";
  side: Side;
  feeE6: bigint;
};

// ---------- decoding ----------

function big<T>(v: T): Big<T> {
  if (BN.isBN(v)) return BigInt((v as BN).toString()) as Big<T>;
  if (v instanceof PublicKey || v === null || typeof v !== "object") return v as Big<T>;
  if (Array.isArray(v)) return v.map(big) as Big<T>;
  return Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, big(x)])) as Big<T>;
}
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
const balance = (key: PublicKey, info: Info) => (info ? unpackAccount(key, info).amount : 0n);
const units = (n: bigint) => new BN(amount64(n).toString());
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const programData = PublicKey.findProgramAddressSync(
  [PROGRAM_ID.toBytes()],
  new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
)[0];

function decodeBook(market: number, data: Buffer): BookView {
  const u64 = (o: number) => data.readBigUInt64LE(o);
  const i64 = (o: number) => Number(data.readBigInt64LE(o));
  const key = (o: number) => new PublicKey(data.subarray(o, o + 32));
  const [bidCount, askCount, fillHead, fillCount] = [48, 52, 56, 60].map((o) => data.readUInt32LE(o));
  const ORDER = 80,
    FILL = 96,
    BIDS = 64,
    ASKS = BIDS + BOOK_DEPTH * ORDER,
    FILLS = ASKS + BOOK_DEPTH * ORDER;
  const orders: OrderView[] = [];
  const read = (base: number, n: number, side: Side) => {
    for (let i = 0; i < n; i++) {
      const o = base + i * ORDER;
      orders.push({
        market,
        owner: key(o),
        id: u64(o + 32),
        priceE6: u64(o + 40),
        sizeE6: u64(o + 48),
        clientId: u64(o + 56),
        ts: i64(o + 64),
        reduceOnly: data[o + 72] === 1,
        side,
      });
    }
  };
  read(BIDS, bidCount, "buy");
  read(ASKS, askCount, "sell");
  const levels = (side: Side) => {
    const out: BookLevel[] = [];
    for (const o of orders.filter((x) => x.side === side)) {
      const last = out[out.length - 1];
      if (last && last.priceE6 === o.priceE6) {
        last.sizeE6 += o.sizeE6;
        last.orders += 1;
      } else out.push({ priceE6: o.priceE6, sizeE6: o.sizeE6, orders: 1 });
    }
    return out;
  };
  const fills: FillView[] = [];
  for (let k = 1; k <= fillCount; k++) {
    const o = FILLS + ((fillHead - k + FILL_LOG) % FILL_LOG) * FILL;
    fills.push({
      market,
      maker: key(o),
      taker: key(o + 32),
      priceE6: u64(o + 64),
      sizeE6: u64(o + 72),
      ts: i64(o + 80),
      takerSide: data[o + 88] === BUY ? "buy" : "sell",
    });
  }
  return { market, seq: u64(40), bids: levels("buy"), asks: levels("sell"), orders, fills };
}

/** Where each named account in the IDL comes from. */
export type At = { signer: PublicKey; owner?: PublicKey; market?: number; perp?: PublicKey };
function resolve(name: string, at: At): PublicKey {
  const owner = at.owner ?? at.signer;
  const n = (prefix: string) => Number(name.slice(prefix.length));
  switch (name) {
    case "admin":
    case "actor":
    case "cranker":
    case "signer":
      return at.signer;
    case "owner":
      return owner;
    case "program_data":
      return programData;
    case "token_program":
      return TOKEN_PROGRAM_ID;
    case "system_program":
      return SystemProgram.programId;
    case "usdc_mint":
      return pda.usdcMint();
    case "lp_mint":
      return pda.lpMint();
    case "usdc_ata":
      return ata(pda.usdcMint(), owner);
    case "lp_ata":
      return ata(pda.lpMint(), owner);
    case "user":
      return pda.user(owner);
    case "perp":
      return at.perp ?? pda.perp(owner);
    case "liquidity":
      return pda.liquidity();
    case "market":
      return pda.market(at.market ?? 0);
    case "book":
      return pda.book(at.market ?? 0);
    case "config":
      return pda.config();
    case "strategy":
      return pda.strategy();
    case "pool":
      return pda.pool();
    case "authority":
      return pda.authority();
    case "lp_vault":
      return pda.lpVault();
    case "treasury_vault":
      return pda.treasuryVault();
    case "clearing_vault":
      return pda.clearingVault();
  }
  if (name.startsWith("sleeve_vault")) return pda.sleeveVault(n("sleeve_vault"));
  if (name.startsWith("market")) return pda.market(n("market"));
  if (name.startsWith("book")) return pda.book(n("book"));
  if (name.startsWith("pyth")) return MARKETS[n("pyth")].pythAccount;
  throw new Error("Unknown account " + name);
}

export class SereinClient {
  readonly program: Program<Serein>;
  private readonly events: EventParser;
  constructor(
    readonly connection: Connection,
    wallet?: AnchorWallet,
  ) {
    this.program = new Program<Serein>(
      idl as Serein,
      wallet ? new AnchorProvider(connection, wallet, { commitment: "confirmed" }) : { connection },
    );
    this.events = new EventParser(PROGRAM_ID, this.program.coder);
  }

  private decode<T>(name: string, info: Info): Big<T> {
    if (!info || !info.owner.equals(PROGRAM_ID)) throw new Error("Missing Serein account: " + name);
    return big(this.program.coder.accounts.decode<T>(name, info.data));
  }

  // ---------- reads ----------

  async fetchProtocol(): Promise<ProtocolState> {
    const keys = [
      pda.config(),
      pda.pool(),
      pda.strategy(),
      pda.lpVault(),
      pda.treasuryVault(),
      pda.clearingVault(),
      pda.lpMint(),
      pda.liquidity(),
      ...SLEEVES.map((s) => pda.sleeveVault(s.id)),
      ...MARKETS.map((m) => pda.market(m.index)),
    ];
    const [infos, slotTime] = await Promise.all([
      this.connection.getMultipleAccountsInfo(keys),
      this.connection.getSlot().then((s) => this.connection.getBlockTime(s)).catch(() => null),
    ]);
    const now = slotTime ?? Math.floor(Date.now() / 1000);
    const [configInfo, poolInfo, strategyInfo, lpInfo, treasuryInfo, clearingInfo, lpMintInfo, liqInfo] = infos;
    const sleeveInfos = infos.slice(8, 11);
    const marketInfos = infos.slice(11, 14);

    const c = this.decode<any>("config", configInfo);
    const config: ConfigView = {
      admin: c.admin,
      keeper: c.keeper,
      haircutPpm: c.haircutPpm,
      lpHurdlePpm: c.lpHurdlePpm,
      premiumPpm: c.premiumPpm,
      lpPremiumSharePpm: c.lpPremiumSharePpm,
      timeScale: c.timeScale,
      faucetCap: c.faucetCap,
      maxOracleAgeSecs: c.maxOracleAgeSecs,
      paused: c.paused,
      takerFeePpm: c.ex.takerFeePpm,
      makerFeePpm: c.ex.makerFeePpm,
      lpFeeSharePpm: c.ex.lpFeeSharePpm,
      fundingIntervalSecs: c.ex.fundingIntervalSecs,
      fundingCapPpbHour: c.ex.fundingCapPpbHour,
      interestPpb8h: c.ex.interestPpb8h,
      premiumClampPpb: c.ex.premiumClampPpb,
      minOrderNotionalE6: c.ex.minOrderNotional,
      triggerSlippagePpm: c.ex.triggerSlippagePpm,
    };
    const pool = this.decode<any>("pool", poolInfo) as PoolView;
    const markets = marketInfos.map((info, i) => this.marketView(i, this.decode<any>("market", info), config));
    const risk: Risk = {
      mark: markets.map((m) => m.markPriceE6),
      mmrPpm: markets.map((m) => m.mmrPpm),
      maxLeverage: markets.map((m) => m.maxLeverage),
      cumFunding: markets.map((m) => m.cumFunding),
    };
    const strategy = this.strategyView(
      this.decode<any>("strategy", strategyInfo),
      sleeveInfos.map((info, i) => balance(pda.sleeveVault(i), info)),
      config.timeScale,
      now,
    );
    const lpCash = balance(pda.lpVault(), lpInfo);
    const lpSupply = lpMintInfo ? lpMintInfo.data.readBigUInt64LE(36) : 0n;
    const liqAccount = liqInfo
      ? this.perpView(pda.liquidity(), this.decode<any>("perpAccount", liqInfo), risk, markets)
      : null;
    const liqEquity = liqAccount && liqAccount.equityE6 > 0n ? liqAccount.equityE6 : 0n;
    const nav = lpCash + pool.creditPrincipalOutstanding + liqEquity;
    return {
      now,
      config,
      pool,
      strategy,
      markets,
      risk,
      liquidity: {
        lpCashE6: lpCash,
        creditOutstandingE6: pool.creditPrincipalOutstanding,
        account: liqAccount,
        navE6: nav,
        lpSupply,
        sharePriceE6: lpSupply > 0n ? (nav * E6) / lpSupply : E6,
        insuranceFundE6: pool.insuranceFund,
        feesToLpE6: pool.totalFeesToLp,
        badDebtE6: pool.badDebtTotal,
      },
      vaults: {
        lp: lpCash,
        treasury: balance(pda.treasuryVault(), treasuryInfo),
        clearing: balance(pda.clearingVault(), clearingInfo),
      },
    };
  }

  private marketView(i: number, m: any, c: ConfigView): MarketView {
    const avg = m.premiumSamples > 0 ? m.premiumSum / BigInt(m.premiumSamples) : 0n;
    return {
      index: i,
      symbol: MARKETS[i].symbol,
      base: MARKETS[i].base,
      address: pda.market(i),
      book: m.book,
      pyth: m.pyth,
      active: m.active,
      oraclePriceE6: m.oraclePrice,
      oracleConfE6: m.oracleConf,
      oracleTs: Number(m.oracleTs),
      markPriceE6: m.markPrice,
      markTs: Number(m.markTs),
      lastTradePriceE6: m.lastTradePrice,
      lastTradeTs: Number(m.lastTradeTs),
      bestBidE6: m.bestBid,
      bestAskE6: m.bestAsk,
      tickE6: m.tick,
      lotE6: m.lot,
      maxLeverage: m.maxLeverage,
      mmrPpm: m.mmrPpm,
      impactNotionalE6: m.impactNotional,
      maxOiNotionalE6: m.maxOiNotional,
      longOiE6: m.longOi,
      shortOiE6: m.shortOi,
      openInterestNotionalE6: notional(m.longOi, m.markPrice),
      cumFunding: m.cumFunding,
      lastFundingRatePpb: m.lastFundingRatePpb,
      predictedFundingRatePpb: hourlyFundingPpb(
        avg,
        BigInt(c.interestPpb8h),
        BigInt(c.premiumClampPpb),
        BigInt(c.fundingCapPpbHour),
      ),
      nextFundingTs: Number(m.nextFundingTs),
      volumeE6: m.volume,
      feesAccruedE6: m.feesAccrued,
    };
  }

  private strategyView(s: any, vaults: bigint[], timeScale: number, now: number): StrategyView {
    const dt = BigInt(Math.max(0, now - Number(s.lastAccrual))) * BigInt(timeScale);
    const sleeves: SleeveView[] = SLEEVES.map((spec, i) => {
      const sl = s.sleeves[i];
      const grown = sl.valueWad + (sl.basis * cashRate(sl.apyPpm) * dt) / YEAR;
      const cap = vaults[i] * WAD;
      const valueWad = grown < cap ? grown : cap > sl.valueWad ? cap : sl.valueWad;
      const value = valueWad / WAD;
      return {
        ...spec,
        weightPpm: sl.weightPpm,
        floorApyPpm: sl.floorApyPpm,
        apyPpm: sl.apyPpm,
        valueE6: value,
        basisE6: sl.basis,
        vaultE6: vaults[i],
        reserveE6: vaults[i] > value ? vaults[i] - value : 0n,
        vault: pda.sleeveVault(i),
      };
    });
    const totalWad = sleeves.reduce((t, x) => t + x.valueE6 * WAD, 0n);
    const blend = (f: (x: SleeveView) => number) =>
      Math.round(sleeves.reduce((t, x) => t + (x.weightPpm * f(x)) / 1e6, 0));
    return {
      sleeves,
      blendedApyPpm: blend((x) => x.apyPpm),
      blendedFloorPpm: blend((x) => x.floorApyPpm),
      totalValueE6: totalWad / WAD,
      totalBasisE6: s.totalPrincipalBasis,
      totalShares: s.totalShares,
      sharePriceWad: s.totalShares > 0n ? totalWad / s.totalShares : WAD,
      lastAccrual: Number(s.lastAccrual),
    };
  }

  perpView(address: PublicKey, p: any, r: Risk, markets: MarketView[]): PerpAccountView {
    const raw: RawPosition[] = p.positions.map((x: any) => ({
      base: x.base,
      entryQuote: x.entryQuote,
      fundingSnapshot: x.fundingSnapshot,
      leverage: x.leverage,
      openBids: x.openBids,
      openAsks: x.openAsks,
    }));
    const h = accountHealth(p.collateral, raw, r);
    const positions: PositionView[] = raw.flatMap((x, i) => {
      if (x.base === 0n) return [];
      const size = x.base < 0n ? -x.base : x.base;
      const lev = positionLeverage(x, r.maxLeverage[i]);
      const notionalE6 = notional(size, r.mark[i]);
      const margin = notionalE6 / lev;
      const pnl = upnl(x, r.mark[i]);
      const entry = ((x.entryQuote < 0n ? -x.entryQuote : x.entryQuote) * E6) / size;
      return [
        {
          market: i,
          symbol: markets[i].symbol,
          sizeE6: x.base,
          side: x.base > 0n ? "long" : "short",
          entryPriceE6: entry,
          markPriceE6: r.mark[i],
          notionalE6,
          upnlE6: pnl,
          roePpm: margin > 0n ? Number((pnl * PPM) / margin) : 0,
          fundingOwedE6: pendingFunding(x, r.cumFunding[i]),
          leverage: Number(lev),
          marginUsedE6: margin,
          liqPrice: liquidationPrice(p.collateral, raw, r, i),
          openBidsE6: x.openBids,
          openAsksE6: x.openAsks,
        } satisfies PositionView,
      ];
    });
    const triggers: TriggerView[] = p.triggers.flatMap((t: any, slot: number) =>
      t.active
        ? [
            {
              slot,
              market: t.market,
              symbol: MARKETS[t.market].symbol,
              kind: t.kind === 0 ? "tp" : "sl",
              side: t.side === BUY ? "buy" : "sell",
              triggerPriceE6: t.triggerPrice,
              sizeE6: t.size,
              limitPriceE6: t.limitPrice > 0n ? t.limitPrice : null,
            } satisfies TriggerView,
          ]
        : [],
    );
    return {
      address,
      owner: p.owner,
      delegate: p.delegate.equals(PublicKey.default) ? null : p.delegate,
      collateralE6: p.collateral,
      equityE6: h.equity,
      imRequiredE6: h.initialMargin,
      mmRequiredE6: h.maintenanceMargin,
      withdrawableE6: h.withdrawable,
      freeMarginE6: h.freeMargin,
      marginRatio: h.marginRatio,
      positions,
      leverage: raw.map((x, i) => Number(positionLeverage(x, r.maxLeverage[i]))),
      openOrders: p.openOrders,
      triggers,
      realizedPnlE6: p.realizedPnl,
      feesPaidE6: p.feesPaid,
      fundingPaidE6: p.fundingPaid,
      volumeE6: p.volume,
      raw,
    };
  }

  async fetchBook(market: number): Promise<BookView> {
    const info = await this.connection.getAccountInfo(pda.book(market));
    if (!info) throw new Error("Missing order book " + market);
    return decodeBook(market, info.data);
  }
  async fetchBooks(): Promise<BookView[]> {
    const infos = await this.connection.getMultipleAccountsInfo(MARKETS.map((m) => pda.book(m.index)));
    return infos.map((info, i) => {
      if (!info) throw new Error("Missing order book " + i);
      return decodeBook(i, info.data);
    });
  }

  async fetchUser(owner: PublicKey, protocol: ProtocolState): Promise<UserState> {
    const usdc = ata(pda.usdcMint(), owner),
      lp = ata(pda.lpMint(), owner),
      perpKey = pda.perp(owner);
    const [user, perp, usdcInfo, lpInfo] = await this.connection.getMultipleAccountsInfo([
      pda.user(owner),
      perpKey,
      usdc,
      lp,
    ]);
    let credit: CreditView | null = null;
    if (user) {
      const u = this.decode<any>("userAccount", user);
      const value = (u.shares * protocol.strategy.sharePriceWad) / WAD;
      credit = {
        principalBasisE6: u.principalBasis,
        shares: u.shares,
        principalValueE6: value,
        eligibleYieldE6: value > u.principalBasis ? value - u.principalBasis : 0n,
        debtE6: u.principalOutstanding + u.premiumOutstanding,
        principalOutstandingE6: u.principalOutstanding,
        premiumOutstandingE6: u.premiumOutstanding,
        policy: u.policy === 1 ? "fixed" : u.policy === 2 ? "dynamic" : null,
        horizonMonths: isValidHorizon(u.horizonMonths) ? u.horizonMonths : null,
        totalDrawnE6: u.totalDrawn,
        yieldSweptE6: u.yieldSweptTotal,
        repaidE6: u.repaidTotal,
        lastSweep: Number(u.lastSweep),
      };
    }
    return {
      credit,
      perp: perp
        ? this.perpView(perpKey, this.decode<any>("perpAccount", perp), protocol.risk, protocol.markets)
        : null,
      usdcBalance: balance(usdc, usdcInfo),
      lpBalance: balance(lp, lpInfo),
    };
  }

  /** Margin that can still be advanced against the owner's collateral at a horizon. */
  creditAvailable(credit: CreditView | null, protocol: ProtocolState, horizonMonths = MAX_HORIZON_MONTHS) {
    if (!credit) return { riskBudget: 0n, available: 0n };
    const c = protocol.config;
    const { riskBudget } = quote(credit.principalBasisE6, horizonMonths, {
      floorApyPpm: protocol.strategy.blendedFloorPpm,
      lpHurdlePpm: c.lpHurdlePpm,
      haircutPpm: c.haircutPpm,
      premiumPpm: c.premiumPpm,
    });
    if (credit.debtE6 > 0n && credit.horizonMonths !== null && horizonMonths < credit.horizonMonths)
      return { riskBudget, available: 0n };
    const available = drawFromBudget(riskBudget, credit.debtE6, c.premiumPpm);
    const cash = protocol.liquidity.lpCashE6;
    return { riskBudget, available: available < cash ? available : cash };
  }

  /** Fills of one trading account, parsed from its recent transactions (newest first). */
  /** Parsed fills per (account, signature). Confirmed transactions never change, so each is fetched once. */
  private fillCache = new Map<string, AccountFill[]>();

  async fetchAccountFills(perp: PublicKey, limit = 30): Promise<AccountFill[]> {
    const sigs = await this.connection.getSignaturesForAddress(perp, { limit }, "confirmed");
    const ok = sigs.filter((s) => !s.err).map((s) => s.signature);
    const key = (sig: string) => perp.toBase58() + ":" + sig;
    const missing = ok.filter((sig) => !this.fillCache.has(key(sig)));
    // Small chunks: public RPCs rate-limit large batches and return nulls, which used to drop fills silently.
    for (let i = 0; i < missing.length; i += 4) {
      const chunk = missing.slice(i, i + 4);
      const txs = await Promise.all(
        chunk.map((sig) =>
          this.connection.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null),
        ),
      );
      txs.forEach((tx, k) => {
        const logs = tx?.meta?.logMessages;
        if (logs) this.fillCache.set(key(chunk[k]), this.parseFills(logs, perp, chunk[k]));
      });
    }
    return ok.flatMap((sig) => this.fillCache.get(key(sig)) ?? []);
  }

  private parseFills(logs: string[], perp: PublicKey, signature: string): AccountFill[] {
    const fills: AccountFill[] = [];
    for (const e of this.events.parseLogs(logs)) {
      if (e.name !== "fillEvent") continue;
      const d = big(e.data) as any;
      const maker = d.maker.equals(perp);
      if (!maker && !d.taker.equals(perp)) continue;
      const takerSide: Side = d.takerSide === BUY ? "buy" : "sell";
      fills.push({
        signature,
        market: d.market,
        priceE6: d.price,
        sizeE6: d.base,
        takerSide,
        ts: Number(d.ts),
        maker: d.maker,
        taker: d.taker,
        role: maker ? "maker" : "taker",
        side: maker ? (takerSide === "buy" ? "sell" : "buy") : takerSide,
        feeE6: maker ? d.makerFee : d.takerFee,
      });
    }
    return fills.reverse();
  }


  // ---------- instruction building ----------

  async ix(name: string, args: unknown[], at: At, extra: PublicKey[] = []) {
    const def = (idl as any).instructions.find((i: any) => i.name === snake(name));
    if (!def) throw new Error("Unknown instruction " + name);
    const accounts = Object.fromEntries(def.accounts.map((a: any) => [camel(a.name), resolve(a.name, at)]));
    return (this.program.methods as any)
      [name](...args)
      .accountsStrict(accounts)
      .remainingAccounts(extra.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })))
      .instruction() as Promise<TransactionInstruction>;
  }
  private async atas(owner: PublicKey, mints: PublicKey[]) {
    const keys = mints.map((m) => ata(m, owner));
    const infos = await this.connection.getMultipleAccountsInfo(keys);
    return mints.flatMap((mint, i) =>
      infos[i] ? [] : [createAssociatedTokenAccountIdempotentInstruction(owner, keys[i], owner, mint)],
    );
  }
  static computeBudget(units = 600_000) {
    return ComputeBudgetProgram.setComputeUnitLimit({ units });
  }
  refreshIx(signer: PublicKey) {
    return this.ix("refreshMarkets", [], { signer });
  }

  async openAccountIxs(owner: PublicKey): Promise<TransactionInstruction[]> {
    const [user, perp] = await this.connection.getMultipleAccountsInfo([pda.user(owner), pda.perp(owner)]);
    const ixs = await this.atas(owner, [pda.usdcMint()]);
    if (!user || !perp) ixs.push(await this.ix("openAccount", [], { signer: owner }));
    return ixs;
  }
  async faucetIxs(owner: PublicKey, amount: bigint) {
    return [...(await this.atas(owner, [pda.usdcMint()])), await this.ix("faucet", [units(amount)], { signer: owner })];
  }
  /** Collateral into the 50/20/30 strategy sleeves. */
  async depositIxs(owner: PublicKey, amount: bigint) {
    return [...(await this.openAccountIxs(owner)), await this.ix("deposit", [units(amount)], { signer: owner })];
  }
  async withdrawIxs(owner: PublicKey) {
    return [...(await this.atas(owner, [pda.usdcMint()])), await this.ix("withdraw", [], { signer: owner })];
  }
  /** Advance margin to the trading account, paid back from future yield. */
  async drawCreditIxs(owner: PublicKey, amount: bigint, horizonMonths: number) {
    if (!isValidHorizon(horizonMonths)) throw new RangeError("Invalid horizon");
    return [
      ...(await this.openAccountIxs(owner)),
      await this.ix("drawCredit", [units(amount), horizonMonths], { signer: owner }),
    ];
  }
  async settleIxs(owner: PublicKey) {
    return [...(await this.atas(owner, [pda.usdcMint()])), await this.ix("settle", [], { signer: owner })];
  }
  async repayIxs(owner: PublicKey, amount: bigint) {
    return [await this.ix("repay", [units(amount)], { signer: owner })];
  }
  async sweepIxs(owner: PublicKey, cranker: PublicKey) {
    return [await this.ix("sweepYield", [], { signer: cranker, owner })];
  }
  async perpDepositIxs(owner: PublicKey, amount: bigint) {
    return [...(await this.openAccountIxs(owner)), await this.ix("perpDeposit", [units(amount)], { signer: owner })];
  }
  async perpWithdrawIxs(owner: PublicKey, amount: bigint) {
    return [await this.refreshIx(owner), await this.ix("perpWithdraw", [units(amount)], { signer: owner })];
  }
  async setLeverageIxs(owner: PublicKey, market: number, leverage: number) {
    return [await this.refreshIx(owner), await this.ix("setLeverage", [market, leverage], { signer: owner })];
  }
  async lpDepositIxs(owner: PublicKey, amount: bigint) {
    return [
      ...(await this.atas(owner, [pda.usdcMint(), pda.lpMint()])),
      await this.ix("lpDeposit", [units(amount)], { signer: owner }),
    ];
  }
  async lpWithdrawIxs(owner: PublicKey, shares: bigint) {
    return [
      ...(await this.atas(owner, [pda.usdcMint(), pda.lpMint()])),
      await this.ix("lpWithdraw", [units(shares)], { signer: owner }),
    ];
  }

  /** Resting orders this order would match, as maker accounts to pass along. */
  static makersFor(book: BookView, buy: boolean, limitE6: bigint, sizeE6: bigint, self: PublicKey) {
    const makers: PublicKey[] = [];
    let left = sizeE6;
    let extra = 2; // reduce-only makers may be skipped on-chain; carry a couple more
    for (const o of book.orders.filter((x) => x.side === (buy ? "sell" : "buy"))) {
      if (buy ? o.priceE6 > limitE6 : o.priceE6 < limitE6) break;
      if (left === 0n && extra-- <= 0) break;
      if (o.owner.equals(self)) continue;
      if (!makers.some((m) => m.equals(o.owner))) {
        if (makers.length >= MAX_MAKERS) break;
        makers.push(o.owner);
      }
      left = left > o.sizeE6 ? left - o.sizeE6 : 0n;
    }
    return makers;
  }

  /** Worst price for a market order: best opposite price (or mark) moved by the slippage. */
  static marketLimit(m: MarketView, book: BookView, buy: boolean, slippageBps = 200) {
    const best = buy ? book.asks[0]?.priceE6 : book.bids[0]?.priceE6;
    const ref = best ?? m.markPriceE6;
    const bps = BigInt(slippageBps);
    const px = buy ? (ref * (10_000n + bps)) / 10_000n : (ref * (10_000n - bps)) / 10_000n;
    return roundToTick(px, m.tickE6, buy ? "down" : "up");
  }

  async placeOrderIxs(
    owner: PublicKey,
    input: OrderInput,
    ctx: { market: MarketView; book: BookView; perp?: PublicKey; signer?: PublicKey },
  ) {
    const buy = input.side === "buy";
    const perp = ctx.perp ?? pda.perp(owner);
    const price =
      input.type === "market"
        ? SereinClient.marketLimit(ctx.market, ctx.book, buy, input.slippageBps)
        : roundToTick(input.priceE6 ?? 0n, ctx.market.tickE6, "nearest");
    const tif = input.type === "market" ? TIF.ioc : TIF[input.tif ?? "gtc"];
    const makers = tif === TIF.alo ? [] : SereinClient.makersFor(ctx.book, buy, price, input.sizeE6, perp);
    const args = {
      market: input.market,
      side: buy ? BUY : SELL,
      price: units(price),
      base: units(input.sizeE6),
      tif,
      reduceOnly: input.reduceOnly ?? false,
      clientId: units(input.clientId ?? BigInt(Date.now())),
    };
    const signer = ctx.signer ?? owner;
    return [
      SereinClient.computeBudget(),
      await this.refreshIx(signer),
      await this.ix("placeOrder", [args], { signer, owner, market: input.market, perp }, makers),
    ];
  }
  /** An entry order with optional take-profit and stop-loss triggers that close it. */
  async placeOrderWithTpSlIxs(
    owner: PublicKey,
    input: OrderInput,
    ctx: { market: MarketView; book: BookView },
    tpsl: { tpE6?: bigint; slE6?: bigint },
  ) {
    const ixs = await this.placeOrderIxs(owner, input, ctx);
    const close: Side = input.side === "buy" ? "sell" : "buy";
    for (const [kind, px] of [
      ["tp", tpsl.tpE6],
      ["sl", tpsl.slE6],
    ] as const) {
      if (px) ixs.push(await this.placeTriggerIx(owner, { market: input.market, kind, side: close, triggerPriceE6: px }));
    }
    return ixs;
  }
  async cancelOrderIxs(owner: PublicKey, market: number, orderId: bigint) {
    return [await this.ix("cancelOrder", [market, units(orderId)], { signer: owner, market })];
  }
  async cancelAllIxs(owner: PublicKey, market: number) {
    return [await this.ix("cancelAll", [market], { signer: owner, market })];
  }
  async placeTriggerIx(owner: PublicKey, t: TriggerInput) {
    const m = MARKETS[t.market];
    return this.ix(
      "placeTrigger",
      [
        t.market,
        t.side === "buy" ? BUY : SELL,
        t.kind === "tp" ? 0 : 1,
        units(roundToTick(t.triggerPriceE6, m.tickE6)),
        units(t.sizeE6 ?? 0n),
        units(t.limitPriceE6 ? roundToTick(t.limitPriceE6, m.tickE6) : 0n),
      ],
      { signer: owner },
    );
  }
  async cancelTriggerIxs(owner: PublicKey, slot: number) {
    return [await this.ix("cancelTrigger", [slot], { signer: owner })];
  }

  // ---------- keeper and liquidity account ----------

  settleFundingIx(signer: PublicKey) {
    return this.ix("settleFunding", [], { signer });
  }
  collectFeesIx(signer: PublicKey) {
    return this.ix("collectFees", [], { signer });
  }
  accrueIx(signer: PublicKey) {
    return this.ix("accrue", [], { signer });
  }
  setSleeveApysIx(keeper: PublicKey, apysPpm: [number, number, number]) {
    return this.ix("setSleeveApys", [apysPpm], { signer: keeper });
  }
  fundYieldReserveIx(owner: PublicKey, sleeve: number, amount: bigint) {
    return this.ix("fundYieldReserve", [sleeve, units(amount)], { signer: owner });
  }
  allocateLiquidityIx(keeper: PublicKey, amount: bigint, toMarketMaking: boolean) {
    return this.ix("allocateLiquidity", [units(amount), toMarketMaking], { signer: keeper });
  }
  /** Keeper as delegate of the LP liquidity account: replace all its quotes in one market. */
  replaceQuotesIx(keeper: PublicKey, market: number, quotes: { side: Side; priceE6: bigint; sizeE6: bigint }[]) {
    const q = quotes.map((x) => ({ side: x.side === "buy" ? BUY : SELL, price: units(x.priceE6), base: units(x.sizeE6) }));
    return this.ix("replaceQuotes", [market, q], {
      signer: keeper,
      owner: pda.authority(),
      market,
      perp: pda.liquidity(),
    });
  }
  liquidateIx(keeper: PublicKey, perp: PublicKey, market: number, makers: PublicKey[]) {
    return this.ix("liquidate", [market], { signer: keeper, market, perp }, makers);
  }
  backstopIx(keeper: PublicKey, perp: PublicKey) {
    return this.ix("backstopLiquidate", [], { signer: keeper, perp });
  }
  executeTriggerIx(keeper: PublicKey, perp: PublicKey, market: number, slot: number, makers: PublicKey[]) {
    return this.ix("executeTrigger", [market, slot], { signer: keeper, market, perp }, makers);
  }
  /** Every trading account (for keeper scans). */
  async fetchAllPerpAccounts(protocol: ProtocolState) {
    const disc = (idl as any).accounts.find((a: any) => a.name === "PerpAccount").discriminator as number[];
    const all = await this.connection.getProgramAccounts(PROGRAM_ID, {
      filters: [{ memcmp: { offset: 0, bytes: bs58(Uint8Array.from(disc)) } }],
    });
    return all.map(({ pubkey, account }) =>
      this.perpView(pubkey, this.decode<any>("perpAccount", account), protocol.risk, protocol.markets),
    );
  }
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function bs58(bytes: Uint8Array) {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}
