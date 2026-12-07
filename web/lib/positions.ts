// Three illustrative positions, one per live market, each funded by the same example margin.
// No prices are quoted: payoffs are expressed in % moves of the underlying, so nothing here is invented market data.
import { EX, P0, baseApy, months } from "./serein";

export type Position = {
  key: "sol" | "btc" | "eth";
  base: "SOL" | "BTC" | "ETH";
  tab: string;
  ticker: string;
  name: string;
  venue: string;
  side: "long" | "short";
  lev: number;
};

export const POSITIONS: Position[] = [
  { key: "sol", base: "SOL", tab: "SOL", ticker: "SOL-PERP", name: "Solana perpetual", venue: "Perpetual on an on-chain order book, priced by Pyth", side: "long", lev: 3 },
  { key: "btc", base: "BTC", tab: "BTC", ticker: "BTC-PERP", name: "Bitcoin perpetual", venue: "Perpetual on an on-chain order book, priced by Pyth", side: "long", lev: 2 },
  { key: "eth", base: "ETH", tab: "ETH", ticker: "ETH-PERP", name: "Ether perpetual", venue: "Perpetual on an on-chain order book, priced by Pyth", side: "short", lev: 3 },
];

export const MARGIN = EX.credit;
/** Premium multiplier: what is owed per dollar lost (loss + flat premium). */
export const OWE_MULT = EX.obligation / EX.credit;

/** P&L in USD for an underlying move `m` (decimal), floored at the margin: an isolated account can't lose more. */
export const pnl = (p: Position, m: number) => Math.max(-MARGIN, MARGIN * p.lev * m * (p.side === "long" ? 1 : -1));
/** Months of vault yield a loss of `usd` costs, at last year's realised rate. */
export const timeCost = (usd: number) => months(usd * OWE_MULT, P0, baseApy);
/** Move against you that wipes the margin. */
export const wipeout = (p: Position) => 1 / p.lev;
